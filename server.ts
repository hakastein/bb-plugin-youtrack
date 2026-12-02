import {
  experimental_PluginRpcRefusal,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { registerYouTrackCli } from "./lib/cli";
import { createTsYouTrackGateway, type YouTrackGateway } from "./lib/gateway";
import {
  AttachmentTargetError,
  formatError,
  YOUTRACK_MENTION_PROVIDER_ID,
} from "./lib/resolver";
import {
  rpcContract,
  STATE_CHANGED_CHANNEL,
  type IssueGetResult,
  type IssuePreview,
  type IssueSummaryResult,
  type PluginState,
} from "./lib/rpc-contract";
import { MIGRATIONS, YouTrackStore } from "./lib/store";
import { DEFAULT_SUMMARY_REASONING_LEVEL, type SummaryRunner } from "./lib/summary";
import { createTokenStoreForDatabase } from "./lib/token-store";
import { WorkspaceError, YouTrackWorkspace, type YouTrackHost } from "./lib/workspace";

export { rpcContract, STATE_CHANGED_CHANNEL };
export type { IssueGetResult, IssuePreview, IssueSummaryResult, PluginState };

const SUMMARY_WORKER_TIMEOUT_MS = 90_000;
const FALLBACK_PERSONAL_PROJECT_ID = "proj_personal";

const SAFE_INLINE_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
]);

export interface CreateYouTrackPluginOptions {
  gateway?: YouTrackGateway;
}

async function runRpc<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (cause) {
    if (cause instanceof WorkspaceError) {
      throw new experimental_PluginRpcRefusal({
        code: cause.code,
        message: cause.message,
      });
    }
    throw cause;
  }
}

async function resolvePersonalProjectId(bb: BbPluginApi): Promise<string> {
  try {
    const projects = await bb.sdk.projects.list({ includePersonal: true });
    const personal = projects.find(
      (project) =>
        ("isPersonal" in project &&
          (project as { isPersonal?: unknown }).isPersonal === true) ||
        ("kind" in project && project.kind === "personal"),
    );
    if (personal?.id) return personal.id;
  } catch {
    // Fall back to default personal project ID if project discovery fails.
  }
  return FALLBACK_PERSONAL_PROJECT_ID;
}

function createHiddenThreadSummaryRunner(bb: BbPluginApi): SummaryRunner {
  return {
    async run(request) {
      const projectId = await resolvePersonalProjectId(bb);
      const worker = await bb.sdk.threads.spawn({
        projectId,
        environment: { type: "project-default" },
        visibility: "hidden",
        title: request.title,
        providerId: request.providerId,
        model: request.model,
        reasoningLevel: request.reasoningLevel || DEFAULT_SUMMARY_REASONING_LEVEL,
        prompt: request.prompt,
      });

      try {
        await bb.sdk.threads.wait({
          threadId: worker.id,
          status: "idle",
          timeoutMs: SUMMARY_WORKER_TIMEOUT_MS,
        });
        const result = await bb.sdk.threads.output({ threadId: worker.id });
        return result.output ?? "";
      } finally {
        await bb.sdk.threads.stop({ threadId: worker.id }).catch(() => undefined);
        await bb.sdk.threads
          .delete({ threadId: worker.id, childThreadsConfirmed: true })
          .catch(() => undefined);
      }
    },
  };
}

export function createYouTrackPlugin(options?: CreateYouTrackPluginOptions) {
  const gateway = options?.gateway ?? createTsYouTrackGateway();

  return async function plugin(bb: BbPluginApi) {
    const db = bb.storage.database();
    bb.storage.migrate(db, [...MIGRATIONS]);
    const store = new YouTrackStore(db);
    const tokens = createTokenStoreForDatabase(typeof db.name === "string" ? db.name : "");

    let disposed = false;

    const host: YouTrackHost = {
      async listBbProjects() {
        try {
          const raw = await bb.sdk.projects.list();
          return raw
            .map((project) => ({
              id: project.id,
              name: project.name,
              path: "path" in project && typeof project.path === "string" ? project.path : null,
            }))
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
        } catch {
          return [];
        }
      },
      async getThreadProjectId(threadId) {
        try {
          const thread = await bb.sdk.threads.get({ threadId });
          return thread.projectId ?? null;
        } catch {
          return null;
        }
      },
      async listThreadsByIds(threadIds) {
        const threads = await bb.sdk.threads.list({
          threadIds: [...threadIds],
          includeHidden: true,
        });
        return threads.map((thread) => ({
          id: thread.id,
          title: thread.title || thread.id,
          projectId: thread.projectId ?? null,
          status: thread.status,
        }));
      },
      notifyChange(reason, tags = ["state"]) {
        if (disposed) return;
        bb.rpc.experimental_invalidate(tags);
        bb.realtime.publish(STATE_CHANGED_CHANNEL, { reason });
      },
      logWarn(message) {
        bb.log.warn(message);
      },
    };

    const workspace = new YouTrackWorkspace({
      pluginId: bb.pluginId,
      store,
      tokens,
      gateway,
      summaryRunner: createHiddenThreadSummaryRunner(bb),
      host,
    });

    bb.rpc.register(rpcContract, {
      state_get: () => runRpc(() => workspace.buildState()),
      start_thread_settings_set: ({ promptTemplate }) =>
        runRpc(() => ({ settings: workspace.updateStartThreadSettings(promptTemplate) })),
      summary_settings_get: () => runRpc(() => workspace.getSummarySettings()),
      summary_settings_set: (input) =>
        runRpc(() => ({ settings: workspace.updateSummarySettings(input) })),
      issue_summary_get: (input, ctx) =>
        runRpc(() => workspace.getIssueSummary(input, ctx.experimental_signal)),
      instance_save: (input, ctx) =>
        runRpc(async () => {
          const res = await workspace.saveInstance(input, ctx.experimental_signal);
          return {
            instance: res.instance,
            tested: res.tested,
            error: res.error,
            mappedProjectsCount: res.mappedProjectsCount,
          };
        }),
      instance_delete: ({ instanceId }) => runRpc(() => workspace.deleteInstance(instanceId)),
      instance_test: ({ instanceId }, ctx) =>
        runRpc(() => workspace.testInstance(instanceId, ctx.experimental_signal)),
      project_mapping_set: (input) =>
        runRpc(() => ({ mapping: workspace.setProjectMapping(input).mapping })),
      project_mapping_bulk_assign: (input) =>
        runRpc(() => workspace.bulkAssignProjectMappings(input)),
      filter_save: (input) => runRpc(() => workspace.saveFilter(input)),
      filter_delete: ({ id }) => runRpc(() => workspace.deleteFilter(id)),
      thread_scope_get: ({ threadId, projectId }) =>
        runRpc(() => workspace.getThreadScope(threadId, projectId)),
      thread_binding_set: (input) => runRpc(() => workspace.setThreadBinding(input)),
      thread_issue_attach: (input) => runRpc(() => workspace.attachIssue(input)),
      thread_issue_detach: (input) => runRpc(() => workspace.detachIssue(input)),
      thread_issue_set_primary: (input) => runRpc(() => workspace.setPrimaryIssue(input)),
      threads_primary_issues: ({ keys }) =>
        runRpc(() => workspace.listPrimaryIssuesForThreads(keys)),
      issues_search: (input, ctx) =>
        runRpc(() => workspace.searchIssues(input, ctx.experimental_signal)),
      issue_get: (input, ctx) =>
        runRpc(() => workspace.getIssue(input, ctx.experimental_signal)),
      issue_preview: (input, ctx) =>
        runRpc(() => workspace.getIssuePreview(input, ctx.experimental_signal)),
      issues_prefetch: (input) => runRpc(() => workspace.prefetchIssues(input)),
    });

    bb.http.route(
      "GET",
      "/attachment",
      async (c) => {
        const instanceId = c.req.query("instanceId") ?? "";
        const rawPath = c.req.query("path") ?? "";
        try {
          const fetched = await workspace.fetchAttachment(instanceId, rawPath);
          const lowerType = fetched.contentType.split(";")[0]?.trim().toLowerCase() ?? "";
          const isSafeInline = SAFE_INLINE_IMAGE_TYPES.has(lowerType);
          const safeFilename = (fetched.filename ?? "attachment").replace(/["\\\r\n]/g, "_");
          const headers = new Headers({
            "content-type": isSafeInline ? lowerType : "application/octet-stream",
            "x-content-type-options": "nosniff",
            "cache-control": "private, max-age=300",
            "content-security-policy": "default-src 'none'; sandbox",
            "content-disposition": isSafeInline
              ? `inline; filename="${safeFilename}"`
              : `attachment; filename="${safeFilename}"`,
          });
          return new Response(new Uint8Array(fetched.body), { status: 200, headers });
        } catch (cause) {
          if (cause instanceof AttachmentTargetError) {
            return c.text(formatError(cause), 400);
          }
          if (cause instanceof WorkspaceError) {
            return c.text(cause.message, cause.code === "invalid" ? 400 : 404);
          }
          return c.text(formatError(cause), 502);
        }
      },
      { auth: "local" },
    );

    bb.ui.registerMentionProvider({
      id: YOUTRACK_MENTION_PROVIDER_ID,
      label: "YouTrack",
      triggers: ["@"],
      search: ({ query, projectId, threadId }) =>
        workspace.searchMentions({ query, projectId, threadId }),
      resolve: (itemId) => workspace.resolveMention(itemId),
    });

    bb.experimental_hooks.on("message.dispatch", (ctx) => {
      try {
        workspace.autoAttachFromMessage({
          threadId: ctx.thread.id,
          projectId: ctx.project?.id ?? null,
          branchName: ctx.environment?.branchName ?? null,
          blocks: ctx.input.blocks,
          text: ctx.input.text,
        });
      } catch (cause) {
        bb.log.warn(`message.dispatch auto-attach failed: ${formatError(cause)}`);
      }
      return { action: "proceed" };
    });

    async function inspectThreadBranch(thread: {
      id: string;
      projectId: string | null;
      environmentId?: string | null;
    }): Promise<void> {
      if (disposed || !thread.projectId || !thread.environmentId) return;
      if (!workspace.hasProjectMapping(thread.projectId)) return;
      try {
        const env = await bb.sdk.environments.get({ environmentId: thread.environmentId });
        workspace.autoAttachFromBranch({
          threadId: thread.id,
          projectId: thread.projectId,
          branchName: env.branchName,
        });
      } catch {
        // Ignore if environment is not ready yet.
      }
    }

    bb.events.on("thread.created", ({ thread }) => inspectThreadBranch(thread));
    bb.events.on("thread.active", ({ thread }) => inspectThreadBranch(thread));
    bb.events.on("thread.deleted", ({ thread }) => workspace.deleteThreadState(thread.id));

    bb.onDispose(() => {
      disposed = true;
      workspace.dispose();
    });

    registerYouTrackCli(bb, workspace);
  };
}

export default createYouTrackPlugin();

import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  cliCommand,
  defineCli,
  experimental_PluginRpcRefusal,
  PluginCliError,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import {
  createTsYouTrackGateway,
  type YouTrackConnectionConfig,
  type YouTrackGateway,
} from "./lib/gateway";
import {
  decodeMentionItemId,
  encodeMentionItemId,
  extractIssueIdFromBranch,
  extractIssueUrlsFromText,
  formatMentionContext,
  normalizeBaseUrl,
  normalizeIssueId,
  normalizeProjectShortNames,
  parseIssueUrl,
  resolveBbProjectForIssue,
  resolveThreadScope,
  slugifyInstanceId,
} from "./lib/resolver";
import {
  rpcContract,
  STATE_CHANGED_CHANNEL,
  type IssueGetResult,
  type IssuePreview,
  type IssueSummaryResult,
  type PluginState,
} from "./lib/rpc-contract";
import { MIGRATIONS, YouTrackStore, type StoredInstanceRow } from "./lib/store";
import {
  buildDirectShortSummary,
  buildIssueSummaryPrompt,
  computePromptHash,
  DEFAULT_SUMMARY_REASONING_LEVEL,
  isIssueSummaryCurrent,
  normalizeGeneratedSummary,
} from "./lib/summary";
import type {
  BbProjectSummary,
  IssueAiSummary,
  LinkedThreadSummary,
  YouTrackInstanceView,
  YouTrackIssueDetail,
  YouTrackIssueSummary,
} from "./lib/types";

export { rpcContract, STATE_CHANGED_CHANNEL };
export type { IssueGetResult, IssuePreview, IssueSummaryResult, PluginState };

const CACHE_TTL_MS = 5 * 60 * 1000;
const MENTION_SEARCH_TIMEOUT_MS = 1600;
const SAFE_INLINE_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
]);

function formatError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function createSerialQueue() {
  let tail: Promise<void> = Promise.resolve();
  return async <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

function parseTokenMap(raw: string | undefined): Record<string, string> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string" && value.trim().length > 0) {
        out[key] = value.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

function extractMentionedYouTrackIds(
  blocks: readonly unknown[],
  pluginId: string,
): Array<{ instanceId: string; issueId: string }> {
  const found: Array<{ instanceId: string; issueId: string }> = [];
  const seen = new Set<string>();

  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    const record = block as Record<string, unknown>;
    const mentions = Array.isArray(record.mentions) ? record.mentions : [];
    for (const mention of mentions) {
      if (!mention || typeof mention !== "object") continue;
      const m = mention as Record<string, unknown>;
      if (m.kind !== "plugin") continue;
      if (typeof m.pluginId === "string" && m.pluginId !== pluginId) continue;
      const rawId = typeof m.id === "string" ? m.id : null;
      if (!rawId) continue;
      const decoded = decodeMentionItemId(rawId);
      if (!decoded) continue;
      const key = `${decoded.instanceId}::${decoded.issueId}`;
      if (!seen.has(key)) {
        seen.add(key);
        found.push(decoded);
      }
    }
  }

  return found;
}

export interface CreateYouTrackPluginOptions {
  gateway?: YouTrackGateway;
}

export function createYouTrackPlugin(options?: CreateYouTrackPluginOptions) {
  const gateway = options?.gateway ?? createTsYouTrackGateway();

  return async function plugin(bb: BbPluginApi) {
    const db = bb.storage.database();
    bb.storage.migrate(db, [...MIGRATIONS]);
    const store = new YouTrackStore(db);

    const dbPath = typeof db.name === "string" ? db.name : "";
    const isFileBackedDb = Boolean(dbPath && dbPath !== ":memory:");
    const secretsDir = isFileBackedDb ? join(dirname(dbPath), "secrets") : null;
    const tokensFilePath = secretsDir ? join(secretsDir, "tokens.json") : null;
    const legacyTokensFilePath = secretsDir ? join(secretsDir, "instanceTokensJson") : null;
    let memoryTokenMap: Record<string, string> = {};

    const enqueueSecretWrite = createSerialQueue();
    const inFlightSummaries = new Map<string, Promise<IssueAiSummary>>();
    let disposed = false;

    async function persistTokenMap(map: Record<string, string>): Promise<void> {
      if (!secretsDir || !tokensFilePath) {
        memoryTokenMap = { ...map };
        return;
      }
      await mkdir(secretsDir, { recursive: true, mode: 0o700 });
      await chmod(secretsDir, 0o700).catch(() => undefined);
      const tmpPath = `${tokensFilePath}.tmp-${process.pid}-${Date.now()}`;
      await writeFile(tmpPath, JSON.stringify(map), { encoding: "utf8", mode: 0o600 });
      await chmod(tmpPath, 0o600).catch(() => undefined);
      await rename(tmpPath, tokensFilePath);
    }

    async function readTokenMap(): Promise<Record<string, string>> {
      if (!tokensFilePath) {
        return { ...memoryTokenMap };
      }
      try {
        const raw = await readFile(tokensFilePath, "utf8");
        return parseTokenMap(raw);
      } catch {
        // Migrate existing secret once from legacy bb.settings file if present.
        if (legacyTokensFilePath) {
          try {
            const legacyRaw = await readFile(legacyTokensFilePath, "utf8");
            const migrated = parseTokenMap(legacyRaw);
            if (Object.keys(migrated).length > 0) {
              await persistTokenMap(migrated).catch(() => undefined);
            }
            return migrated;
          } catch {
            return {};
          }
        }
        return {};
      }
    }

    async function writeInstanceToken(
      instanceId: string,
      token: string | null,
    ): Promise<void> {
      await enqueueSecretWrite(async () => {
        const map = await readTokenMap();
        if (token === null) {
          delete map[instanceId];
        } else {
          map[instanceId] = token.trim();
        }
        await persistTokenMap(map);
      });
    }

    async function getConnectionConfig(
      instanceId: string,
    ): Promise<YouTrackConnectionConfig | null> {
      const inst = store.getInstance(instanceId);
      if (!inst) return null;
      const tokens = await readTokenMap();
      const token = tokens[instanceId];
      if (!token) return null;
      return {
        instanceId: inst.id,
        instanceName: inst.name,
        baseUrl: inst.baseUrl,
        token,
      };
    }

    function notifyChange(reason: string, tags: readonly string[] = ["state"]): void {
      if (disposed) return;
      bb.rpc.experimental_invalidate(tags);
      bb.realtime.publish(STATE_CHANGED_CHANNEL, { reason });
    }

    async function listBbProjects(): Promise<BbProjectSummary[]> {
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
    }

    async function getInstanceView(instanceId: string): Promise<YouTrackInstanceView | null> {
      const tokens = await readTokenMap();
      const views = store.listInstanceViews((id) => Boolean(tokens[id]));
      return views.find((v) => v.id === instanceId) ?? null;
    }

    async function buildState(): Promise<PluginState> {
      const [tokens, projects] = await Promise.all([readTokenMap(), listBbProjects()]);
      const instances = store.listInstanceViews((id) => Boolean(tokens[id]));
      const mappings = store.listProjectMappings();
      const savedFilters = store.listSavedFilters();
      const summarySettings = store.getSummarySettings();
      return { instances, projects, mappings, savedFilters, summarySettings };
    }

    async function bulkAssignProjectMappings(args: {
      instanceId: string;
      onlyUnmapped?: boolean;
      excludeProjectIds?: readonly string[];
    }): Promise<{ instanceId: string; assigned: string[]; skipped: string[] }> {
      const onlyUnmapped = args.onlyUnmapped ?? true;
      const excluded = new Set(args.excludeProjectIds ?? []);
      const projects = await listBbProjects();
      const assigned: string[] = [];
      const skipped: string[] = [];

      for (const project of projects) {
        if (excluded.has(project.id)) {
          skipped.push(project.id);
          continue;
        }
        if (onlyUnmapped && store.getProjectMapping(project.id) !== null) {
          skipped.push(project.id);
          continue;
        }
        store.setProjectMapping(project.id, args.instanceId, []);
        assigned.push(project.id);
      }

      if (assigned.length > 0) {
        notifyChange("project-mapping-bulk-assigned", ["state"]);
      }

      return {
        instanceId: args.instanceId,
        assigned,
        skipped,
      };
    }

    async function testInstanceConnection(
      instanceId: string,
      signal?: AbortSignal,
    ): Promise<{ ok: boolean; error: string | null }> {
      const config = await getConnectionConfig(instanceId);
      if (!config) {
        const msg = "Instance has no Permanent Token configured.";
        store.recordConnectionCheck(instanceId, { ok: false, error: msg });
        return { ok: false, error: msg };
      }

      try {
        const [user, projects] = await Promise.all([
          gateway.me(config, signal),
          gateway.listProjects(config, signal),
        ]);
        store.recordConnectionCheck(instanceId, {
          ok: true,
          login: user.login,
          name: user.name,
        });
        store.replaceInstanceProjects(instanceId, projects);
        return { ok: true, error: null };
      } catch (cause) {
        const msg = formatError(cause);
        store.recordConnectionCheck(instanceId, { ok: false, error: msg });
        return { ok: false, error: msg };
      }
    }

    async function fetchAndCacheIssueDetail(
      instanceId: string,
      issueId: string,
      options?: { refresh?: boolean; signal?: AbortSignal },
    ): Promise<{ detail: YouTrackIssueDetail | null; error: string | null }> {
      const cached = store.getCachedIssue(instanceId, issueId);
      const isFresh =
        cached?.detail !== null &&
        cached !== null &&
        Date.now() - cached.fetchedAt < CACHE_TTL_MS;

      if (!options?.refresh && isFresh && cached?.detail) {
        return { detail: cached.detail, error: null };
      }

      const config = await getConnectionConfig(instanceId);
      if (!config) {
        return {
          detail: cached?.detail ?? null,
          error: cached?.detail ? null : "Instance token is not configured.",
        };
      }

      try {
        const detail = await gateway.getIssue(config, issueId, options?.signal);
        if (detail) {
          store.upsertIssueDetail(detail);
        }
        return { detail, error: null };
      } catch (cause) {
        if (cached?.detail) {
          return { detail: cached.detail, error: formatError(cause) };
        }
        return { detail: null, error: formatError(cause) };
      }
    }

    function warmIssueCacheInBackground(instanceId: string, issueId: string): void {
      if (disposed) return;
      void fetchAndCacheIssueDetail(instanceId, issueId, { refresh: false })
        .then(({ detail }) => {
          if (detail && !disposed) {
            notifyChange("issue-cached", [`issue:${instanceId}:${issueId}`]);
          }
        })
        .catch(() => undefined);
    }

    function readCurrentCachedSummary(
      instanceId: string,
      issueId: string,
      issueUpdatedAt: number | null,
    ): { cached: IssueAiSummary | null; fresh: boolean } {
      const settings = store.getSummarySettings();
      const cached = store.getIssueSummary(instanceId, issueId);
      if (!cached) return { cached: null, fresh: false };
      return {
        cached,
        fresh: isIssueSummaryCurrent(cached, issueUpdatedAt, settings),
      };
    }

    async function runIssueSummaryGeneration(
      instanceId: string,
      issueId: string,
      detail: YouTrackIssueDetail,
    ): Promise<IssueAiSummary> {
      const settings = store.getSummarySettings();
      const providerId = settings.providerId;
      const model = settings.model;
      if (!providerId || !model) {
        throw new Error("AI summary provider and model are not configured.");
      }

      const key = `${instanceId}::${issueId}`;
      const existingInFlight = inFlightSummaries.get(key);
      if (existingInFlight) {
        return existingInFlight;
      }

      const run = (async (): Promise<IssueAiSummary> => {
        const prompt = buildIssueSummaryPrompt(detail, settings.prompt);
        const promptHash = computePromptHash(settings.prompt);
        const worker = await bb.sdk.threads.spawn({
          projectId: "proj_personal",
          environment: { type: "project-default" },
          visibility: "hidden",
          title: `YouTrack summary: ${detail.id}`,
          providerId,
          model,
          reasoningLevel: settings.reasoningLevel || DEFAULT_SUMMARY_REASONING_LEVEL,
          prompt,
        });

        try {
          await bb.sdk.threads.wait({
            threadId: worker.id,
            status: "idle",
            timeoutMs: 90_000,
          });
          const result = await bb.sdk.threads.output({ threadId: worker.id });
          const text = normalizeGeneratedSummary(result.output);
          if (!text) {
            throw new Error("AI provider returned an empty summary.");
          }
          const saved = store.upsertIssueSummaryCache({
            instanceId,
            issueId: detail.id,
            issueUpdatedAt: detail.updatedAt,
            providerId,
            model,
            promptHash,
            summary: text,
            generatedAt: Date.now(),
          });
          notifyChange("issue-summary-generated", [
            `issue:${instanceId}:${detail.id}`,
            `summary:${instanceId}:${detail.id}`,
          ]);
          return saved;
        } finally {
          await bb.sdk.threads.stop({ threadId: worker.id }).catch(() => undefined);
          await bb.sdk.threads
            .delete({ threadId: worker.id, childThreadsConfirmed: true })
            .catch(() => undefined);
        }
      })();

      inFlightSummaries.set(key, run);
      try {
        return await run;
      } finally {
        if (inFlightSummaries.get(key) === run) {
          inFlightSummaries.delete(key);
        }
      }
    }

    function triggerBackgroundSummary(instanceId: string, issueId: string): void {
      if (disposed) return;
      const settings = store.getSummarySettings();
      if (!settings.enabled || !settings.providerId || !settings.model) return;
      const key = `${instanceId}::${issueId}`;
      if (inFlightSummaries.has(key)) return;

      void fetchAndCacheIssueDetail(instanceId, issueId, { refresh: false })
        .then(({ detail }) => {
          if (!detail || disposed) return;
          if (buildDirectShortSummary(detail) !== null) return;
          const { fresh } = readCurrentCachedSummary(instanceId, detail.id, detail.updatedAt);
          if (fresh) return;
          return runIssueSummaryGeneration(instanceId, detail.id, detail);
        })
        .catch((cause) => {
          bb.log.warn(
            `Background YouTrack summary failed for ${instanceId}/${issueId}: ${formatError(cause)}`,
          );
        });
    }

    async function listLinkedThreadsForIssue(
      instanceId: string,
      issueId: string,
    ): Promise<LinkedThreadSummary[]> {
      const links = store.listIssueThreadLinks(instanceId, issueId);
      if (links.length === 0) return [];
      const threadIds = links.map((l) => l.threadId);
      const threadMap = new Map<
        string,
        { title: string; projectId: string | null; status: string }
      >();
      try {
        const threads = await bb.sdk.threads.list({ threadIds, includeHidden: true });
        for (const thread of threads) {
          threadMap.set(thread.id, {
            title: thread.title || thread.id,
            projectId: thread.projectId ?? null,
            status: thread.status,
          });
        }
      } catch {
        // Return link IDs even if thread lookup fails or is unstubbed
      }

      return links.map((link) => {
        const thread = threadMap.get(link.threadId);
        return {
          threadId: link.threadId,
          title: thread?.title ?? link.threadId,
          projectId: thread?.projectId ?? null,
          status: thread?.status ?? "unknown",
          isPrimary: link.isPrimary,
          createdAt: link.createdAt,
        };
      });
    }

    async function resolveIssueReference(args: {
      issueRef: string;
      explicitInstanceId?: string;
      threadId?: string | null;
      projectId?: string | null;
    }): Promise<{ instanceId: string; issueId: string }> {
      const instances = store.listInstances();
      const trimmed = args.issueRef.trim();

      const fromUrl = parseIssueUrl(trimmed, instances);
      if (fromUrl) {
        if (args.explicitInstanceId && args.explicitInstanceId !== fromUrl.instanceId) {
          throw new Error(
            `Issue URL belongs to instance "${fromUrl.instanceId}", not "${args.explicitInstanceId}".`,
          );
        }
        return { instanceId: fromUrl.instanceId, issueId: fromUrl.issueId };
      }

      const normalizedId = normalizeIssueId(trimmed);
      if (!normalizedId) {
        throw new Error(
          `Invalid issue reference ${JSON.stringify(trimmed)}. Pass an issue ID like DEV-123 or a full URL of a configured YouTrack instance.`,
        );
      }

      if (args.explicitInstanceId) {
        const inst = store.getInstance(args.explicitInstanceId);
        if (!inst) {
          throw new Error(`Unknown YouTrack instance: ${args.explicitInstanceId}`);
        }
        return { instanceId: inst.id, issueId: normalizedId };
      }

      const scope = resolveThreadScope({
        threadId: args.threadId ?? null,
        projectId: args.projectId ?? null,
        store,
      });
      if (scope) {
        return { instanceId: scope.instanceId, issueId: normalizedId };
      }

      if (instances.length === 1) {
        // Explicit command/call with only 1 configured instance? Wait: no guessing for unbound threads!
        // Require explicit --instance or full URL when thread has no scope.
      }

      throw new Error(
        `Cannot determine YouTrack instance for ${normalizedId} without a project mapping or thread binding. Pass --instance <id>, bind the thread first, or provide the full YouTrack issue URL.`,
      );
    }

    async function resolveThreadProjectId(
      threadId: string,
      providedProjectId?: string | null,
    ): Promise<string | null> {
      if (providedProjectId !== undefined) return providedProjectId;
      try {
        const thread = await bb.sdk.threads.get({ threadId });
        return thread.projectId ?? null;
      } catch {
        return null;
      }
    }

    async function tryAutoAttachFromBranch(
      threadId: string,
      projectId: string | null,
      branchName: string | null | undefined,
    ): Promise<boolean> {
      if (!projectId || !branchName) return false;
      const mapping = store.getProjectMapping(projectId);
      if (!mapping) return false;
      const instance = store.getInstance(mapping.instanceId);
      if (!instance) return false;

      const allowedCodes =
        mapping.projectShortNames.length > 0
          ? mapping.projectShortNames
          : store
              .listInstanceProjects(instance.id)
              .filter((p) => !p.archived)
              .map((p) => p.shortName);

      const issueId = extractIssueIdFromBranch(branchName, allowedCodes);
      if (!issueId) return false;

      const { created } = store.attachIssue({
        threadId,
        instanceId: instance.id,
        issueId,
        source: "branch",
      });
      if (created) {
        notifyChange("auto-attach-branch", ["state", `thread:${threadId}`]);
        warmIssueCacheInBackground(instance.id, issueId);
      }
      return created;
    }

    // --- RPC ---

    bb.rpc.register(rpcContract, {
      async state_get() {
        return buildState();
      },

      async summary_settings_get() {
        return store.getSummarySettings();
      },

      async summary_settings_set(input) {
        const settings = store.setSummarySettings(input);
        notifyChange("summary-settings-updated", ["state", "summary-settings"]);
        return { settings };
      },

      async issue_summary_get(
        { instanceId, issueId, refresh, generate },
        ctx,
      ): Promise<IssueSummaryResult> {
        const inst = store.getInstance(instanceId);
        if (!inst) {
          throw new experimental_PluginRpcRefusal({
            code: "not_found",
            message: `YouTrack instance not found: ${instanceId}`,
          });
        }
        const normalized = normalizeIssueId(issueId);
        if (!normalized) {
          throw new experimental_PluginRpcRefusal({
            code: "invalid",
            message: `Invalid issue ID: ${issueId}`,
          });
        }

        const settings = store.getSummarySettings();
        const configured = Boolean(settings.providerId && settings.model);
        const cachedIssue = store.getCachedIssue(instanceId, normalized);
        const cachedUpdatedAt = cachedIssue?.detail?.updatedAt ?? null;
        const { cached, fresh } = readCurrentCachedSummary(
          instanceId,
          normalized,
          cachedUpdatedAt,
        );

        const shouldGenerate = generate ?? true;
        if (!refresh && cached && fresh) {
          return {
            summary: cached.summary,
            cached: true,
            stale: false,
            enabled: settings.enabled,
            configured,
            generatedAt: cached.generatedAt,
            providerId: cached.providerId,
            model: cached.model,
            error: null,
          };
        }

        if (!refresh && cachedIssue?.detail) {
          const direct = buildDirectShortSummary(cachedIssue.detail);
          if (direct !== null) {
            return {
              summary: direct || null,
              cached: false,
              stale: false,
              enabled: settings.enabled,
              configured,
              generatedAt: null,
              providerId: null,
              model: null,
              error: null,
            };
          }
        }

        if (!shouldGenerate || (!refresh && !settings.enabled) || !configured) {
          return {
            summary: cached?.summary ?? null,
            cached: Boolean(cached),
            stale: Boolean(cached) && !fresh,
            enabled: settings.enabled,
            configured,
            generatedAt: cached?.generatedAt ?? null,
            providerId: cached?.providerId ?? settings.providerId,
            model: cached?.model ?? settings.model,
            error:
              refresh && !configured
                ? "Выберите AI-провайдера и модель в Settings → YouTrack."
                : null,
          };
        }

        const { detail, error: detailError } = await fetchAndCacheIssueDetail(
          instanceId,
          normalized,
          { refresh: Boolean(refresh), signal: ctx.experimental_signal },
        );
        if (!detail) {
          return {
            summary: cached?.summary ?? null,
            cached: Boolean(cached),
            stale: Boolean(cached) && !fresh,
            enabled: settings.enabled,
            configured,
            generatedAt: cached?.generatedAt ?? null,
            providerId: cached?.providerId ?? settings.providerId,
            model: cached?.model ?? settings.model,
            error: detailError ?? `Issue ${normalized} not found.`,
          };
        }

        const rechecked = readCurrentCachedSummary(instanceId, normalized, detail.updatedAt);
        if (!refresh && rechecked.cached && rechecked.fresh) {
          return {
            summary: rechecked.cached.summary,
            cached: true,
            stale: false,
            enabled: settings.enabled,
            configured,
            generatedAt: rechecked.cached.generatedAt,
            providerId: rechecked.cached.providerId,
            model: rechecked.cached.model,
            error: null,
          };
        }

        if (!refresh) {
          const direct = buildDirectShortSummary(detail);
          if (direct !== null) {
            return {
              summary: direct || null,
              cached: false,
              stale: false,
              enabled: settings.enabled,
              configured,
              generatedAt: null,
              providerId: null,
              model: null,
              error: null,
            };
          }
        }

        try {
          const generated = await runIssueSummaryGeneration(instanceId, normalized, detail);
          return {
            summary: generated.summary,
            cached: false,
            stale: false,
            enabled: settings.enabled,
            configured,
            generatedAt: generated.generatedAt,
            providerId: generated.providerId,
            model: generated.model,
            error: null,
          };
        } catch (cause) {
          return {
            summary: rechecked.cached?.summary ?? null,
            cached: Boolean(rechecked.cached),
            stale: Boolean(rechecked.cached) && !rechecked.fresh,
            enabled: settings.enabled,
            configured,
            generatedAt: rechecked.cached?.generatedAt ?? null,
            providerId: rechecked.cached?.providerId ?? settings.providerId,
            model: rechecked.cached?.model ?? settings.model,
            error: formatError(cause),
          };
        }
      },

      async instance_save(input, ctx) {
        let baseUrl: string;
        let id: string;
        try {
          baseUrl = normalizeBaseUrl(input.baseUrl);
          id = input.id ? slugifyInstanceId(input.id) : slugifyInstanceId(input.name);
        } catch (cause) {
          throw new experimental_PluginRpcRefusal({
            code: "invalid",
            message: formatError(cause),
          });
        }

        const existing = store.getInstance(id);
        const name = input.name.trim();
        if (!name) {
          throw new experimental_PluginRpcRefusal({
            code: "invalid",
            message: "Instance name cannot be empty.",
          });
        }

        store.upsertInstance({
          id,
          name,
          baseUrl,
          isDefault: input.isDefault ?? existing?.isDefault ?? false,
        });

        if (typeof input.token === "string" && input.token.trim().length > 0) {
          await writeInstanceToken(id, input.token.trim());
        }

        let tested = false;
        let error: string | null = null;
        if (input.testConnection) {
          tested = true;
          const check = await testInstanceConnection(id, ctx.experimental_signal);
          error = check.error;
        }

        let mappedProjectsCount = 0;
        if (input.mapUnmappedProjects) {
          const bulk = await bulkAssignProjectMappings({
            instanceId: id,
            onlyUnmapped: true,
          });
          mappedProjectsCount = bulk.assigned.length;
        }

        notifyChange("instance-saved", ["state"]);
        const view = await getInstanceView(id);
        return {
          instance: view!,
          tested,
          error,
          mappedProjectsCount,
        };
      },

      async instance_delete({ instanceId }) {
        const deleted = store.deleteInstance(instanceId);
        await writeInstanceToken(instanceId, null);
        if (deleted) {
          notifyChange("instance-deleted", ["state"]);
        }
        return { deleted };
      },

      async instance_test({ instanceId }, ctx) {
        const inst = store.getInstance(instanceId);
        if (!inst) {
          throw new experimental_PluginRpcRefusal({
            code: "not_found",
            message: `YouTrack instance not found: ${instanceId}`,
          });
        }
        const check = await testInstanceConnection(instanceId, ctx.experimental_signal);
        notifyChange("instance-tested", ["state"]);
        const view = await getInstanceView(instanceId);
        return {
          ok: check.ok,
          instance: view!,
          error: check.error,
        };
      },

      async project_mapping_set({ bbProjectId, instanceId, projectShortNames }) {
        if (instanceId !== null && !store.getInstance(instanceId)) {
          throw new experimental_PluginRpcRefusal({
            code: "not_found",
            message: `YouTrack instance not found: ${instanceId}`,
          });
        }
        let normalizedCodes: string[] = [];
        try {
          normalizedCodes = normalizeProjectShortNames(projectShortNames ?? []);
        } catch (cause) {
          throw new experimental_PluginRpcRefusal({
            code: "invalid",
            message: formatError(cause),
          });
        }
        const mapping = store.setProjectMapping(bbProjectId, instanceId, normalizedCodes);
        notifyChange("project-mapping-updated", ["state"]);
        return { mapping };
      },

      async project_mapping_bulk_assign({ instanceId, onlyUnmapped, excludeProjectIds }) {
        if (!store.getInstance(instanceId)) {
          throw new experimental_PluginRpcRefusal({
            code: "not_found",
            message: `YouTrack instance not found: ${instanceId}`,
          });
        }
        return bulkAssignProjectMappings({
          instanceId,
          onlyUnmapped: onlyUnmapped ?? true,
          excludeProjectIds: excludeProjectIds ?? [],
        });
      },

      async filter_save({ id, name, query, instanceId }) {
        const trimmedName = name.trim();
        if (!trimmedName) {
          throw new experimental_PluginRpcRefusal({
            code: "invalid",
            message: "Filter name cannot be empty.",
          });
        }
        const resolvedInstanceId = instanceId ?? null;
        if (resolvedInstanceId !== null && !store.getInstance(resolvedInstanceId)) {
          throw new experimental_PluginRpcRefusal({
            code: "not_found",
            message: `YouTrack instance not found: ${resolvedInstanceId}`,
          });
        }
        const filter = store.saveFilter({
          id,
          name: trimmedName,
          query,
          instanceId: resolvedInstanceId,
        });
        notifyChange("filter-saved", ["state"]);
        return { filter };
      },

      async filter_delete({ id }) {
        const deleted = store.deleteSavedFilter(id);
        if (deleted) {
          notifyChange("filter-deleted", ["state"]);
        }
        return { deleted };
      },

      async thread_scope_get({ threadId, projectId }) {
        const resolvedProjectId = await resolveThreadProjectId(threadId, projectId);
        const scope = resolveThreadScope({
          threadId,
          projectId: resolvedProjectId,
          store,
        });
        const binding = store.getThreadBinding(threadId);
        const issues = store.listThreadIssues(threadId);
        return { scope, binding, issues };
      },

      async thread_binding_set({ threadId, instanceId, projectShortNames }) {
        if (instanceId !== null && !store.getInstance(instanceId)) {
          throw new experimental_PluginRpcRefusal({
            code: "not_found",
            message: `YouTrack instance not found: ${instanceId}`,
          });
        }
        let normalizedCodes: string[] = [];
        try {
          normalizedCodes = normalizeProjectShortNames(projectShortNames ?? []);
        } catch (cause) {
          throw new experimental_PluginRpcRefusal({
            code: "invalid",
            message: formatError(cause),
          });
        }
        const binding = store.setThreadBinding(threadId, instanceId, normalizedCodes);
        const projectId = await resolveThreadProjectId(threadId);
        const scope = resolveThreadScope({ threadId, projectId, store });
        notifyChange("thread-binding-updated", ["state", `thread:${threadId}`]);
        return { binding, scope };
      },

      async thread_issue_attach({ threadId, instanceId, issueRef, makePrimary, source }) {
        const projectId = await resolveThreadProjectId(threadId);
        let resolved: { instanceId: string; issueId: string };
        try {
          resolved = await resolveIssueReference({
            issueRef,
            explicitInstanceId: instanceId,
            threadId,
            projectId,
          });
        } catch (cause) {
          throw new experimental_PluginRpcRefusal({
            code: "invalid",
            message: formatError(cause),
          });
        }

        const { created, link } = store.attachIssue({
          threadId,
          instanceId: resolved.instanceId,
          issueId: resolved.issueId,
          makePrimary,
          source: source ?? "manual",
        });

        notifyChange("thread-issue-attached", [
          "state",
          `thread:${threadId}`,
          `issue:${resolved.instanceId}:${resolved.issueId}`,
        ]);
        warmIssueCacheInBackground(resolved.instanceId, resolved.issueId);

        return {
          created,
          link,
          issues: store.listThreadIssues(threadId),
        };
      },

      async thread_issue_detach({ threadId, instanceId, issueId }) {
        const normalized = normalizeIssueId(issueId) ?? issueId;
        const removed = store.detachIssue({ threadId, instanceId, issueId: normalized });
        if (removed) {
          notifyChange("thread-issue-detached", [
            "state",
            `thread:${threadId}`,
            `issue:${instanceId}:${normalized}`,
          ]);
        }
        return {
          removed,
          issues: store.listThreadIssues(threadId),
        };
      },

      async thread_issue_set_primary({ threadId, instanceId, issueId }) {
        const normalized = normalizeIssueId(issueId) ?? issueId;
        const updated = store.setPrimaryIssue({ threadId, instanceId, issueId: normalized });
        if (updated) {
          notifyChange("thread-issue-primary-changed", ["state", `thread:${threadId}`]);
        }
        return {
          updated,
          issues: store.listThreadIssues(threadId),
        };
      },

      async threads_primary_issues({ keys }) {
        return store.listPrimaryIssuesForThreads(keys);
      },

      async issues_search({ instanceId, query, top, skip }, ctx) {
        const instances = instanceId
          ? [store.getInstance(instanceId)].filter((v): v is StoredInstanceRow => v !== null)
          : store.listInstances();

        const results: YouTrackIssueSummary[] = [];
        const errors: Array<{ instanceId: string; instanceName: string; error: string }> = [];

        await Promise.all(
          instances.map(async (inst) => {
            const config = await getConnectionConfig(inst.id);
            if (!config) {
              errors.push({
                instanceId: inst.id,
                instanceName: inst.name,
                error: "Permanent Token is not configured.",
              });
              return;
            }
            try {
              const items = await gateway.searchIssues(config, {
                query,
                top: top ?? 40,
                skip: skip ?? 0,
                signal: ctx.experimental_signal,
              });
              for (const item of items) {
                store.upsertIssueSummary(item);
                results.push(item);
              }
            } catch (cause) {
              errors.push({
                instanceId: inst.id,
                instanceName: inst.name,
                error: formatError(cause),
              });
            }
          }),
        );

        results.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
        const summarySettings = store.getSummarySettings();
        const cachedSummaries = store.getIssueSummariesBatch(
          results.map((item) => ({ instanceId: item.instanceId, issueId: item.id })),
        );
        const enriched = results.map((item) => {
          const cached = cachedSummaries.get(`${item.instanceId}::${item.id}`);
          const aiSummary =
            cached && isIssueSummaryCurrent(cached, item.updatedAt, summarySettings)
              ? cached.summary
              : null;
          return aiSummary ? { ...item, aiSummary } : item;
        });
        return { issues: enriched, errors };
      },

      async issue_get({ instanceId, issueId, refresh }, ctx): Promise<IssueGetResult> {
        const inst = store.getInstance(instanceId);
        if (!inst) {
          throw new experimental_PluginRpcRefusal({
            code: "not_found",
            message: `YouTrack instance not found: ${instanceId}`,
          });
        }
        const normalized = normalizeIssueId(issueId);
        if (!normalized) {
          throw new experimental_PluginRpcRefusal({
            code: "invalid",
            message: `Invalid issue ID: ${issueId}`,
          });
        }
        const [{ detail, error }, linkedThreads] = await Promise.all([
          fetchAndCacheIssueDetail(instanceId, normalized, {
            refresh,
            signal: ctx.experimental_signal,
          }),
          listLinkedThreadsForIssue(instanceId, normalized),
        ]);
        const suggestedBbProjectId = resolveBbProjectForIssue(instanceId, normalized, store);
        let enrichedIssue = detail;
        if (detail) {
          const { cached, fresh } = readCurrentCachedSummary(
            instanceId,
            normalized,
            detail.updatedAt,
          );
          if (cached && fresh) {
            enrichedIssue = { ...detail, aiSummary: cached.summary };
          }
        }
        return {
          issue: enrichedIssue,
          linkedThreads,
          suggestedBbProjectId,
          error,
        };
      },

      async issue_preview({ instanceId, issueId }, ctx): Promise<IssuePreview> {
        const inst = store.getInstance(instanceId);
        if (!inst) {
          throw new experimental_PluginRpcRefusal({
            code: "not_found",
            message: `YouTrack instance not found: ${instanceId}`,
          });
        }
        const normalized = normalizeIssueId(issueId);
        if (!normalized) {
          throw new experimental_PluginRpcRefusal({
            code: "invalid",
            message: `Invalid issue ID: ${issueId}`,
          });
        }

        const summarySettings = store.getSummarySettings();
        const summaryActive = Boolean(
          summarySettings.enabled && summarySettings.providerId && summarySettings.model,
        );
        const fallbackUrl = `${inst.baseUrl.replace(/\/+$/, "")}/issue/${encodeURIComponent(normalized)}`;
        const cached = store.getCachedIssue(instanceId, normalized);
        if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
          const updatedAt = cached.detail?.updatedAt ?? null;
          const { cached: sum, fresh } = readCurrentCachedSummary(
            instanceId,
            normalized,
            updatedAt,
          );
          const directShort = cached.detail ? buildDirectShortSummary(cached.detail) : null;
          if (!fresh && directShort === null && summaryActive) {
            triggerBackgroundSummary(instanceId, normalized);
          }
          return {
            found: true,
            instanceId: inst.id,
            instanceName: inst.name,
            issueId: normalized,
            summary: cached.summary,
            state: cached.state,
            type: cached.type,
            priority: cached.priority,
            assignee: cached.assignee,
            resolved: cached.resolved,
            url: cached.url,
            aiSummary: sum && fresh ? sum.summary : directShort || null,
            summaryEnabled: summaryActive,
          };
        }

        const { detail } = await fetchAndCacheIssueDetail(instanceId, normalized, {
          refresh: false,
          signal: ctx.experimental_signal,
        });
        if (!detail) {
          return {
            found: false,
            instanceId: inst.id,
            instanceName: inst.name,
            issueId: normalized,
            summary: cached?.summary ?? null,
            state: cached?.state ?? null,
            type: cached?.type ?? null,
            priority: cached?.priority ?? null,
            assignee: cached?.assignee ?? null,
            resolved: cached?.resolved ?? null,
            url: fallbackUrl,
            aiSummary: null,
            summaryEnabled: summaryActive,
          };
        }

        const { cached: sum, fresh } = readCurrentCachedSummary(
          instanceId,
          detail.id,
          detail.updatedAt,
        );
        const directShort = buildDirectShortSummary(detail);
        if (!fresh && directShort === null && summaryActive) {
          triggerBackgroundSummary(instanceId, detail.id);
        }

        return {
          found: true,
          instanceId: inst.id,
          instanceName: inst.name,
          issueId: detail.id,
          summary: detail.summary,
          state: detail.state,
          type: detail.type,
          priority: detail.priority,
          assignee: detail.assignee,
          resolved: detail.resolved,
          url: detail.url,
          aiSummary: sum && fresh ? sum.summary : directShort || null,
          summaryEnabled: summaryActive,
        };
      },
    });

    // --- Authenticated attachment proxy (never exposes token to browser) ---

    bb.http.route(
      "GET",
      "/attachment",
      async (c) => {
        const instanceId = c.req.query("instanceId") ?? "";
        const rawPath = c.req.query("path") ?? "";
        if (!instanceId || !rawPath) {
          return c.text("Missing instanceId or path query parameter.", 400);
        }

        const config = await getConnectionConfig(instanceId);
        if (!config) {
          return c.text("YouTrack instance not found or token not configured.", 404);
        }

        try {
          const fetched = await gateway.fetchAttachment(config, rawPath);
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
          return new Response(new Uint8Array(fetched.body), {
            status: 200,
            headers,
          });
        } catch (cause) {
          const msg = formatError(cause);
          const status = msg.includes("does not match") || msg.includes("not allowed") || msg.includes("escapes")
            ? 400
            : 502;
          return c.text(msg, status);
        }
      },
      { auth: "local" },
    );

    // --- @-mention provider ---

    bb.ui.registerMentionProvider({
      id: "youtrack",
      label: "YouTrack",
      triggers: ["@"],
      async search({ query, projectId, threadId }) {
        const scope = resolveThreadScope({ threadId, projectId, store });
        const allInstances = store.listInstances();
        if (allInstances.length === 0) return [];

        const targetInstances = scope
          ? allInstances.filter((inst) => inst.id === scope.instanceId)
          : allInstances;
        const showInstanceBadge = !scope && allInstances.length > 1;

        const trimmed = query.trim();
        const normalizedAsId = normalizeIssueId(trimmed);

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), MENTION_SEARCH_TIMEOUT_MS);

        try {
          const settled = await Promise.all(
            targetInstances.map(async (inst) => {
              const config = await getConnectionConfig(inst.id);
              if (!config) {
                return store.searchCachedIssues([inst.id], trimmed, 8);
              }
              try {
                let ytQuery: string;
                if (normalizedAsId) {
                  ytQuery = `issue id: ${normalizedAsId}`;
                } else {
                  const projectFilter =
                    scope && scope.instanceId === inst.id && scope.projectShortNames.length > 0
                      ? `project: ${scope.projectShortNames.join(", ")} `
                      : "";
                  ytQuery = trimmed
                    ? `${projectFilter}${trimmed}`
                    : `${projectFilter}#Unresolved sort by: updated desc`;
                }
                const found = await gateway.searchIssues(config, {
                  query: ytQuery,
                  top: 10,
                  signal: controller.signal,
                });
                for (const item of found) {
                  store.upsertIssueSummary(item);
                }
                return found;
              } catch {
                return store.searchCachedIssues([inst.id], trimmed, 8);
              }
            }),
          );

          const flat = settled.flat().slice(0, 15);
          return flat.map((issue) => {
            const parts: string[] = [];
            if (showInstanceBadge) parts.push(`[${issue.instanceName}]`);
            if (issue.state) parts.push(issue.state);
            if (issue.assignee) parts.push(issue.assignee);
            return {
              id: encodeMentionItemId(issue.instanceId, issue.id),
              title: `${issue.id} ${issue.summary}`,
              subtitle: parts.length > 0 ? parts.join(" · ") : issue.instanceName,
              icon: "youtrack/youtrack",
            };
          });
        } finally {
          clearTimeout(timer);
        }
      },

      async resolve(itemId) {
        const decoded = decodeMentionItemId(itemId);
        if (!decoded) {
          throw new Error(`Invalid YouTrack mention item: ${itemId}`);
        }
        const { detail, error } = await fetchAndCacheIssueDetail(
          decoded.instanceId,
          decoded.issueId,
          { refresh: false },
        );
        if (!detail) {
          throw new Error(
            `Could not load YouTrack issue ${decoded.issueId}: ${error ?? "not found"}`,
          );
        }
        return {
          context: formatMentionContext(detail),
        };
      },
    });

    // --- Auto-attach hook (fast, deterministic, zero guessing) ---

    bb.experimental_hooks.on("message.dispatch", (ctx) => {
      try {
        const instances = store.listInstances();
        if (instances.length === 0) return { action: "proceed" };

        const threadId = ctx.thread.id;
        let attachedAny = false;

        // 1. Auto-attach from @-mention blocks
        const mentioned = extractMentionedYouTrackIds(ctx.input.blocks, bb.pluginId);
        for (const ref of mentioned) {
          if (!store.getInstance(ref.instanceId)) continue;
          const { created } = store.attachIssue({
            threadId,
            instanceId: ref.instanceId,
            issueId: ref.issueId,
            source: "mention",
          });
          if (created) {
            attachedAny = true;
            warmIssueCacheInBackground(ref.instanceId, ref.issueId);
          }
        }

        // 2. Auto-attach from full YouTrack URLs matching a configured instance
        const urls = extractIssueUrlsFromText(ctx.input.text, instances);
        for (const ref of urls) {
          const { created } = store.attachIssue({
            threadId,
            instanceId: ref.instanceId,
            issueId: ref.issueId,
            source: "url",
          });
          if (created) {
            attachedAny = true;
            warmIssueCacheInBackground(ref.instanceId, ref.issueId);
          }
        }

        // 3. Auto-attach from git branch name ONLY if the project has an explicit mapping
        if (ctx.project?.id && ctx.environment?.branchName) {
          const mapping = store.getProjectMapping(ctx.project.id);
          if (mapping) {
            const allowedCodes =
              mapping.projectShortNames.length > 0
                ? mapping.projectShortNames
                : store
                    .listInstanceProjects(mapping.instanceId)
                    .filter((p) => !p.archived)
                    .map((p) => p.shortName);
            const branchIssueId = extractIssueIdFromBranch(
              ctx.environment.branchName,
              allowedCodes,
            );
            if (branchIssueId) {
              const { created } = store.attachIssue({
                threadId,
                instanceId: mapping.instanceId,
                issueId: branchIssueId,
                source: "branch",
              });
              if (created) {
                attachedAny = true;
                warmIssueCacheInBackground(mapping.instanceId, branchIssueId);
              }
            }
          }
        }

        if (attachedAny) {
          notifyChange("auto-attach-dispatch", ["state", `thread:${threadId}`]);
        }
      } catch (cause) {
        bb.log.warn(`message.dispatch auto-attach failed: ${formatError(cause)}`);
      }
      return { action: "proceed" };
    });

    // --- Thread lifecycle listeners ---

    async function inspectThreadBranch(thread: {
      id: string;
      projectId: string | null;
      environmentId?: string | null;
    }): Promise<void> {
      if (disposed || !thread.projectId || !thread.environmentId) return;
      if (!store.getProjectMapping(thread.projectId)) return;
      try {
        const env = await bb.sdk.environments.get({ environmentId: thread.environmentId });
        await tryAutoAttachFromBranch(thread.id, thread.projectId, env.branchName);
      } catch {
        // Ignore if environment is not ready yet
      }
    }

    bb.events.on("thread.created", async ({ thread }) => {
      await inspectThreadBranch(thread);
    });

    bb.events.on("thread.active", async ({ thread }) => {
      await inspectThreadBranch(thread);
    });

    bb.events.on("thread.deleted", ({ thread }) => {
      store.deleteThreadState(thread.id);
      notifyChange("thread-deleted", ["state", `thread:${thread.id}`]);
    });

    bb.onDispose(() => {
      disposed = true;
      inFlightSummaries.clear();
    });

    // --- CLI `bb youtrack` ---

    bb.cli.register(
      defineCli({
        name: "youtrack",
        summary: "Inspect YouTrack instances, bind threads, and link YouTrack issues",
        commands: {
          status: cliCommand({
            summary: "Show configured YouTrack instances, project mappings, and link count",
            options: {
              json: { type: "boolean", description: "Emit machine-readable JSON" },
            },
            async run(input, ctx) {
              const state = await buildState();
              const linkCount = store.countLinks();
              const currentThreadScope = ctx.threadId
                ? resolveThreadScope({
                    threadId: ctx.threadId,
                    projectId: ctx.projectId ?? null,
                    store,
                  })
                : null;
              const currentThreadIssues = ctx.threadId
                ? store.listThreadIssues(ctx.threadId)
                : [];

              const payload = {
                pluginId: bb.pluginId,
                instances: state.instances.map((inst) => ({
                  id: inst.id,
                  name: inst.name,
                  baseUrl: inst.baseUrl,
                  isDefault: inst.isDefault,
                  hasToken: inst.hasToken,
                  currentUserLogin: inst.currentUserLogin,
                  projectCount: inst.projects.length,
                  lastError: inst.lastError,
                })),
                mappings: state.mappings,
                linkCount,
                ...(ctx.threadId
                  ? {
                      currentThread: {
                        threadId: ctx.threadId,
                        scope: currentThreadScope,
                        issues: currentThreadIssues,
                      },
                    }
                  : {}),
              };

              if (input.options.json) {
                return { exitCode: 0, stdout: JSON.stringify(payload, null, 2) };
              }

              const lines: string[] = [];
              lines.push(`Instances: ${state.instances.length}`);
              for (const inst of state.instances) {
                const flags = [
                  inst.isDefault ? "default" : null,
                  inst.hasToken ? "token" : "no-token",
                  `${inst.projects.length} projects`,
                ]
                  .filter(Boolean)
                  .join(", ");
                lines.push(`  - ${inst.id} (${inst.name}): ${inst.baseUrl} [${flags}]`);
              }
              lines.push(`Project mappings: ${state.mappings.length}`);
              lines.push(`Linked thread-issue pairs: ${linkCount}`);
              if (ctx.threadId) {
                lines.push(
                  `Current thread (${ctx.threadId}): ${
                    currentThreadScope
                      ? `${currentThreadScope.instanceId} (${currentThreadScope.source})`
                      : "unbound"
                  }`,
                );
                if (currentThreadIssues.length > 0) {
                  lines.push(
                    `  Attached: ${currentThreadIssues
                      .map((i) => `${i.issueId}${i.isPrimary ? "*" : ""}`)
                      .join(", ")}`,
                  );
                }
              }
              return { exitCode: 0, stdout: lines.join("\n") };
            },
          }),

          instances: cliCommand({
            summary: "List configured YouTrack instances and cached projects",
            options: {
              json: { type: "boolean", description: "Emit machine-readable JSON" },
            },
            async run(input) {
              const tokens = await readTokenMap();
              const instances = store.listInstanceViews((id) => Boolean(tokens[id]));
              if (input.options.json) {
                return { exitCode: 0, stdout: JSON.stringify({ instances }, null, 2) };
              }
              if (instances.length === 0) {
                return {
                  exitCode: 0,
                  stdout: "No YouTrack instances configured. Open Settings -> YouTrack or run `bb youtrack instance add`.",
                };
              }
              const lines = instances.map((inst) => {
                const user = inst.currentUserLogin ? ` as @${inst.currentUserLogin}` : "";
                const codes = inst.projects
                  .filter((p) => !p.archived)
                  .map((p) => p.shortName)
                  .slice(0, 10)
                  .join(", ");
                return `${inst.id}\t${inst.name}\t${inst.baseUrl}${user}\t${
                  inst.hasToken ? "token:yes" : "token:no"
                }${codes ? `\tprojects:${codes}` : ""}`;
              });
              return { exitCode: 0, stdout: lines.join("\n") };
            },
          }),

          "instance add": cliCommand({
            summary: "Add or update a YouTrack instance",
            positionals: [
              { name: "name", description: "Display name (e.g. Work)", required: true },
              { name: "baseUrl", description: "Base URL (e.g. https://yt.example.com)", required: true },
            ],
            options: {
              id: { type: "string", description: "Stable instance slug (defaults to slugified name)" },
              token: {
                type: "string",
                stdin: true,
                description: "YouTrack Permanent Token (prefer --token-stdin)",
              },
              default: { type: "boolean", description: "Mark as default instance" },
              "no-test": { type: "boolean", description: "Skip live connection check" },
              json: { type: "boolean", description: "Emit machine-readable JSON" },
            },
            async run(input, ctx) {
              let baseUrl: string;
              let id: string;
              try {
                baseUrl = normalizeBaseUrl(input.positionals.baseUrl);
                id = input.options.id
                  ? slugifyInstanceId(input.options.id)
                  : slugifyInstanceId(input.positionals.name);
              } catch (cause) {
                throw new PluginCliError(formatError(cause), { code: "invalid_value" });
              }

              store.upsertInstance({
                id,
                name: input.positionals.name.trim(),
                baseUrl,
                isDefault: Boolean(input.options.default),
              });
              if (input.options.token) {
                await writeInstanceToken(id, input.options.token);
              }

              let check: { ok: boolean; error: string | null } | null = null;
              if (!input.options["no-test"] && input.options.token) {
                check = await testInstanceConnection(id, ctx.signal);
              }
              notifyChange("cli-instance-add", ["state"]);
              const view = await getInstanceView(id);

              if (input.options.json) {
                return {
                  exitCode: 0,
                  stdout: JSON.stringify({ instance: view, check }, null, 2),
                };
              }
              return {
                exitCode: 0,
                stdout: `Saved instance ${id} (${baseUrl})${
                  check ? (check.ok ? " — connected" : ` — check failed: ${check.error}`) : ""
                }`,
              };
            },
          }),

          "instance remove": cliCommand({
            summary: "Remove a YouTrack instance and its stored token",
            positionals: [
              { name: "id", description: "Instance ID", required: true },
            ],
            options: {
              json: { type: "boolean", description: "Emit machine-readable JSON" },
            },
            async run(input) {
              const deleted = store.deleteInstance(input.positionals.id);
              await writeInstanceToken(input.positionals.id, null);
              if (deleted) {
                notifyChange("cli-instance-remove", ["state"]);
              }
              if (input.options.json) {
                return {
                  exitCode: 0,
                  stdout: JSON.stringify({ id: input.positionals.id, deleted }, null, 2),
                };
              }
              return {
                exitCode: 0,
                stdout: deleted
                  ? `Removed instance ${input.positionals.id}.`
                  : `Instance ${input.positionals.id} did not exist.`,
              };
            },
          }),

          "map list": cliCommand({
            summary: "List BB projects and their YouTrack instance mappings",
            options: {
              json: { type: "boolean", description: "Emit machine-readable JSON" },
            },
            async run(input) {
              const [projects, mappings] = await Promise.all([
                listBbProjects(),
                Promise.resolve(store.listProjectMappings()),
              ]);
              const mappingByProject = new Map(mappings.map((m) => [m.bbProjectId, m]));
              const rows = projects.map((project) => {
                const mapping = mappingByProject.get(project.id) ?? null;
                return {
                  bbProjectId: project.id,
                  bbProjectName: project.name,
                  path: project.path,
                  instanceId: mapping?.instanceId ?? null,
                  projectShortNames: mapping?.projectShortNames ?? [],
                };
              });

              if (input.options.json) {
                return { exitCode: 0, stdout: JSON.stringify({ mappings: rows }, null, 2) };
              }
              if (rows.length === 0) {
                return { exitCode: 0, stdout: "No BB projects found." };
              }
              const lines = rows.map((row) => {
                const target = row.instanceId
                  ? `${row.instanceId}${
                      row.projectShortNames.length > 0
                        ? ` (${row.projectShortNames.join(", ")})`
                        : " (all projects)"
                    }`
                  : "(unmapped)";
                return `${row.bbProjectId}\t${row.bbProjectName}\t->\t${target}`;
              });
              return { exitCode: 0, stdout: lines.join("\n") };
            },
          }),

          "map set": cliCommand({
            summary: "Map a BB project to a YouTrack instance and optional project codes",
            positionals: [
              { name: "bbProjectId", description: "BB project ID (proj_...)", required: true },
            ],
            options: {
              instance: {
                type: "string",
                required: true,
                description: "YouTrack instance ID",
              },
              projects: {
                type: "string",
                repeatable: true,
                split: ",",
                description: "Optional comma-separated YouTrack project short names (e.g. DEV,OPS)",
              },
              json: { type: "boolean", description: "Emit machine-readable JSON" },
            },
            async run(input) {
              const instanceId = input.options.instance;
              if (!store.getInstance(instanceId)) {
                throw new PluginCliError(`Unknown YouTrack instance: ${instanceId}`, {
                  code: "instance_not_found",
                  hint: "Run `bb youtrack instances` to list configured instances.",
                });
              }
              let codes: string[] = [];
              try {
                codes = normalizeProjectShortNames(input.options.projects ?? []);
              } catch (cause) {
                throw new PluginCliError(formatError(cause), { code: "invalid_project_code" });
              }
              const mapping = store.setProjectMapping(
                input.positionals.bbProjectId,
                instanceId,
                codes,
              );
              notifyChange("cli-map-set", ["state"]);
              if (input.options.json) {
                return { exitCode: 0, stdout: JSON.stringify({ mapping }, null, 2) };
              }
              return {
                exitCode: 0,
                stdout: `Mapped ${input.positionals.bbProjectId} -> ${instanceId}${
                  codes.length > 0 ? ` (${codes.join(", ")})` : " (all projects)"
                }`,
              };
            },
          }),

          "map remove": cliCommand({
            summary: "Remove YouTrack mapping from a BB project",
            positionals: [
              { name: "bbProjectId", description: "BB project ID (proj_...)", required: true },
            ],
            options: {
              json: { type: "boolean", description: "Emit machine-readable JSON" },
            },
            async run(input) {
              const existed = store.getProjectMapping(input.positionals.bbProjectId) !== null;
              store.setProjectMapping(input.positionals.bbProjectId, null, []);
              if (existed) {
                notifyChange("cli-map-remove", ["state"]);
              }
              if (input.options.json) {
                return {
                  exitCode: 0,
                  stdout: JSON.stringify(
                    { bbProjectId: input.positionals.bbProjectId, removed: existed },
                    null,
                    2,
                  ),
                };
              }
              return {
                exitCode: 0,
                stdout: existed
                  ? `Removed YouTrack mapping for ${input.positionals.bbProjectId}.`
                  : `Project ${input.positionals.bbProjectId} had no YouTrack mapping.`,
              };
            },
          }),

          "map bulk": cliCommand({
            summary: "Map existing BB projects to a YouTrack instance in bulk",
            options: {
              instance: {
                type: "string",
                required: true,
                description: "Target YouTrack instance ID",
              },
              exclude: {
                type: "string",
                repeatable: true,
                split: ",",
                description: "Comma-separated or repeated BB project IDs to skip",
              },
              all: {
                type: "boolean",
                description: "Overwrite existing mappings too (default: only unmapped projects)",
              },
              json: { type: "boolean", description: "Emit machine-readable JSON" },
            },
            async run(input) {
              const instanceId = input.options.instance;
              if (!store.getInstance(instanceId)) {
                throw new PluginCliError(`Unknown YouTrack instance: ${instanceId}`, {
                  code: "instance_not_found",
                  hint: "Run `bb youtrack instances` to list configured instances.",
                });
              }
              const result = await bulkAssignProjectMappings({
                instanceId,
                onlyUnmapped: !input.options.all,
                excludeProjectIds: input.options.exclude ?? [],
              });
              if (input.options.json) {
                return { exitCode: 0, stdout: JSON.stringify(result, null, 2) };
              }
              return {
                exitCode: 0,
                stdout: `Mapped ${result.assigned.length} project(s) to ${instanceId} (skipped ${result.skipped.length}).`,
              };
            },
          }),

          bind: cliCommand({
            summary: "Explicitly bind a thread to a YouTrack instance and optional project codes",
            options: {
              instance: { type: "string", description: "YouTrack instance ID" },
              projects: {
                type: "string",
                repeatable: true,
                split: ",",
                description: "Comma-separated or repeated YouTrack project short names (e.g. DEV,OPS)",
              },
              thread: { type: "string", description: "Target BB thread ID (defaults to current thread)" },
              clear: { type: "boolean", description: "Remove explicit thread binding" },
              json: { type: "boolean", description: "Emit machine-readable JSON" },
            },
            async run(input, ctx) {
              const threadId = input.options.thread ?? ctx.threadId;
              if (!threadId) {
                throw new PluginCliError("No thread ID specified.", {
                  code: "missing_thread",
                  hint: "Pass `--thread <thread-id>` when running outside a BB thread.",
                });
              }

              if (input.options.clear) {
                store.setThreadBinding(threadId, null, []);
                notifyChange("cli-bind-clear", ["state", `thread:${threadId}`]);
                if (input.options.json) {
                  return {
                    exitCode: 0,
                    stdout: JSON.stringify({ threadId, binding: null }, null, 2),
                  };
                }
                return { exitCode: 0, stdout: `Cleared YouTrack binding for ${threadId}.` };
              }

              const instanceId = input.options.instance;
              if (!instanceId) {
                throw new PluginCliError("Missing required option --instance.", {
                  code: "missing_instance",
                  hint: "Run `bb youtrack instances` to list configured instance IDs, or pass `--clear`.",
                });
              }
              if (!store.getInstance(instanceId)) {
                throw new PluginCliError(`Unknown YouTrack instance: ${instanceId}`, {
                  code: "instance_not_found",
                  hint: "Run `bb youtrack instances` to list configured instances.",
                });
              }

              let codes: string[] = [];
              try {
                codes = normalizeProjectShortNames(input.options.projects ?? []);
              } catch (cause) {
                throw new PluginCliError(formatError(cause), { code: "invalid_project_code" });
              }

              const binding = store.setThreadBinding(threadId, instanceId, codes);
              const projectId = await resolveThreadProjectId(threadId, ctx.projectId);
              const scope = resolveThreadScope({ threadId, projectId, store });
              notifyChange("cli-bind", ["state", `thread:${threadId}`]);

              if (input.options.json) {
                return {
                  exitCode: 0,
                  stdout: JSON.stringify({ threadId, binding, scope }, null, 2),
                };
              }
              return {
                exitCode: 0,
                stdout: `Bound ${threadId} -> ${instanceId}${
                  codes.length > 0 ? ` (${codes.join(", ")})` : ""
                }`,
              };
            },
          }),

          attach: cliCommand({
            summary: "Attach a YouTrack issue (ID or full URL) to a BB thread",
            positionals: [
              {
                name: "issue",
                description: "Issue ID (e.g. DEV-123) or full YouTrack issue URL",
                required: true,
              },
            ],
            options: {
              instance: { type: "string", description: "Explicit YouTrack instance ID" },
              thread: { type: "string", description: "Target BB thread ID (defaults to current thread)" },
              primary: { type: "boolean", description: "Set this issue as the thread's primary issue" },
              json: { type: "boolean", description: "Emit machine-readable JSON" },
            },
            async run(input, ctx) {
              const threadId = input.options.thread ?? ctx.threadId;
              if (!threadId) {
                throw new PluginCliError("No thread ID specified.", {
                  code: "missing_thread",
                  hint: "Pass `--thread <thread-id>` when running outside a BB thread.",
                });
              }

              const projectId = await resolveThreadProjectId(threadId, ctx.projectId);
              let resolved: { instanceId: string; issueId: string };
              try {
                resolved = await resolveIssueReference({
                  issueRef: input.positionals.issue,
                  explicitInstanceId: input.options.instance,
                  threadId,
                  projectId,
                });
              } catch (cause) {
                throw new PluginCliError(formatError(cause), {
                  code: "unresolved_issue",
                  hint: "Pass `--instance <id>`, bind the thread with `bb youtrack bind`, or pass the full issue URL.",
                });
              }

              const { created, link } = store.attachIssue({
                threadId,
                instanceId: resolved.instanceId,
                issueId: resolved.issueId,
                makePrimary: Boolean(input.options.primary),
                source: "cli",
              });

              notifyChange("cli-attach", [
                "state",
                `thread:${threadId}`,
                `issue:${resolved.instanceId}:${resolved.issueId}`,
              ]);
              warmIssueCacheInBackground(resolved.instanceId, resolved.issueId);

              if (input.options.json) {
                return {
                  exitCode: 0,
                  stdout: JSON.stringify({ created, link }, null, 2),
                };
              }
              return {
                exitCode: 0,
                stdout: `${created ? "Attached" : "Already attached"} ${link.issueId} (${link.instanceId}) to ${threadId}${
                  link.isPrimary ? " [primary]" : ""
                }`,
              };
            },
          }),

          detach: cliCommand({
            summary: "Detach a YouTrack issue from a BB thread",
            positionals: [
              { name: "issue", description: "Issue ID (e.g. DEV-123) or URL", required: true },
            ],
            options: {
              instance: { type: "string", description: "Explicit YouTrack instance ID" },
              thread: { type: "string", description: "Target BB thread ID (defaults to current thread)" },
              json: { type: "boolean", description: "Emit machine-readable JSON" },
            },
            async run(input, ctx) {
              const threadId = input.options.thread ?? ctx.threadId;
              if (!threadId) {
                throw new PluginCliError("No thread ID specified.", {
                  code: "missing_thread",
                  hint: "Pass `--thread <thread-id>` when running outside a BB thread.",
                });
              }

              const existing = store.listThreadIssues(threadId);
              const instances = store.listInstances();
              const fromUrl = parseIssueUrl(input.positionals.issue, instances);
              const targetIssueId =
                fromUrl?.issueId ?? normalizeIssueId(input.positionals.issue);
              if (!targetIssueId) {
                throw new PluginCliError(
                  `Invalid issue ID: ${input.positionals.issue}`,
                  { code: "invalid_issue" },
                );
              }

              const targetInstanceId =
                input.options.instance ??
                fromUrl?.instanceId ??
                existing.find((l) => l.issueId === targetIssueId)?.instanceId;

              if (!targetInstanceId) {
                if (input.options.json) {
                  return {
                    exitCode: 0,
                    stdout: JSON.stringify(
                      { threadId, issueId: targetIssueId, removed: false },
                      null,
                      2,
                    ),
                  };
                }
                return {
                  exitCode: 0,
                  stdout: `${targetIssueId} is not attached to ${threadId}.`,
                };
              }

              const removed = store.detachIssue({
                threadId,
                instanceId: targetInstanceId,
                issueId: targetIssueId,
              });
              if (removed) {
                notifyChange("cli-detach", [
                  "state",
                  `thread:${threadId}`,
                  `issue:${targetInstanceId}:${targetIssueId}`,
                ]);
              }
              if (input.options.json) {
                return {
                  exitCode: 0,
                  stdout: JSON.stringify(
                    { threadId, instanceId: targetInstanceId, issueId: targetIssueId, removed },
                    null,
                    2,
                  ),
                };
              }
              return {
                exitCode: 0,
                stdout: removed
                  ? `Detached ${targetIssueId} (${targetInstanceId}) from ${threadId}.`
                  : `${targetIssueId} was not attached to ${threadId}.`,
              };
            },
          }),

          threads: cliCommand({
            summary: "List BB threads linked to a YouTrack issue",
            positionals: [
              { name: "issue", description: "Issue ID (e.g. DEV-123) or full URL", required: true },
            ],
            options: {
              instance: { type: "string", description: "Explicit YouTrack instance ID" },
              json: { type: "boolean", description: "Emit machine-readable JSON" },
            },
            async run(input, ctx) {
              const projectId = ctx.threadId
                ? await resolveThreadProjectId(ctx.threadId, ctx.projectId)
                : (ctx.projectId ?? null);
              let resolved: { instanceId: string; issueId: string };
              try {
                resolved = await resolveIssueReference({
                  issueRef: input.positionals.issue,
                  explicitInstanceId: input.options.instance,
                  threadId: ctx.threadId ?? null,
                  projectId,
                });
              } catch (cause) {
                throw new PluginCliError(formatError(cause), {
                  code: "unresolved_issue",
                  hint: "Pass `--instance <id>` or the full YouTrack issue URL.",
                });
              }

              const threads = await listLinkedThreadsForIssue(
                resolved.instanceId,
                resolved.issueId,
              );
              if (input.options.json) {
                return {
                  exitCode: 0,
                  stdout: JSON.stringify(
                    {
                      instanceId: resolved.instanceId,
                      issueId: resolved.issueId,
                      threads,
                    },
                    null,
                    2,
                  ),
                };
              }
              if (threads.length === 0) {
                return {
                  exitCode: 0,
                  stdout: `No BB threads linked to ${resolved.issueId} (${resolved.instanceId}).`,
                };
              }
              const lines = threads.map(
                (t) => `${t.threadId}\t${t.status}\t${t.isPrimary ? "primary" : "linked"}\t${t.title}`,
              );
              return { exitCode: 0, stdout: lines.join("\n") };
            },
          }),

          show: cliCommand({
            summary: "Show YouTrack issue details and linked BB threads",
            positionals: [
              { name: "issue", description: "Issue ID (e.g. DEV-123) or full URL", required: true },
            ],
            options: {
              instance: { type: "string", description: "Explicit YouTrack instance ID" },
              refresh: { type: "boolean", description: "Bypass cache and fetch fresh from YouTrack" },
              json: { type: "boolean", description: "Emit machine-readable JSON" },
            },
            async run(input, ctx) {
              const projectId = ctx.threadId
                ? await resolveThreadProjectId(ctx.threadId, ctx.projectId)
                : (ctx.projectId ?? null);
              let resolved: { instanceId: string; issueId: string };
              try {
                resolved = await resolveIssueReference({
                  issueRef: input.positionals.issue,
                  explicitInstanceId: input.options.instance,
                  threadId: ctx.threadId ?? null,
                  projectId,
                });
              } catch (cause) {
                throw new PluginCliError(formatError(cause), {
                  code: "unresolved_issue",
                  hint: "Pass `--instance <id>` or the full YouTrack issue URL.",
                });
              }

              const [{ detail, error }, linkedThreads] = await Promise.all([
                fetchAndCacheIssueDetail(resolved.instanceId, resolved.issueId, {
                  refresh: Boolean(input.options.refresh),
                  signal: ctx.signal,
                }),
                listLinkedThreadsForIssue(resolved.instanceId, resolved.issueId),
              ]);

              if (!detail) {
                throw new PluginCliError(
                  `Issue ${resolved.issueId} not found on instance ${resolved.instanceId}${
                    error ? ` (${error})` : ""
                  }.`,
                  { code: "issue_not_found" },
                );
              }

              if (input.options.json) {
                return {
                  exitCode: 0,
                  stdout: JSON.stringify({ issue: detail, linkedThreads }, null, 2),
                };
              }

              const lines: string[] = [];
              lines.push(`${detail.id}: ${detail.summary}`);
              lines.push(`URL: ${detail.url}`);
              lines.push(
                [
                  detail.state ? `State: ${detail.state}` : null,
                  detail.type ? `Type: ${detail.type}` : null,
                  detail.priority ? `Priority: ${detail.priority}` : null,
                  detail.assignee ? `Assignee: ${detail.assignee}` : null,
                ]
                  .filter(Boolean)
                  .join(" | "),
              );
              if (detail.description.trim()) {
                lines.push("");
                lines.push(detail.description.trim().slice(0, 4000));
              }
              if (detail.links.length > 0) {
                lines.push("");
                lines.push("Links:");
                for (const link of detail.links.slice(0, 20)) {
                  lines.push(`  - ${link.linkType}: ${link.issueId} ${link.summary}`);
                }
              }
              if (linkedThreads.length > 0) {
                lines.push("");
                lines.push("Linked BB threads:");
                for (const t of linkedThreads) {
                  lines.push(`  - ${t.threadId} (${t.status}): ${t.title}`);
                }
              }
              return { exitCode: 0, stdout: lines.join("\n") };
            },
          }),

          "summary-config": cliCommand({
            summary: "Inspect or configure AI issue summary generation settings",
            options: {
              enable: { type: "boolean", description: "Enable automatic AI issue summaries" },
              disable: { type: "boolean", description: "Disable automatic AI issue summaries" },
              provider: { type: "string", description: "AI provider ID (e.g. codex, claude-code)" },
              model: { type: "string", description: "Model ID for the selected provider" },
              reasoning: {
                type: "string",
                description: "Reasoning level (default: low)",
              },
              prompt: {
                type: "string",
                description: "Custom summary prompt instructions",
              },
              "reset-prompt": {
                type: "boolean",
                description: "Reset custom prompt back to the built-in default",
              },
              json: { type: "boolean", description: "Emit machine-readable JSON" },
            },
            async run(input) {
              if (input.options.enable && input.options.disable) {
                throw new PluginCliError("Cannot pass both --enable and --disable.", {
                  code: "conflicting_options",
                });
              }
              if (input.options.prompt !== undefined && input.options["reset-prompt"]) {
                throw new PluginCliError("Cannot pass both --prompt and --reset-prompt.", {
                  code: "conflicting_options",
                });
              }

              const current = store.getSummarySettings();
              const hasMutation =
                input.options.enable !== undefined ||
                input.options.disable !== undefined ||
                input.options.provider !== undefined ||
                input.options.model !== undefined ||
                input.options.reasoning !== undefined ||
                input.options.prompt !== undefined ||
                input.options["reset-prompt"] === true;

              let settings = current;
              if (hasMutation) {
                const nextProvider =
                  input.options.provider !== undefined
                    ? input.options.provider
                    : current.providerId;
                const nextModel =
                  input.options.model !== undefined ? input.options.model : current.model;

                let nextEnabled: boolean | undefined;
                if (input.options.enable) {
                  nextEnabled = true;
                } else if (input.options.disable) {
                  nextEnabled = false;
                } else if (
                  !current.enabled &&
                  Boolean(nextProvider && nextModel) &&
                  (input.options.provider !== undefined || input.options.model !== undefined)
                ) {
                  nextEnabled = true;
                }

                settings = store.setSummarySettings({
                  ...(nextEnabled !== undefined ? { enabled: nextEnabled } : {}),
                  ...(input.options.provider !== undefined
                    ? { providerId: input.options.provider }
                    : {}),
                  ...(input.options.model !== undefined ? { model: input.options.model } : {}),
                  ...(input.options.reasoning !== undefined
                    ? { reasoningLevel: input.options.reasoning }
                    : {}),
                  ...(input.options["reset-prompt"]
                    ? { prompt: null }
                    : input.options.prompt !== undefined
                      ? { prompt: input.options.prompt }
                      : {}),
                });
                notifyChange("cli-summary-config", ["state", "summary-settings"]);
              }

              if (input.options.json) {
                return { exitCode: 0, stdout: JSON.stringify({ settings }, null, 2) };
              }

              const lines = [
                `AI Summary: ${settings.enabled ? "enabled" : "disabled"}`,
                `Provider: ${settings.providerId ?? "(not set)"}`,
                `Model: ${settings.model ?? "(not set)"}`,
                `Reasoning: ${settings.reasoningLevel}`,
                `Prompt: ${settings.prompt ? `custom (${settings.prompt.length} chars)` : "built-in default"}`,
              ];
              return { exitCode: 0, stdout: lines.join("\n") };
            },
          }),
        },
      }),
    );
  };
}

export default createYouTrackPlugin();

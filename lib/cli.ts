import {
  cliCommand,
  defineCli,
  PluginCliError,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { WorkspaceError, type YouTrackWorkspace } from "./workspace";

function jsonResult(payload: unknown) {
  return { exitCode: 0, stdout: JSON.stringify(payload, null, 2) };
}

function requireThreadId(optionThread: string | undefined, ctxThread: string | undefined): string {
  const threadId = optionThread ?? ctxThread;
  if (!threadId) {
    throw new PluginCliError("No thread ID specified.", {
      code: "missing_thread",
      hint: "Pass `--thread <thread-id>` when running outside a BB thread.",
    });
  }
  return threadId;
}

function rethrowCliError(
  cause: unknown,
  mapping: { notFoundCode?: string; notFoundHint?: string; invalidCode: string; invalidHint?: string },
): never {
  if (cause instanceof WorkspaceError) {
    if (cause.code === "not_found" && mapping.notFoundCode) {
      throw new PluginCliError(cause.message, {
        code: mapping.notFoundCode,
        ...(mapping.notFoundHint ? { hint: mapping.notFoundHint } : {}),
      });
    }
    throw new PluginCliError(cause.message, {
      code: mapping.invalidCode,
      ...(mapping.invalidHint ? { hint: mapping.invalidHint } : {}),
    });
  }
  throw cause;
}

export function registerYouTrackCli(bb: BbPluginApi, workspace: YouTrackWorkspace): void {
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
            const state = await workspace.buildState();
            const linkCount = workspace.countLinks();
            const currentThread = ctx.threadId
              ? await workspace.getThreadScope(ctx.threadId, ctx.projectId ?? null)
              : null;

            const payload = {
              pluginId: workspace.pluginId,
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
              ...(ctx.threadId && currentThread
                ? {
                    currentThread: {
                      threadId: ctx.threadId,
                      scope: currentThread.scope,
                      issues: currentThread.issues,
                    },
                  }
                : {}),
            };

            if (input.options.json) return jsonResult(payload);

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
            if (ctx.threadId && currentThread) {
              lines.push(
                `Current thread (${ctx.threadId}): ${
                  currentThread.scope
                    ? `${currentThread.scope.instanceId} (${currentThread.scope.source})`
                    : "unbound"
                }`,
              );
              if (currentThread.issues.length > 0) {
                lines.push(
                  `  Attached: ${currentThread.issues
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
            const instances = await workspace.listInstanceViews();
            if (input.options.json) return jsonResult({ instances });
            if (instances.length === 0) {
              return {
                exitCode: 0,
                stdout:
                  "No YouTrack instances configured. Open Settings -> YouTrack or run `bb youtrack instance add`.",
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
            let result;
            try {
              result = await workspace.saveInstance(
                {
                  id: input.options.id,
                  name: input.positionals.name,
                  baseUrl: input.positionals.baseUrl,
                  token: input.options.token,
                  isDefault: input.options.default,
                  testConnection: !input.options["no-test"] && Boolean(input.options.token),
                  reason: "cli-instance-add",
                },
                ctx.signal,
              );
            } catch (cause) {
              rethrowCliError(cause, { invalidCode: "invalid_value" });
            }

            if (input.options.json) {
              return jsonResult({ instance: result.instance, check: result.check });
            }
            return {
              exitCode: 0,
              stdout: `Saved instance ${result.instance.id} (${result.instance.baseUrl})${
                result.check
                  ? result.check.ok
                    ? " — connected"
                    : ` — check failed: ${result.check.error}`
                  : ""
              }`,
            };
          },
        }),

        "instance remove": cliCommand({
          summary: "Remove a YouTrack instance and its stored token",
          positionals: [{ name: "id", description: "Instance ID", required: true }],
          options: {
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input) {
            const { deleted } = await workspace.deleteInstance(
              input.positionals.id,
              "cli-instance-remove",
            );
            if (input.options.json) {
              return jsonResult({ id: input.positionals.id, deleted });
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
            const state = await workspace.buildState();
            const mappingByProject = new Map(state.mappings.map((m) => [m.bbProjectId, m]));
            const rows = state.projects.map((project) => {
              const mapping = mappingByProject.get(project.id) ?? null;
              return {
                bbProjectId: project.id,
                bbProjectName: project.name,
                path: project.path,
                instanceId: mapping?.instanceId ?? null,
                projectShortNames: mapping?.projectShortNames ?? [],
              };
            });

            if (input.options.json) return jsonResult({ mappings: rows });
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
            let mapping;
            try {
              ({ mapping } = workspace.setProjectMapping({
                bbProjectId: input.positionals.bbProjectId,
                instanceId,
                projectShortNames: input.options.projects ?? [],
                reason: "cli-map-set",
              }));
            } catch (cause) {
              rethrowCliError(cause, {
                notFoundCode: "instance_not_found",
                notFoundHint: "Run `bb youtrack instances` to list configured instances.",
                invalidCode: "invalid_project_code",
              });
            }

            if (input.options.json) return jsonResult({ mapping });
            const codes = mapping?.projectShortNames ?? [];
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
            const { existed } = workspace.setProjectMapping({
              bbProjectId: input.positionals.bbProjectId,
              instanceId: null,
              projectShortNames: [],
              reason: "cli-map-remove",
            });
            if (input.options.json) {
              return jsonResult({ bbProjectId: input.positionals.bbProjectId, removed: existed });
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
            let result;
            try {
              result = await workspace.bulkAssignProjectMappings({
                instanceId,
                onlyUnmapped: !input.options.all,
                excludeProjectIds: input.options.exclude ?? [],
              });
            } catch (cause) {
              rethrowCliError(cause, {
                notFoundCode: "instance_not_found",
                notFoundHint: "Run `bb youtrack instances` to list configured instances.",
                invalidCode: "invalid_value",
              });
            }

            if (input.options.json) return jsonResult(result);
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
            const threadId = requireThreadId(input.options.thread, ctx.threadId);

            if (input.options.clear) {
              await workspace.setThreadBinding({
                threadId,
                instanceId: null,
                projectShortNames: [],
                projectId: ctx.projectId,
                reason: "cli-bind-clear",
              });
              if (input.options.json) return jsonResult({ threadId, binding: null });
              return { exitCode: 0, stdout: `Cleared YouTrack binding for ${threadId}.` };
            }

            const instanceId = input.options.instance;
            if (!instanceId) {
              throw new PluginCliError("Missing required option --instance.", {
                code: "missing_instance",
                hint: "Run `bb youtrack instances` to list configured instance IDs, or pass `--clear`.",
              });
            }

            let binding;
            let scope;
            try {
              ({ binding, scope } = await workspace.setThreadBinding({
                threadId,
                instanceId,
                projectShortNames: input.options.projects ?? [],
                projectId: ctx.projectId,
                reason: "cli-bind",
              }));
            } catch (cause) {
              rethrowCliError(cause, {
                notFoundCode: "instance_not_found",
                notFoundHint: "Run `bb youtrack instances` to list configured instances.",
                invalidCode: "invalid_project_code",
              });
            }

            if (input.options.json) return jsonResult({ threadId, binding, scope });
            const codes = binding?.projectShortNames ?? [];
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
            const threadId = requireThreadId(input.options.thread, ctx.threadId);
            let created;
            let link;
            try {
              ({ created, link } = await workspace.attachIssue({
                threadId,
                instanceId: input.options.instance,
                issueRef: input.positionals.issue,
                makePrimary: Boolean(input.options.primary),
                source: "cli",
                projectId: ctx.projectId,
                reason: "cli-attach",
              }));
            } catch (cause) {
              rethrowCliError(cause, {
                invalidCode: "unresolved_issue",
                invalidHint:
                  "Pass `--instance <id>`, bind the thread with `bb youtrack bind`, or pass the full issue URL.",
              });
            }

            if (input.options.json) return jsonResult({ created, link });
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
            const threadId = requireThreadId(input.options.thread, ctx.threadId);
            let result;
            try {
              result = workspace.detachIssueByRef({
                threadId,
                issueRef: input.positionals.issue,
                explicitInstanceId: input.options.instance,
                reason: "cli-detach",
              });
            } catch (cause) {
              rethrowCliError(cause, { invalidCode: "invalid_issue" });
            }

            if (!result.instanceId) {
              if (input.options.json) {
                return jsonResult({ threadId, issueId: result.issueId, removed: false });
              }
              return { exitCode: 0, stdout: `${result.issueId} is not attached to ${threadId}.` };
            }

            if (input.options.json) {
              return jsonResult({
                threadId,
                instanceId: result.instanceId,
                issueId: result.issueId,
                removed: result.removed,
              });
            }
            return {
              exitCode: 0,
              stdout: result.removed
                ? `Detached ${result.issueId} (${result.instanceId}) from ${threadId}.`
                : `${result.issueId} was not attached to ${threadId}.`,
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
            let resolved;
            try {
              resolved = await workspace.resolveIssueReference({
                issueRef: input.positionals.issue,
                explicitInstanceId: input.options.instance,
                threadId: ctx.threadId ?? null,
                projectId: ctx.projectId,
              });
            } catch (cause) {
              rethrowCliError(cause, {
                invalidCode: "unresolved_issue",
                invalidHint: "Pass `--instance <id>` or the full YouTrack issue URL.",
              });
            }

            const threads = await workspace.listLinkedThreadsForIssue(
              resolved.instanceId,
              resolved.issueId,
            );
            if (input.options.json) {
              return jsonResult({
                instanceId: resolved.instanceId,
                issueId: resolved.issueId,
                threads,
              });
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
            let resolved;
            try {
              resolved = await workspace.resolveIssueReference({
                issueRef: input.positionals.issue,
                explicitInstanceId: input.options.instance,
                threadId: ctx.threadId ?? null,
                projectId: ctx.projectId,
              });
            } catch (cause) {
              rethrowCliError(cause, {
                invalidCode: "unresolved_issue",
                invalidHint: "Pass `--instance <id>` or the full YouTrack issue URL.",
              });
            }

            const { issue: detail, linkedThreads, error } = await workspace.getIssue(
              {
                instanceId: resolved.instanceId,
                issueId: resolved.issueId,
                refresh: Boolean(input.options.refresh),
              },
              ctx.signal,
            );

            if (!detail) {
              throw new PluginCliError(
                `Issue ${resolved.issueId} not found on instance ${resolved.instanceId}${
                  error ? ` (${error})` : ""
                }.`,
                { code: "issue_not_found" },
              );
            }

            if (input.options.json) return jsonResult({ issue: detail, linkedThreads });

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
            reasoning: { type: "string", description: "Reasoning level (default: low)" },
            prompt: { type: "string", description: "Custom summary prompt instructions" },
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

            const hasMutation =
              input.options.enable !== undefined ||
              input.options.disable !== undefined ||
              input.options.provider !== undefined ||
              input.options.model !== undefined ||
              input.options.reasoning !== undefined ||
              input.options.prompt !== undefined ||
              input.options["reset-prompt"] === true;

            const settings = hasMutation
              ? workspace.updateSummarySettings({
                  ...(input.options.enable ? { enabled: true } : {}),
                  ...(input.options.disable ? { enabled: false } : {}),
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
                  autoEnableIfConfigured: true,
                  reason: "cli-summary-config",
                })
              : workspace.getSummarySettings();

            if (input.options.json) return jsonResult({ settings });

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

        "start-template": cliCommand({
          summary: "Inspect or configure the Start Thread prompt template",
          options: {
            template: {
              type: "string",
              description: "Custom prompt template with YouTrack placeholders (e.g. {{url}})",
            },
            reset: {
              type: "boolean",
              description: "Reset prompt template back to the built-in default ({{url}})",
            },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input) {
            if (input.options.template !== undefined && input.options.reset) {
              throw new PluginCliError("Cannot pass both --template and --reset.", {
                code: "conflicting_options",
              });
            }

            const settings = input.options.reset
              ? workspace.updateStartThreadSettings(null, "cli-start-template")
              : input.options.template !== undefined
                ? workspace.updateStartThreadSettings(
                    input.options.template,
                    "cli-start-template",
                  )
                : workspace.getStartThreadSettings();

            if (input.options.json) return jsonResult({ settings });

            const effective = settings.promptTemplate ?? settings.defaultPromptTemplate;
            const lines = [
              `Template: ${settings.promptTemplate ? "custom" : "built-in default"}`,
              effective,
            ];
            return { exitCode: 0, stdout: lines.join("\n") };
          },
        }),
      },
    }),
  );
}

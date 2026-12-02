import {
  createFakePluginHost,
  makeMessageDispatchHookContext,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import { AttachmentTargetError } from "../lib/resolver";
import type { YouTrackGateway } from "../lib/gateway";
import type { YouTrackIssueDetail, YouTrackIssueSummary } from "../lib/types";
import { createYouTrackPlugin } from "../server";

function makeMockGateway(): {
  gateway: YouTrackGateway;
  seenTokens: string[];
} {
  const seenTokens: string[] = [];

  const issues: Record<string, YouTrackIssueDetail> = {
    "work::DEV-123": {
      instanceId: "work",
      instanceName: "Work YouTrack",
      id: "DEV-123",
      summary: "Integrate YouTrack into BB",
      projectShortName: "DEV",
      state: "In Progress",
      type: "Feature",
      priority: "Normal",
      assignee: "Alice",
      resolved: false,
      updatedAt: 2000,
      createdAt: 1000,
      url: "https://youtrack.example.com/issue/DEV-123",
      description: "See ![img](/api/files/1-2)",
      renderedDescription:
        "See ![img](/api/v1/plugins/youtrack/http/attachment?instanceId=work&path=%2Fapi%2Ffiles%2F1-2)",
      reporter: "Lead",
      tags: ["bb"],
      customFields: [
        { name: "State", value: "In Progress", color: null },
        { name: "Assignee", value: "Alice", color: null },
      ],
      links: [],
      comments: [],
      attachments: [
        {
          id: "att-1",
          name: "screen.png",
          mimeType: "image/png",
          size: 123,
          url: "/api/files/1-2",
          proxyUrl:
            "/api/v1/plugins/youtrack/http/attachment?instanceId=work&path=%2Fapi%2Ffiles%2F1-2",
        },
      ],
    },
    "personal::HOME-7": {
      instanceId: "personal",
      instanceName: "Personal YouTrack",
      id: "HOME-7",
      summary: "Upgrade homelab router",
      projectShortName: "HOME",
      state: "Open",
      type: "Task",
      priority: "Minor",
      assignee: "Alice",
      resolved: false,
      updatedAt: 1500,
      createdAt: 1200,
      url: "https://personal.youtrack.example.com/issue/HOME-7",
      description: "Router firmware",
      renderedDescription: "Router firmware",
      reporter: "Alice",
      tags: [],
      customFields: [],
      links: [],
      comments: [],
      attachments: [],
    },
  };

  const gateway: YouTrackGateway = {
    async me(config) {
      seenTokens.push(config.token);
      return {
        id: "u1",
        login: "alice",
        name: "Alice",
        email: "alice@example.com",
      };
    },
    async listProjects(config) {
      seenTokens.push(config.token);
      if (config.instanceId === "work") {
        return [
          { id: "p-dev", shortName: "DEV", name: "Development", archived: false },
          { id: "p-ops", shortName: "OPS", name: "Operations", archived: false },
        ];
      }
      return [{ id: "p-home", shortName: "HOME", name: "Home", archived: false }];
    },
    async searchIssues(config, options) {
      seenTokens.push(config.token);
      const q = options.query.toLowerCase();
      return Object.values(issues)
        .filter((item) => item.instanceId === config.instanceId)
        .filter(
          (item) =>
            !q ||
            q.includes("#unresolved") ||
            item.id.toLowerCase().includes(q) ||
            item.summary.toLowerCase().includes(q) ||
            q.includes(item.id.toLowerCase()),
        )
        .map(
          (detail): YouTrackIssueSummary => ({
            instanceId: detail.instanceId,
            instanceName: detail.instanceName,
            id: detail.id,
            summary: detail.summary,
            projectShortName: detail.projectShortName,
            state: detail.state,
            type: detail.type,
            priority: detail.priority,
            assignee: detail.assignee,
            resolved: detail.resolved,
            updatedAt: detail.updatedAt,
            createdAt: detail.createdAt,
            url: detail.url,
          }),
        );
    },
    async getIssue(config, issueId) {
      seenTokens.push(config.token);
      return issues[`${config.instanceId}::${issueId}`] ?? null;
    },
    async fetchAttachment(config, rawPath) {
      seenTokens.push(config.token);
      if (rawPath.includes("evil.com")) {
        throw new AttachmentTargetError("Attachment URL origin does not match");
      }
      if (rawPath.includes("payload.html")) {
        return {
          body: new TextEncoder().encode("<script>alert(1)</script>"),
          contentType: "text/html",
          filename: "payload.html",
        };
      }
      return {
        body: new Uint8Array([137, 80, 78, 71]),
        contentType: "image/png",
        filename: "screen.png",
      };
    },
  };

  return { gateway, seenTokens };
}

describe("bb-plugin-youtrack server", () => {
  it("stores tokens only in secret settings, never leaks them via RPC, and caches projects", async () => {
    const { gateway, seenTokens } = makeMockGateway();
    const { bb, harness } = createFakePluginHost({
      pluginId: "youtrack",
      sdk: {
        projects: {
          list: async () => [
            { id: "proj_bb", name: "BB Work", path: "/work/bb" } as never,
          ],
        },
        threads: {
          get: async ({ threadId }) =>
            makeThreadResponse({ id: threadId, projectId: "proj_bb" }),
          list: async (args) =>
            (args?.threadIds ?? []).map((id: string) =>
              makeThreadResponse({ id, title: `Thread ${id}`, projectId: "proj_bb" }),
            ),
        },
      },
    });

    await createYouTrackPlugin({ gateway })(bb);

    const saved = (await harness.behavior.callRpc("instance_save", {
      name: "Work YouTrack",
      id: "work",
      baseUrl: "https://youtrack.example.com/",
      token: "perm:super-secret-token",
      isDefault: true,
      testConnection: true,
    })) as {
      instance: { id: string; hasToken: boolean; projects: Array<{ shortName: string }> };
      tested: boolean;
      error: string | null;
    };

    expect(saved.tested).toBe(true);
    expect(saved.error).toBeNull();
    expect(saved.instance.hasToken).toBe(true);
    expect(saved.instance.projects.map((p) => p.shortName)).toEqual(["DEV", "OPS"]);
    expect(seenTokens).toContain("perm:super-secret-token");

    // Verify token NEVER appears in RPC state output
    const stateRes = await harness.behavior.callRpc("state_get", null);
    expect(JSON.stringify(stateRes)).not.toContain("perm:super-secret-token");

    await harness.lifecycle.dispose();
  });

  it("enforces no-guessing scope, auto-attaches from mention/URL/branch, and serves @-mentions", async () => {
    const { gateway } = makeMockGateway();
    const { bb, harness } = createFakePluginHost({
      pluginId: "youtrack",
      sdk: {
        projects: {
          list: async () => [{ id: "proj_work", name: "Work", path: "/work" } as never],
        },
        threads: {
          get: async ({ threadId }) =>
            makeThreadResponse({
              id: threadId,
              projectId: threadId === "thr_mapped" ? "proj_work" : "proj_personal",
            }),
          list: async () => [],
        },
      },
    });

    await createYouTrackPlugin({ gateway })(bb);

    await harness.behavior.callRpc("instance_save", {
      id: "work",
      name: "Work YouTrack",
      baseUrl: "https://youtrack.example.com",
      token: "perm:work",
      testConnection: true,
    });
    await harness.behavior.callRpc("instance_save", {
      id: "personal",
      name: "Personal YouTrack",
      baseUrl: "https://personal.youtrack.example.com",
      token: "perm:personal",
      testConnection: true,
    });
    await harness.behavior.callRpc("project_mapping_set", {
      bbProjectId: "proj_work",
      instanceId: "work",
      projectShortNames: ["DEV"],
    });

    // Unmapped projectless thread has null scope (no guessing!)
    const unboundScope = (await harness.behavior.callRpc("thread_scope_get", {
      threadId: "thr_free",
      projectId: null,
    })) as { scope: unknown };
    expect(unboundScope.scope).toBeNull();

    // Mapped project thread gets work/DEV scope
    const mappedScope = (await harness.behavior.callRpc("thread_scope_get", {
      threadId: "thr_mapped",
      projectId: "proj_work",
    })) as { scope: { instanceId: string; projectShortNames: string[] } };
    expect(mappedScope.scope.instanceId).toBe("work");
    expect(mappedScope.scope.projectShortNames).toEqual(["DEV"]);

    // @-mention search in projectless thread includes instance badge; mapped thread filters to work
    const mentionProvider = harness.inspection.registrations.mentionProviders[0]!;
    const freeResults = await mentionProvider.search({
      trigger: "@",
      query: "",
      projectId: null,
      threadId: "thr_free",
    });
    expect(freeResults.some((r) => r.subtitle?.includes("[Work YouTrack]"))).toBe(true);
    expect(freeResults.some((r) => r.subtitle?.includes("[Personal YouTrack]"))).toBe(true);

    const mappedResults = await mentionProvider.search({
      trigger: "@",
      query: "DEV-123",
      projectId: "proj_work",
      threadId: "thr_mapped",
    });
    expect(mappedResults.map((r) => r.id)).toEqual(["work::DEV-123"]);

    const resolvedMention = await mentionProvider.resolve("work::DEV-123");
    expect(resolvedMention.context).toContain("YouTrack issue DEV-123: Integrate YouTrack into BB");
    expect(resolvedMention.context).toContain("https://youtrack.example.com/issue/DEV-123");

    // message.dispatch hook auto-attaches full URL on a projectless thread
    const dispatchHook = harness.inspection.registrations.hooks["message.dispatch"];
    expect(dispatchHook).toBeDefined();
    const urlCtx = makeMessageDispatchHookContext({
      thread: makeThreadResponse({ id: "thr_free", projectId: "proj_personal" }),
      input: {
        blocks: [{ type: "text", text: "Check https://personal.youtrack.example.com/issue/HOME-7 please" } as never],
        text: "Check https://personal.youtrack.example.com/issue/HOME-7 please",
      },
    });
    const decision = await dispatchHook!(urlCtx);
    expect(decision).toEqual({ action: "proceed" });

    const freeAfterUrl = (await harness.behavior.callRpc("thread_scope_get", {
      threadId: "thr_free",
      projectId: null,
    })) as { issues: Array<{ instanceId: string; issueId: string }> };
    expect(freeAfterUrl.issues).toMatchObject([
      { instanceId: "personal", issueId: "HOME-7" },
    ]);

    // message.dispatch auto-attaches from git branch ONLY when project is mapped
    const branchCtx = makeMessageDispatchHookContext({
      thread: makeThreadResponse({ id: "thr_mapped", projectId: "proj_work" }),
      project: { id: "proj_work", name: "Work" } as never,
      environment: { id: "env_1", branchName: "feature/DEV-123-plugin" } as never,
      input: { blocks: [], text: "Start working" },
    });
    await dispatchHook!(branchCtx);

    const mappedAfterBranch = (await harness.behavior.callRpc("thread_scope_get", {
      threadId: "thr_mapped",
      projectId: "proj_work",
    })) as { issues: Array<{ instanceId: string; issueId: string }> };
    expect(mappedAfterBranch.issues).toMatchObject([
      { instanceId: "work", issueId: "DEV-123" },
    ]);

    await harness.lifecycle.dispose();
  });

  it("proxies attachments server-side with safe headers and blocks SSRF", async () => {
    const { gateway } = makeMockGateway();
    const { bb, harness } = createFakePluginHost({
      pluginId: "youtrack",
      sdk: { projects: { list: async () => [] } },
    });
    await createYouTrackPlugin({ gateway })(bb);

    await harness.behavior.callRpc("instance_save", {
      id: "work",
      name: "Work",
      baseUrl: "https://youtrack.example.com",
      token: "perm:secret",
    });

    const imgRes = await harness.behavior.fetchHttp(
      "GET",
      "/attachment?instanceId=work&path=%2Fapi%2Ffiles%2F1-2",
    );
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get("content-type")).toBe("image/png");
    expect(imgRes.headers.get("content-disposition")).toContain("inline");

    // HTML attachments must never render inline
    const htmlRes = await harness.behavior.fetchHttp(
      "GET",
      "/attachment?instanceId=work&path=%2Fapi%2Ffiles%2Fpayload.html",
    );
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("content-type")).toBe("application/octet-stream");
    expect(htmlRes.headers.get("content-disposition")).toContain("attachment");

    // Foreign host SSRF is rejected
    const badRes = await harness.behavior.fetchHttp(
      "GET",
      "/attachment?instanceId=work&path=https%3A%2F%2Fevil.com%2Fsecret",
    );
    expect(badRes.status).toBe(400);

    await harness.lifecycle.dispose();
  });

  it("supports bb youtrack CLI commands (status, instances, bind, attach, detach, threads, show)", async () => {
    const { gateway } = makeMockGateway();
    const { bb, harness } = createFakePluginHost({
      pluginId: "youtrack",
      sdk: {
        projects: { list: async () => [] },
        threads: {
          get: async ({ threadId }) =>
            makeThreadResponse({ id: threadId, projectId: "proj_personal" }),
          list: async (args) =>
            (args?.threadIds ?? []).map((id: string) =>
              makeThreadResponse({
                id,
                title: "CLI Test Thread",
                projectId: "proj_personal",
              }),
            ),
        },
      },
    });
    await createYouTrackPlugin({ gateway })(bb);

    await harness.behavior.callRpc("instance_save", {
      id: "work",
      name: "Work YouTrack",
      baseUrl: "https://youtrack.example.com",
      token: "perm:cli",
      testConnection: true,
    });

    // Unbound thread cannot attach bare DEV-123 without --instance or URL (no guessing)
    const refused = await harness.behavior.runCli(["attach", "DEV-123", "--json"], {
      threadId: "thr_cli",
    });
    expect(refused.exitCode).not.toBe(0);
    expect(JSON.parse(refused.stdout).ok).toBe(false);

    // Bind thread explicitly, then attach bare DEV-123
    const bindRes = await harness.behavior.runCli(
      ["bind", "--instance", "work", "--projects", "DEV,OPS", "--json"],
      { threadId: "thr_cli" },
    );
    expect(bindRes.exitCode).toBe(0);
    expect(JSON.parse(bindRes.stdout).binding.projectShortNames).toEqual(["DEV", "OPS"]);

    const attachRes = await harness.behavior.runCli(["attach", "DEV-123", "--json"], {
      threadId: "thr_cli",
    });
    expect(attachRes.exitCode).toBe(0);
    expect(JSON.parse(attachRes.stdout).link.issueId).toBe("DEV-123");

    const threadsRes = await harness.behavior.runCli(["threads", "DEV-123", "--json"], {
      threadId: "thr_cli",
    });
    expect(threadsRes.exitCode).toBe(0);
    expect(JSON.parse(threadsRes.stdout).threads).toMatchObject([
      { threadId: "thr_cli", title: "CLI Test Thread" },
    ]);

    const showRes = await harness.behavior.runCli(["show", "DEV-123", "--json"], {
      threadId: "thr_cli",
    });
    expect(showRes.exitCode).toBe(0);
    expect(JSON.parse(showRes.stdout).issue.summary).toBe("Integrate YouTrack into BB");

    const statusRes = await harness.behavior.runCli(["status", "--json"], {
      threadId: "thr_cli",
    });
    expect(statusRes.exitCode).toBe(0);
    expect(JSON.parse(statusRes.stdout).linkCount).toBe(1);

    const instancesRes = await harness.behavior.runCli(["instances", "--json"]);
    expect(instancesRes.exitCode).toBe(0);
    expect(JSON.parse(instancesRes.stdout).instances).toHaveLength(1);

    const detachRes = await harness.behavior.runCli(["detach", "DEV-123", "--json"], {
      threadId: "thr_cli",
    });
    expect(detachRes.exitCode).toBe(0);
    expect(JSON.parse(detachRes.stdout).removed).toBe(true);

    await harness.lifecycle.dispose();
  });

  it("supports saved filters RPC and bulk project mapping via RPC, instance_save, and CLI", async () => {
    const { gateway } = makeMockGateway();
    const { bb, harness } = createFakePluginHost({
      pluginId: "youtrack",
      sdk: {
        projects: {
          list: async () => [
            { id: "proj_a", name: "Alpha", path: "/work/alpha" } as never,
            { id: "proj_b", name: "Beta", path: "/work/beta" } as never,
            { id: "proj_c", name: "Gamma", path: "/work/gamma" } as never,
          ],
        },
      },
    });
    await createYouTrackPlugin({ gateway })(bb);

    // Save first instance without bulk mapping
    await harness.behavior.callRpc("instance_save", {
      id: "work",
      name: "Work",
      baseUrl: "https://youtrack.example.com",
      token: "perm:work",
    });
    await harness.behavior.callRpc("instance_save", {
      id: "personal",
      name: "Personal",
      baseUrl: "https://personal.youtrack.example.com",
      token: "perm:personal",
    });

    // Map proj_a explicitly to personal first
    await harness.behavior.callRpc("project_mapping_set", {
      bbProjectId: "proj_a",
      instanceId: "personal",
      projectShortNames: ["HOME"],
    });

    // Bulk assign onlyUnmapped with excludeProjectIds: ["proj_c"] -> maps only proj_b
    const bulk1 = (await harness.behavior.callRpc("project_mapping_bulk_assign", {
      instanceId: "work",
      onlyUnmapped: true,
      excludeProjectIds: ["proj_c"],
    })) as { instanceId: string; assigned: string[]; skipped: string[] };
    expect(bulk1.assigned).toEqual(["proj_b"]);
    expect(bulk1.skipped.sort()).toEqual(["proj_a", "proj_c"]);

    // instance_save with mapUnmappedProjects: true maps remaining unmapped proj_c
    const savedWithBulk = (await harness.behavior.callRpc("instance_save", {
      id: "work",
      name: "Work",
      baseUrl: "https://youtrack.example.com",
      mapUnmappedProjects: true,
    })) as { mappedProjectsCount: number };
    expect(savedWithBulk.mappedProjectsCount).toBe(1);

    // CLI map list / set / remove / bulk
    const mapList = await harness.behavior.runCli(["map", "list", "--json"]);
    expect(mapList.exitCode).toBe(0);
    const listParsed = JSON.parse(mapList.stdout) as {
      mappings: Array<{ bbProjectId: string; instanceId: string | null }>;
    };
    expect(listParsed.mappings.find((m) => m.bbProjectId === "proj_a")?.instanceId).toBe("personal");
    expect(listParsed.mappings.find((m) => m.bbProjectId === "proj_b")?.instanceId).toBe("work");
    expect(listParsed.mappings.find((m) => m.bbProjectId === "proj_c")?.instanceId).toBe("work");

    const mapSet = await harness.behavior.runCli([
      "map",
      "set",
      "proj_b",
      "--instance",
      "work",
      "--projects",
      "DEV,OPS",
      "--json",
    ]);
    expect(mapSet.exitCode).toBe(0);
    expect(JSON.parse(mapSet.stdout).mapping.projectShortNames).toEqual(["DEV", "OPS"]);

    const mapRemove = await harness.behavior.runCli(["map", "remove", "proj_c", "--json"]);
    expect(mapRemove.exitCode).toBe(0);
    expect(JSON.parse(mapRemove.stdout).removed).toBe(true);

    const mapBulkCli = await harness.behavior.runCli([
      "map",
      "bulk",
      "--instance",
      "personal",
      "--exclude",
      "proj_a",
      "--all",
      "--json",
    ]);
    expect(mapBulkCli.exitCode).toBe(0);
    expect(JSON.parse(mapBulkCli.stdout).assigned.sort()).toEqual(["proj_b", "proj_c"]);

    // Saved filters RPC: save, appears in state_get, delete
    const savedFilter = (await harness.behavior.callRpc("filter_save", {
      name: "My Work",
      query: "Assignee: me #Unresolved",
      instanceId: "work",
    })) as { filter: { id: string; name: string; query: string; instanceId: string | null } };
    expect(savedFilter.filter).toMatchObject({
      name: "My Work",
      query: "Assignee: me #Unresolved",
      instanceId: "work",
    });

    const stateAfter = (await harness.behavior.callRpc("state_get", null)) as {
      savedFilters: Array<{ id: string; name: string }>;
    };
    expect(stateAfter.savedFilters).toHaveLength(1);
    expect(stateAfter.savedFilters[0]?.name).toBe("My Work");

    const delFilter = (await harness.behavior.callRpc("filter_delete", {
      id: savedFilter.filter.id,
    })) as { deleted: boolean };
    expect(delFilter.deleted).toBe(true);

    const stateFinal = (await harness.behavior.callRpc("state_get", null)) as {
      savedFilters: Array<unknown>;
    };
    expect(stateFinal.savedFilters).toHaveLength(0);

    await harness.lifecycle.dispose();
  });

  it("generates AI summaries via hidden threads with deduplication, caching, invalidation, cleanup, and CLI config", async () => {
    let issueUpdatedAt = 2000;
    const longDescription =
      "Detailed description of a long issue used to verify AI summary generation. ".repeat(20);
    const { gateway: baseGateway } = makeMockGateway();
    const gateway: YouTrackGateway = {
      ...baseGateway,
      async getIssue(config, issueId, signal) {
        const lookupId = issueId === "OPS-1" ? "DEV-123" : issueId;
        const detail = await baseGateway.getIssue(config, lookupId, signal);
        if (!detail) return null;
        if (issueId === "DEV-123") {
          return { ...detail, description: longDescription, updatedAt: issueUpdatedAt };
        }
        return {
          ...detail,
          id: issueId,
          description: "Short issue text.",
          comments: [],
          updatedAt: issueUpdatedAt,
        };
      },
      async searchIssues(config, options) {
        const list = await baseGateway.searchIssues(config, options);
        return list.map((item) => ({ ...item, updatedAt: issueUpdatedAt }));
      },
    };

    let spawnCount = 0;
    const spawnedArgs: Array<Record<string, unknown>> = [];
    const stoppedIds: string[] = [];
    const deletedArgs: Array<{ threadId: string; childThreadsConfirmed: boolean }> = [];
    let releaseWait: (() => void) | null = null;
    let nextOutput = "Short two-sentence summary for DEV-123.";

    const { bb, harness } = createFakePluginHost({
      pluginId: "youtrack",
      sdk: {
        projects: { list: async () => [] },
        threads: {
          spawn: async (args) => {
            spawnCount += 1;
            spawnedArgs.push(args as unknown as Record<string, unknown>);
            return makeThreadResponse({
              id: `thr_hidden_${spawnCount}`,
              projectId: "proj_personal",
              visibility: "hidden",
            });
          },
          wait: async ({ threadId }) => {
            if (releaseWait === null && spawnCount === 1) {
              await new Promise<void>((resolve) => {
                releaseWait = resolve;
              });
            }
            return {
              matched: true,
              target: { kind: "status", status: "idle" },
              thread: makeThreadResponse({ id: threadId, status: "idle" }),
              threadId,
            } as never;
          },
          output: async () => ({ output: nextOutput }),
          stop: async ({ threadId }) => {
            stoppedIds.push(threadId);
            return { ok: true };
          },
          delete: async (args) => {
            deletedArgs.push(args);
            return { ok: true };
          },
        },
      },
    });

    await createYouTrackPlugin({ gateway })(bb);
    await harness.behavior.callRpc("instance_save", {
      id: "work",
      name: "Work",
      baseUrl: "https://youtrack.example.com",
      token: "perm:secret",
    });

    // Configure via CLI `bb youtrack summary-config`
    const cfgRes = await harness.behavior.runCli([
      "summary-config",
      "--provider",
      "codex",
      "--model",
      "gpt-6.2-sol",
      "--json",
    ]);
    expect(cfgRes.exitCode).toBe(0);
    const parsedCfg = JSON.parse(cfgRes.stdout) as {
      settings: { enabled: boolean; providerId: string; model: string; reasoningLevel: string };
    };
    expect(parsedCfg.settings).toMatchObject({
      enabled: true,
      providerId: "codex",
      model: "gpt-6.2-sol",
      reasoningLevel: "low",
    });

    // Two concurrent requests for the same issue must deduplicate into a SINGLE hidden thread spawn
    const p1 = harness.behavior.callRpc("issue_summary_get", {
      instanceId: "work",
      issueId: "DEV-123",
    }) as Promise<{ summary: string | null; cached: boolean; error: string | null }>;
    const p2 = harness.behavior.callRpc("issue_summary_get", {
      instanceId: "work",
      issueId: "DEV-123",
    }) as Promise<{ summary: string | null; cached: boolean; error: string | null }>;

    // Allow microtasks to reach threads.wait
    await new Promise((r) => setTimeout(r, 15));
    expect(spawnCount).toBe(1);
    expect(spawnedArgs[0]).toMatchObject({
      visibility: "hidden",
      projectId: "proj_personal",
      providerId: "codex",
      model: "gpt-6.2-sol",
      reasoningLevel: "low",
    });

    releaseWait!();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.summary).toBe("Short two-sentence summary for DEV-123.");
    expect(r2.summary).toBe("Short two-sentence summary for DEV-123.");
    expect(spawnCount).toBe(1);
    expect(stoppedIds).toEqual(["thr_hidden_1"]);
    expect(deletedArgs).toEqual([{ threadId: "thr_hidden_1", childThreadsConfirmed: true }]);

    // Subsequent call hits SQLite cache without spawning a new thread
    const r3 = (await harness.behavior.callRpc("issue_summary_get", {
      instanceId: "work",
      issueId: "DEV-123",
    })) as { summary: string | null; cached: boolean };
    expect(r3.cached).toBe(true);
    expect(r3.summary).toBe("Short two-sentence summary for DEV-123.");
    expect(spawnCount).toBe(1);

    // issue_preview and issues_search return cached aiSummary
    const preview = (await harness.behavior.callRpc("issue_preview", {
      instanceId: "work",
      issueId: "DEV-123",
    })) as { aiSummary?: string | null; summaryEnabled?: boolean };
    expect(preview.aiSummary).toBe("Short two-sentence summary for DEV-123.");
    expect(preview.summaryEnabled).toBe(true);

    const search = (await harness.behavior.callRpc("issues_search", {
      instanceId: "work",
      query: "DEV-123",
    })) as { issues: Array<{ id: string; aiSummary?: string | null }> };
    expect(search.issues[0]?.aiSummary).toBe("Short two-sentence summary for DEV-123.");

    // Changing custom prompt invalidates cache and regenerates
    nextOutput = "New summary generated with custom prompt.";
    await harness.behavior.callRpc("summary_settings_set", {
      prompt: "Reply in 1 sentence.",
    });
    const r4 = (await harness.behavior.callRpc("issue_summary_get", {
      instanceId: "work",
      issueId: "DEV-123",
    })) as { summary: string | null; cached: boolean };
    expect(r4.cached).toBe(false);
    expect(r4.summary).toBe("New summary generated with custom prompt.");
    expect(spawnCount).toBe(2);
    expect(deletedArgs).toHaveLength(2);

    // Updating issue updatedAt + refresh regenerates again
    issueUpdatedAt = 9999;
    nextOutput = "Updated summary after issue edit.";
    const r5 = (await harness.behavior.callRpc("issue_summary_get", {
      instanceId: "work",
      issueId: "DEV-123",
      refresh: true,
    })) as { summary: string | null; cached: boolean };
    expect(r5.summary).toBe("Updated summary after issue edit.");

    // Short issue skips LLM thread spawn and returns its concise text directly
    const spawnsBeforeShort = spawnCount;
    const shortRes = (await harness.behavior.callRpc("issue_summary_get", {
      instanceId: "work",
      issueId: "OPS-1",
    })) as { summary: string | null; cached: boolean; providerId: string | null };
    expect(shortRes.summary).toBe("Short issue text.");
    expect(shortRes.providerId).toBeNull();
    expect(spawnCount).toBe(spawnsBeforeShort);
    expect(spawnCount).toBe(3);

    // CLI reset-prompt + disable
    const resetRes = await harness.behavior.runCli([
      "summary-config",
      "--reset-prompt",
      "--disable",
      "--json",
    ]);
    expect(resetRes.exitCode).toBe(0);
    const resetParsed = JSON.parse(resetRes.stdout) as {
      settings: { enabled: boolean; prompt: string | null };
    };
    expect(resetParsed.settings.enabled).toBe(false);
    expect(resetParsed.settings.prompt).toBeNull();

    // Start-thread prompt template via RPC and CLI
    const tplSetRpc = (await harness.behavior.callRpc("start_thread_settings_set", {
      promptTemplate: "{{url}}\n{{id}}: {{summary}}",
    })) as { settings: { promptTemplate: string | null; defaultPromptTemplate: string } };
    expect(tplSetRpc.settings).toEqual({
      promptTemplate: "{{url}}\n{{id}}: {{summary}}",
      defaultPromptTemplate: "Implement {{mention}}",
    });

    const tplCliGet = await harness.behavior.runCli(["start-template", "--json"]);
    expect(tplCliGet.exitCode).toBe(0);
    expect(JSON.parse(tplCliGet.stdout).settings.promptTemplate).toBe(
      "{{url}}\n{{id}}: {{summary}}",
    );

    const tplCliReset = await harness.behavior.runCli(["start-template", "--reset", "--json"]);
    expect(tplCliReset.exitCode).toBe(0);
    expect(JSON.parse(tplCliReset.stdout).settings.promptTemplate).toBeNull();

    // issues_prefetch warms issue cache and queues background summary generation ahead of hover
    const prefetchRes = (await harness.behavior.callRpc("issues_prefetch", {
      instanceId: "work",
      issueIds: ["DEV-123", "DEV-123", "OPS-1"],
    })) as { queued: number };
    expect(prefetchRes.queued).toBe(2);

    const previewWithExcerpt = (await harness.behavior.callRpc("issue_preview", {
      instanceId: "work",
      issueId: "DEV-123",
    })) as { descriptionExcerpt?: string | null; summaryPending?: boolean };
    expect(previewWithExcerpt.descriptionExcerpt).toContain("Detailed description");
    expect(previewWithExcerpt.summaryPending).toBe(false);

    await harness.lifecycle.dispose();
  });
});

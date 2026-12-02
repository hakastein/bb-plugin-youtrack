import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import type { YouTrackConnectionConfig, YouTrackGateway } from "../lib/gateway";
import { MIGRATIONS, YouTrackStore } from "../lib/store";
import type { SummaryRunner } from "../lib/summary";
import { createMemoryTokenStore } from "../lib/token-store";
import type { YouTrackIssueDetail } from "../lib/types";
import {
  WorkspaceError,
  YouTrackWorkspace,
  type YouTrackHost,
} from "../lib/workspace";

function createTestWorkspace(options?: {
  pluginId?: string;
  issues?: Record<string, YouTrackIssueDetail>;
  summaryOutput?: string;
}) {
  const db = new Database(":memory:");
  for (const sql of MIGRATIONS) {
    db.exec(sql);
  }
  const store = new YouTrackStore(db);
  const tokens = createMemoryTokenStore();
  const seenConfigs: YouTrackConnectionConfig[] = [];
  const notifications: Array<{ reason: string; tags: readonly string[] }> = [];
  let runnerCalls = 0;

  const issues: Record<string, YouTrackIssueDetail> = options?.issues ?? {
    "work::DEV-1": {
      instanceId: "work",
      instanceName: "Work",
      id: "DEV-1",
      summary: "Short issue",
      projectShortName: "DEV",
      state: "Open",
      type: "Task",
      priority: "Normal",
      assignee: "Alice",
      resolved: false,
      updatedAt: 1000,
      createdAt: 500,
      url: "https://work.yt.example/issue/DEV-1",
      description: "Concise issue body.",
      renderedDescription: "Concise issue body.",
      reporter: "Lead",
      tags: [],
      customFields: [],
      links: [],
      comments: [],
      attachments: [],
    },
    "work::DEV-2": {
      instanceId: "work",
      instanceName: "Work",
      id: "DEV-2",
      summary: "Long issue",
      projectShortName: "DEV",
      state: "Open",
      type: "Task",
      priority: "Normal",
      assignee: "Alice",
      resolved: false,
      updatedAt: 2000,
      createdAt: 500,
      url: "https://work.yt.example/issue/DEV-2",
      description: "Long description text for AI summary verification. ".repeat(30),
      renderedDescription: "Long description text for AI summary verification. ".repeat(30),
      reporter: "Lead",
      tags: [],
      customFields: [],
      links: [],
      comments: [],
      attachments: [],
    },
  };

  const gateway: YouTrackGateway = {
    async me(config) {
      seenConfigs.push(config);
      return { id: "u1", login: "alice", name: "Alice", email: "alice@example.com" };
    },
    async listProjects(config) {
      seenConfigs.push(config);
      return [
        { id: "p1", shortName: "DEV", name: "Development", archived: false },
        { id: "p2", shortName: "OPS", name: "Operations", archived: false },
        { id: "p3", shortName: "OLD", name: "Archived", archived: true },
      ];
    },
    async searchIssues(config) {
      seenConfigs.push(config);
      return [];
    },
    async getIssue(config, issueId) {
      seenConfigs.push(config);
      return issues[`${config.instanceId}::${issueId}`] ?? null;
    },
    async fetchAttachment(config) {
      seenConfigs.push(config);
      return {
        body: new Uint8Array([1, 2, 3]),
        contentType: "image/png",
        filename: "shot.png",
      };
    },
  };

  const summaryRunner: SummaryRunner = {
    async run() {
      runnerCalls += 1;
      return options?.summaryOutput ?? "Generated AI summary.";
    },
  };

  const host: YouTrackHost = {
    async listBbProjects() {
      return [
        { id: "proj_a", name: "Alpha", path: "/alpha" },
        { id: "proj_b", name: "Beta", path: "/beta" },
      ];
    },
    async getThreadProjectId() {
      return null;
    },
    async listThreadsByIds(threadIds) {
      return threadIds.map((id) => ({
        id,
        title: `Thread ${id}`,
        projectId: "proj_a",
        status: "idle",
      }));
    },
    notifyChange(reason, tags = ["state"]) {
      notifications.push({ reason, tags });
    },
    logWarn() {},
  };

  const workspace = new YouTrackWorkspace({
    pluginId: options?.pluginId ?? "youtrack",
    store,
    tokens,
    gateway,
    summaryRunner,
    host,
  });

  return {
    db,
    store,
    workspace,
    seenConfigs,
    notifications,
    getRunnerCalls: () => runnerCalls,
  };
}

describe("YouTrackWorkspace", () => {
  const openDbs: Database.Database[] = [];

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it("preserves existing isDefault flag on saveInstance updates when omitted", async () => {
    const ctx = createTestWorkspace();
    openDbs.push(ctx.db);

    const first = await ctx.workspace.saveInstance({
      id: "work",
      name: "Work",
      baseUrl: "https://work.yt.example",
      token: "perm:work",
      isDefault: true,
    });
    expect(first.instance.isDefault).toBe(true);

    await ctx.workspace.saveInstance({
      id: "personal",
      name: "Personal",
      baseUrl: "https://personal.yt.example",
      token: "perm:personal",
    });

    // Updating "work" without passing isDefault keeps it as default (RPC and CLI parity).
    const updated = await ctx.workspace.saveInstance({
      id: "work",
      name: "Work Renamed",
      baseUrl: "https://work.yt.example/",
    });
    expect(updated.instance.isDefault).toBe(true);
    expect(updated.instance.name).toBe("Work Renamed");
    expect(updated.instance.baseUrl).toBe("https://work.yt.example");
    expect(updated.instance.hasToken).toBe(true);
  });

  it("auto-attaches from branch using explicit mapped codes vs wildcard active projects", async () => {
    const ctx = createTestWorkspace();
    openDbs.push(ctx.db);

    await ctx.workspace.saveInstance({
      id: "work",
      name: "Work",
      baseUrl: "https://work.yt.example",
      token: "perm:work",
      testConnection: true,
    });

    // Explicit mapping restricts matching strictly to DEV (not OPS).
    ctx.workspace.setProjectMapping({
      bbProjectId: "proj_a",
      instanceId: "work",
      projectShortNames: ["DEV"],
    });
    expect(
      ctx.workspace.autoAttachFromBranch({
        threadId: "thr_1",
        projectId: "proj_a",
        branchName: "feature/OPS-42-skip",
      }),
    ).toBe(false);
    expect(
      ctx.workspace.autoAttachFromBranch({
        threadId: "thr_1",
        projectId: "proj_a",
        branchName: "feature/DEV-1-ok",
      }),
    ).toBe(true);

    // Wildcard mapping (empty projectShortNames) allows active cached projects (OPS) but not archived (OLD).
    ctx.workspace.setProjectMapping({
      bbProjectId: "proj_b",
      instanceId: "work",
      projectShortNames: [],
    });
    expect(
      ctx.workspace.autoAttachFromBranch({
        threadId: "thr_2",
        projectId: "proj_b",
        branchName: "fix/OLD-9-archived",
      }),
    ).toBe(false);
    expect(
      ctx.workspace.autoAttachFromBranch({
        threadId: "thr_2",
        projectId: "proj_b",
        branchName: "fix/OPS-77-active",
      }),
    ).toBe(true);

    // Unmapped project never guesses an instance.
    expect(
      ctx.workspace.autoAttachFromBranch({
        threadId: "thr_3",
        projectId: "proj_unmapped",
        branchName: "feature/DEV-1",
      }),
    ).toBe(false);
  });

  it("enforces no-guessing in resolveIssueReference", async () => {
    const ctx = createTestWorkspace();
    openDbs.push(ctx.db);

    await ctx.workspace.saveInstance({
      id: "work",
      name: "Work",
      baseUrl: "https://work.yt.example",
      token: "perm:work",
      isDefault: true,
    });
    await ctx.workspace.saveInstance({
      id: "personal",
      name: "Personal",
      baseUrl: "https://personal.yt.example",
      token: "perm:personal",
    });

    // Bare ID without thread binding, project mapping, or explicit instance must throw invalid.
    await expect(
      ctx.workspace.resolveIssueReference({ issueRef: "DEV-1", threadId: "thr_unbound" }),
    ).rejects.toMatchObject({ name: "WorkspaceError", code: "invalid" });

    // Full URL resolves directly to its owning instance.
    await expect(
      ctx.workspace.resolveIssueReference({
        issueRef: "https://personal.yt.example/issue/HOME-9",
        threadId: "thr_unbound",
      }),
    ).resolves.toEqual({ instanceId: "personal", issueId: "HOME-9" });

    // Conflicting explicit instance with URL is rejected as invalid.
    await expect(
      ctx.workspace.resolveIssueReference({
        issueRef: "https://personal.yt.example/issue/HOME-9",
        explicitInstanceId: "work",
      }),
    ).rejects.toMatchObject({ name: "WorkspaceError", code: "invalid" });

    // Unknown explicit instance fails with not_found.
    await expect(
      ctx.workspace.resolveIssueReference({
        issueRef: "DEV-1",
        explicitInstanceId: "missing",
      }),
    ).rejects.toMatchObject({ name: "WorkspaceError", code: "not_found" });
  });

  it("returns direct short summary in getIssue without running LLM", async () => {
    const ctx = createTestWorkspace({ pluginId: "custom-yt" });
    openDbs.push(ctx.db);

    await ctx.workspace.saveInstance({
      id: "work",
      name: "Work",
      baseUrl: "https://work.yt.example",
      token: "perm:work",
    });

    const shortResult = await ctx.workspace.getIssue({
      instanceId: "work",
      issueId: "DEV-1",
    });
    expect(shortResult.issue?.aiSummary).toBe("Concise issue body.");
    expect(ctx.getRunnerCalls()).toBe(0);
    expect(ctx.seenConfigs[0]?.pluginId).toBe("custom-yt");

    // Long issue does not get a direct short summary before AI generation.
    const longResult = await ctx.workspace.getIssue({
      instanceId: "work",
      issueId: "DEV-2",
    });
    expect(longResult.issue?.aiSummary).toBeUndefined();
  });

  it("throws typed WorkspaceError codes for invalid inputs and missing entities", async () => {
    const ctx = createTestWorkspace();
    openDbs.push(ctx.db);

    await expect(
      ctx.workspace.saveInstance({ name: "Bad", baseUrl: "ftp://invalid.example" }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof WorkspaceError && err.code === "invalid",
    );

    await expect(ctx.workspace.testInstance("missing")).rejects.toSatisfy(
      (err: unknown) => err instanceof WorkspaceError && err.code === "not_found",
    );

    await expect(
      ctx.workspace.getIssue({ instanceId: "missing", issueId: "DEV-1" }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof WorkspaceError && err.code === "not_found",
    );

    await ctx.workspace.saveInstance({
      id: "work",
      name: "Work",
      baseUrl: "https://work.yt.example",
    });

    await expect(
      ctx.workspace.getIssue({ instanceId: "work", issueId: "not-an-id" }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof WorkspaceError && err.code === "invalid",
    );

    await expect(ctx.workspace.fetchAttachment("", "/api/files/1")).rejects.toSatisfy(
      (err: unknown) => err instanceof WorkspaceError && err.code === "invalid",
    );

    // Instance exists but has no token -> not_found.
    await expect(ctx.workspace.fetchAttachment("work", "/api/files/1")).rejects.toSatisfy(
      (err: unknown) => err instanceof WorkspaceError && err.code === "not_found",
    );
  });

  it("auto-attaches issues from BB PromptInput plugin mention resources", async () => {
    const ctx = createTestWorkspace();
    openDbs.push(ctx.db);

    await ctx.workspace.saveInstance({
      id: "youtrack",
      name: "Work",
      baseUrl: "https://work.yt.example",
      token: "perm:work",
    });

    const attached = ctx.workspace.autoAttachFromMessage({
      threadId: "thr_mention",
      projectId: null,
      branchName: null,
      text: "Implement @DEV-1",
      blocks: [
        {
          type: "text",
          text: "Implement @DEV-1",
          mentions: [
            {
              start: 10,
              end: 16,
              resource: {
                kind: "plugin",
                pluginId: "youtrack",
                itemId: "youtrack:youtrack::DEV-1",
                label: "DEV-1",
              },
            },
            {
              start: 0,
              end: 5,
              resource: {
                kind: "plugin",
                pluginId: "youtrack",
                itemId: "other-provider:youtrack::DEV-2",
                label: "DEV-2",
              },
            },
          ],
        },
      ],
    });

    expect(attached).toBe(true);
    expect(ctx.store.listThreadIssues("thr_mention").map((i) => `${i.instanceId}::${i.issueId}`)).toEqual([
      "youtrack::DEV-1",
    ]);
  });
});

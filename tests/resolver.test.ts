import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildAttachmentProxyUrl,
  buildIssueUrl,
  extractIssueIdFromBranch,
  extractIssueUrlsFromText,
  formatError,
  formatMentionContext,
  getEffectiveProjectCodes,
  makeIssueKey,
  normalizeBaseUrl,
  normalizeIssueId,
  parseIssueUrl,
  parseProjectShortNamesCsv,
  resolveBbProjectForIssue,
  resolveThreadScope,
  rewriteMarkdownAttachments,
  validateAttachmentTarget,
} from "../lib/resolver";
import { MIGRATIONS, YouTrackStore } from "../lib/store";
import type { YouTrackIssueDetail } from "../lib/types";

describe("YouTrack resolver and parsers", () => {
  let db: Database.Database;
  let store: YouTrackStore;

  beforeEach(() => {
    db = new Database(":memory:");
    for (const stmt of MIGRATIONS) {
      db.exec(stmt);
    }
    store = new YouTrackStore(db);

    store.upsertInstance({
      id: "work",
      name: "Work",
      baseUrl: "https://youtrack.example.com",
      isDefault: true,
    });
    store.replaceInstanceProjects("work", [
      { id: "p1", shortName: "DEV", name: "Dev", archived: false },
      { id: "p2", shortName: "OPS", name: "Ops", archived: false },
      { id: "p3", shortName: "OLD", name: "Old", archived: true },
    ]);

    store.upsertInstance({
      id: "personal",
      name: "Personal",
      baseUrl: "https://personal.example.com/youtrack",
      isDefault: false,
    });
    store.replaceInstanceProjects("personal", [
      { id: "p9", shortName: "HOME", name: "Home", archived: false },
    ]);
  });

  afterEach(() => {
    db.close();
  });

  it("never guesses an instance for projectless or unmapped threads", () => {
    // Even with a default instance configured, projectless unbound thread gets null
    expect(
      resolveThreadScope({ threadId: "thr_free", projectId: null, store }),
    ).toBeNull();

    // Unmapped BB project also gets null
    expect(
      resolveThreadScope({ threadId: "thr_unmapped", projectId: "proj_unmapped", store }),
    ).toBeNull();
  });

  it("resolves scope strictly in order: thread-binding > attached-issue > project-mapping", () => {
    store.setProjectMapping("proj_a", "work", ["DEV"]);
    const fromProject = resolveThreadScope({
      threadId: "thr_1",
      projectId: "proj_a",
      store,
    });
    expect(fromProject).toMatchObject({
      source: "project-mapping",
      instanceId: "work",
      projectShortNames: ["DEV"],
    });

    // Attaching an issue from personal instance overrides project mapping for this thread
    store.attachIssue({ threadId: "thr_1", instanceId: "personal", issueId: "HOME-7" });
    const fromAttach = resolveThreadScope({
      threadId: "thr_1",
      projectId: "proj_a",
      store,
    });
    expect(fromAttach).toMatchObject({
      source: "attached-issue",
      instanceId: "personal",
      projectShortNames: ["HOME"],
    });

    // Explicit thread binding wins over everything
    store.setThreadBinding("thr_1", "work", ["OPS"]);
    const fromBinding = resolveThreadScope({
      threadId: "thr_1",
      projectId: "proj_a",
      store,
    });
    expect(fromBinding).toMatchObject({
      source: "thread-binding",
      instanceId: "work",
      projectShortNames: ["OPS"],
    });
  });

  it("parses and extracts issue URLs strictly for configured instances only", () => {
    const instances = store.listInstances();

    expect(parseIssueUrl("https://youtrack.example.com/issue/dev-123", instances)).toEqual({
      instanceId: "work",
      issueId: "DEV-123",
      url: "https://youtrack.example.com/issue/DEV-123",
    });

    // Subpath base URL works too
    expect(
      parseIssueUrl("https://personal.example.com/youtrack/issue/HOME-42#focus=Comments", instances),
    ).toEqual({
      instanceId: "personal",
      issueId: "HOME-42",
      url: "https://personal.example.com/youtrack/issue/HOME-42",
    });

    // Unknown host is rejected
    expect(parseIssueUrl("https://evil.example.com/issue/DEV-123", instances)).toBeNull();

    const extracted = extractIssueUrlsFromText(
      "Look at https://youtrack.example.com/issue/DEV-99, https://unknown.host/issue/ABC-1 and https://personal.example.com/youtrack/issue/HOME-5.",
      instances,
    );
    expect(extracted.map((x) => `${x.instanceId}:${x.issueId}`)).toEqual([
      "work:DEV-99",
      "personal:HOME-5",
    ]);
  });

  it("extracts issue IDs from git branch names only for allowed project prefixes", () => {
    expect(extractIssueIdFromBranch("DEV-123-add-auth", ["DEV", "OPS"])).toBe("DEV-123");
    expect(extractIssueIdFromBranch("feature/dev-45_fix", ["DEV"])).toBe("DEV-45");
    expect(extractIssueIdFromBranch("fix/UTF-8-encoding", ["DEV", "OPS"])).toBeNull();
    expect(extractIssueIdFromBranch("feature/ABC-99-something", ["DEV"])).toBeNull();
    expect(extractIssueIdFromBranch("DEV-123-add-auth", [])).toBeNull();
  });

  it("maps a YouTrack issue back to the best matching BB project", () => {
    store.setProjectMapping("proj_all", "work", []);
    store.setProjectMapping("proj_ops", "work", ["OPS"]);
    expect(resolveBbProjectForIssue("work", "OPS-12", store)).toBe("proj_ops");
    expect(resolveBbProjectForIssue("work", "DEV-12", store)).toBe("proj_all");
    expect(resolveBbProjectForIssue("personal", "HOME-1", store)).toBeNull();
  });

  it("leaves the BB project unresolved when several projects map to the whole instance", () => {
    store.setProjectMapping("proj_a", "work", []);
    store.setProjectMapping("proj_b", "work", []);
    store.setProjectMapping("proj_ops", "work", ["OPS"]);
    expect(resolveBbProjectForIssue("work", "OPS-12", store)).toBe("proj_ops");
    expect(resolveBbProjectForIssue("work", "DEV-12", store)).toBeNull();
  });

  it("formats compact @-mention context with truncation and related links", () => {
    const detail: YouTrackIssueDetail = {
      instanceId: "work",
      instanceName: "Work",
      id: "DEV-42",
      summary: "Fix OAuth redirect",
      projectShortName: "DEV",
      state: "In Progress",
      type: "Bug",
      priority: "Major",
      assignee: "Alex",
      resolved: false,
      updatedAt: 1000,
      createdAt: 1000,
      url: "https://youtrack.example.com/issue/DEV-42",
      description: "A".repeat(6000),
      renderedDescription: "",
      reporter: "Bob",
      tags: ["auth"],
      customFields: [],
      links: [
        {
          direction: "INWARD",
          linkType: "subtask of",
          issueId: "DEV-10",
          summary: "Auth epic",
          resolved: false,
          url: "https://youtrack.example.com/issue/DEV-10",
        },
      ],
      comments: [],
      attachments: [],
    };

    const ctx = formatMentionContext(detail);
    expect(ctx).toContain("YouTrack issue DEV-42: Fix OAuth redirect");
    expect(ctx).toContain("URL: https://youtrack.example.com/issue/DEV-42");
    expect(ctx).toContain("State: In Progress | Type: Bug | Priority: Major | Assignee: Alex");
    expect(ctx).toContain("… [truncated]");
    expect(ctx).toContain("subtask of: DEV-10 Auth epic");
  });

  it("validates attachment proxy targets against SSRF and rewrites markdown images", () => {
    expect(
      validateAttachmentTarget("/api/files/12-34?sign=abc", "https://youtrack.example.com").toString(),
    ).toBe("https://youtrack.example.com/api/files/12-34?sign=abc");

    expect(() =>
      validateAttachmentTarget("https://attacker.com/api/files/1", "https://youtrack.example.com"),
    ).toThrow(/origin does not match/i);

    expect(() =>
      validateAttachmentTarget("//attacker.com/file.png", "https://youtrack.example.com"),
    ).toThrow(/protocol-relative/i);

    const rewritten = rewriteMarkdownAttachments(
      "Screenshot: ![screen](shot.png) and ![raw](/api/files/99)",
      "work",
      "https://youtrack.example.com",
      [{ name: "shot.png", url: "/api/files/12-34?sign=xyz" }],
    );
    expect(rewritten).toContain("/api/v1/plugins/youtrack/http/attachment?instanceId=work&path=%2Fapi%2Ffiles%2F12-34%3Fsign%3Dxyz");
    expect(rewritten).toContain("/api/v1/plugins/youtrack/http/attachment?instanceId=work&path=%2Fapi%2Ffiles%2F99");
  });

  it("normalizes base URLs and issue IDs", () => {
    expect(normalizeBaseUrl("https://youtrack.example.com///")).toBe("https://youtrack.example.com");
    expect(() => normalizeBaseUrl("ftp://yt.example.com")).toThrow();
    expect(normalizeIssueId("dev-77")).toBe("DEV-77");
    expect(normalizeIssueId("not-an-issue")).toBeNull();
  });

  it("exports shared URL, key, error, CSV, effective project code, and plugin-scoped proxy helpers", () => {
    expect(buildIssueUrl("https://youtrack.example.com///", "DEV-42")).toBe(
      "https://youtrack.example.com/issue/DEV-42",
    );
    expect(makeIssueKey("work", "DEV-42")).toBe("work::DEV-42");

    expect(formatError(new Error("boom"))).toBe("boom");
    expect(formatError("plain failure")).toBe("plain failure");
    expect(formatError(404)).toBe("404");

    expect(parseProjectShortNamesCsv(" DEV, OPS , , HOME,")).toEqual(["DEV", "OPS", "HOME"]);
    expect(parseProjectShortNamesCsv("   ")).toEqual([]);

    expect(getEffectiveProjectCodes(store, "work", ["CUSTOM"])).toEqual(["CUSTOM"]);
    expect(getEffectiveProjectCodes(store, "work", [])).toEqual(["DEV", "OPS"]);

    expect(buildAttachmentProxyUrl("work", "/api/files/1", "custom-yt")).toBe(
      "/api/v1/plugins/custom-yt/http/attachment?instanceId=work&path=%2Fapi%2Ffiles%2F1",
    );
    const customRewritten = rewriteMarkdownAttachments(
      "![shot](shot.png) ![raw](/api/files/9) ![abs](https://youtrack.example.com/api/files/10)",
      "work",
      "https://youtrack.example.com",
      [{ name: "shot.png", url: "/api/files/8" }],
      "custom-yt",
    );
    expect(customRewritten).toContain(
      "/api/v1/plugins/custom-yt/http/attachment?instanceId=work&path=%2Fapi%2Ffiles%2F8",
    );
    expect(customRewritten).toContain(
      "/api/v1/plugins/custom-yt/http/attachment?instanceId=work&path=%2Fapi%2Ffiles%2F9",
    );
    expect(customRewritten).toContain(
      "/api/v1/plugins/custom-yt/http/attachment?instanceId=work&path=https%3A%2F%2Fyoutrack.example.com%2Fapi%2Ffiles%2F10",
    );
  });
});

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MIGRATIONS, YouTrackStore } from "../lib/store";
import {
  computePromptHash,
  DEFAULT_SUMMARY_PROMPT,
  isIssueSummaryCurrent,
} from "../lib/summary";

describe("YouTrackStore", () => {
  let db: Database.Database;
  let store: YouTrackStore;

  beforeEach(() => {
    db = new Database(":memory:");
    for (const stmt of MIGRATIONS) {
      db.exec(stmt);
    }
    store = new YouTrackStore(db);
  });

  afterEach(() => {
    db.close();
  });

  it("manages multiple instances, default promotion, and cached projects", () => {
    const work = store.upsertInstance({
      id: "work",
      name: "Work YouTrack",
      baseUrl: "https://youtrack.example.com",
      isDefault: false,
    });
    // First instance automatically becomes default
    expect(work.isDefault).toBe(true);

    const personal = store.upsertInstance({
      id: "personal",
      name: "Personal YouTrack",
      baseUrl: "https://personal.youtrack.example.com",
      isDefault: true,
    });
    expect(personal.isDefault).toBe(true);
    expect(store.getInstance("work")?.isDefault).toBe(false);

    store.replaceInstanceProjects("work", [
      { id: "0-1", shortName: "DEV", name: "Development", archived: false },
      { id: "0-2", shortName: "OLD", name: "Legacy", archived: true },
    ]);
    const projects = store.listInstanceProjects("work");
    expect(projects.map((p) => p.shortName)).toEqual(["DEV", "OLD"]);

    // Deleting the default instance promotes the remaining one
    expect(store.deleteInstance("personal")).toBe(true);
    expect(store.getInstance("work")?.isDefault).toBe(true);
  });

  it("supports M:N thread-issue links, primary switching, detach promotion, and batch lookup", () => {
    store.upsertInstance({
      id: "work",
      name: "Work",
      baseUrl: "https://youtrack.example.com",
      isDefault: true,
    });

    const a = store.attachIssue({
      threadId: "thr_1",
      instanceId: "work",
      issueId: "DEV-10",
      source: "manual",
      now: 100,
    });
    expect(a.created).toBe(true);
    expect(a.link.isPrimary).toBe(true);

    const b = store.attachIssue({
      threadId: "thr_1",
      instanceId: "work",
      issueId: "DEV-20",
      source: "mention",
      now: 200,
    });
    expect(b.created).toBe(true);
    expect(b.link.isPrimary).toBe(false);

    // Same issue linked to a second thread (M:N)
    store.attachIssue({
      threadId: "thr_2",
      instanceId: "work",
      issueId: "DEV-10",
      source: "branch",
      now: 300,
    });

    expect(store.listIssueThreadLinks("work", "DEV-10").map((l) => l.threadId)).toEqual([
      "thr_2",
      "thr_1",
    ]);

    // Batch primary lookup for sidebar metadata
    const batch = store.listPrimaryIssuesForThreads(["thr_1", "thr_2", "thr_empty"]);
    expect(batch.thr_1?.issueId).toBe("DEV-10");
    expect(batch.thr_2?.issueId).toBe("DEV-10");
    expect(batch.thr_empty).toBeNull();

    // Detaching primary promotes DEV-20
    expect(
      store.detachIssue({ threadId: "thr_1", instanceId: "work", issueId: "DEV-10" }),
    ).toBe(true);
    const remaining = store.listThreadIssues("thr_1");
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.issueId).toBe("DEV-20");
    expect(remaining[0]?.isPrimary).toBe(true);
  });

  it("cascades project mappings, thread bindings, links, and cache when deleting an instance", () => {
    store.upsertInstance({
      id: "work",
      name: "Work",
      baseUrl: "https://youtrack.example.com",
      isDefault: true,
    });
    store.setProjectMapping("proj_1", "work", ["DEV"]);
    store.setThreadBinding("thr_1", "work", ["DEV"]);
    store.attachIssue({ threadId: "thr_1", instanceId: "work", issueId: "DEV-1" });
    store.upsertIssueSummary({
      instanceId: "work",
      instanceName: "Work",
      id: "DEV-1",
      summary: "Test",
      projectShortName: "DEV",
      state: "Open",
      type: "Task",
      priority: "Normal",
      assignee: null,
      resolved: false,
      updatedAt: 1000,
      createdAt: 1000,
      url: "https://youtrack.example.com/issue/DEV-1",
    });

    store.deleteInstance("work");

    expect(store.getProjectMapping("proj_1")).toBeNull();
    expect(store.getThreadBinding("thr_1")).toBeNull();
    expect(store.listThreadIssues("thr_1")).toEqual([]);
    expect(store.getCachedIssue("work", "DEV-1")).toBeNull();
  });

  it("manages saved_filters CRUD and cascades instance-scoped filters on instance delete", () => {
    store.upsertInstance({
      id: "work",
      name: "Work",
      baseUrl: "https://youtrack.example.com",
      isDefault: true,
    });

    const globalFilter = store.saveFilter({
      name: "All open bugs",
      query: "Type: Bug #Unresolved",
      instanceId: null,
      now: 100,
    });
    const scopedFilter = store.saveFilter({
      name: "Work mine",
      query: "Assignee: me #Unresolved",
      instanceId: "work",
      now: 200,
    });

    expect(store.listSavedFilters().map((f) => f.name)).toEqual([
      "All open bugs",
      "Work mine",
    ]);

    // Update existing filter in place
    const updated = store.saveFilter({
      id: globalFilter.id,
      name: "Critical bugs",
      query: "Priority: Critical #Unresolved",
      instanceId: null,
    });
    expect(updated.id).toBe(globalFilter.id);
    expect(updated.name).toBe("Critical bugs");

    // Deleting instance cascades scoped filter, keeps global filter
    store.deleteInstance("work");
    expect(store.getSavedFilter(scopedFilter.id)).toBeNull();
    expect(store.getSavedFilter(globalFilter.id)?.name).toBe("Critical bugs");

    expect(store.deleteSavedFilter(globalFilter.id)).toBe(true);
    expect(store.listSavedFilters()).toEqual([]);
  });

  it("manages summary_settings and issue_summaries cache with freshness invalidation and cascade", () => {
    store.upsertInstance({
      id: "work",
      name: "Work",
      baseUrl: "https://youtrack.example.com",
      isDefault: true,
    });

    const defaults = store.getSummarySettings();
    expect(defaults).toEqual({
      enabled: false,
      providerId: null,
      model: null,
      reasoningLevel: "low",
      prompt: null,
      defaultPrompt: DEFAULT_SUMMARY_PROMPT,
    });

    const configured = store.setSummarySettings({
      enabled: true,
      providerId: "codex",
      model: "gpt-6.2-sol",
      reasoningLevel: "low",
      prompt: "Summarize in 2 sentences.",
    });
    expect(configured.enabled).toBe(true);
    expect(configured.providerId).toBe("codex");
    expect(configured.model).toBe("gpt-6.2-sol");
    expect(configured.prompt).toBe("Summarize in 2 sentences.");

    const promptHash = computePromptHash(configured.prompt);
    const saved = store.upsertIssueSummaryCache({
      instanceId: "work",
      issueId: "DEV-42",
      issueUpdatedAt: 2000,
      providerId: "codex",
      model: "gpt-6.2-sol",
      promptHash,
      summary: "Short summary of DEV-42.",
      generatedAt: 5000,
    });
    expect(saved.summary).toBe("Short summary of DEV-42.");
    expect(isIssueSummaryCurrent(saved, 2000, configured)).toBe(true);

    // Changing issue updatedAt invalidates cache
    expect(isIssueSummaryCurrent(saved, 3000, configured)).toBe(false);

    // Changing prompt invalidates cache
    const resetPrompt = store.setSummarySettings({ prompt: null });
    expect(resetPrompt.prompt).toBeNull();
    expect(isIssueSummaryCurrent(saved, 2000, resetPrompt)).toBe(false);

    // Batch lookup works and cascades on instance delete
    const batch = store.getIssueSummariesBatch([
      { instanceId: "work", issueId: "DEV-42" },
      { instanceId: "work", issueId: "DEV-999" },
    ]);
    expect(batch.get("work::DEV-42")?.summary).toBe("Short summary of DEV-42.");
    expect(batch.has("work::DEV-999")).toBe(false);

    store.deleteInstance("work");
    expect(store.getIssueSummary("work", "DEV-42")).toBeNull();
  });

  it("loads instance views with grouped sorted projects in one batch", () => {
    expect(store.listInstanceViews(() => true)).toEqual([]);

    store.upsertInstance({
      id: "work",
      name: "Work",
      baseUrl: "https://work.example.com",
      isDefault: true,
    });
    store.upsertInstance({
      id: "personal",
      name: "Personal",
      baseUrl: "https://personal.example.com",
      isDefault: false,
    });
    store.upsertInstance({
      id: "empty",
      name: "Alpha Empty",
      baseUrl: "https://empty.example.com",
      isDefault: false,
    });

    store.replaceInstanceProjects("work", [
      { id: "p3", shortName: "OLD", name: "Old", archived: true },
      { id: "p2", shortName: "OPS", name: "Ops", archived: false },
      { id: "p1", shortName: "dev", name: "Dev", archived: false },
    ]);
    store.replaceInstanceProjects("personal", [
      { id: "p9", shortName: "HOME", name: "Home", archived: false },
    ]);

    const views = store.listInstanceViews((id) => id !== "empty");
    expect(views.map((v) => v.id)).toEqual(["work", "empty", "personal"]);
    expect(views[0]?.hasToken).toBe(true);
    expect(views[0]?.projects.map((p) => p.shortName)).toEqual(["dev", "OPS", "OLD"]);
    expect(views[1]?.hasToken).toBe(false);
    expect(views[1]?.projects).toEqual([]);
    expect(views[2]?.projects.map((p) => p.shortName)).toEqual(["HOME"]);
  });

  it("batches issue summary lookups across instances, duplicates, misses, and >400 chunks", () => {
    expect(store.getIssueSummariesBatch([]).size).toBe(0);

    store.upsertInstance({
      id: "work",
      name: "Work",
      baseUrl: "https://work.example.com",
      isDefault: true,
    });
    store.upsertInstance({
      id: "personal",
      name: "Personal",
      baseUrl: "https://personal.example.com",
      isDefault: false,
    });

    const saveSummary = (instanceId: string, issueId: string, summary: string) =>
      store.upsertIssueSummaryCache({
        instanceId,
        issueId,
        issueUpdatedAt: 1000,
        providerId: "codex",
        model: "gpt-test",
        promptHash: "hash",
        summary,
        generatedAt: 2000,
      });

    saveSummary("work", "DEV-1", "Work DEV-1");
    saveSummary("personal", "DEV-1", "Personal DEV-1");
    saveSummary("work", "DEV-400", "Boundary DEV-400");
    saveSummary("work", "DEV-450", "Second chunk DEV-450");

    const smallBatch = store.getIssueSummariesBatch([
      { instanceId: "work", issueId: "DEV-1" },
      { instanceId: "work", issueId: "DEV-1" },
      { instanceId: "personal", issueId: "DEV-1" },
      { instanceId: "work", issueId: "DEV-MISSING" },
    ]);
    expect(smallBatch.size).toBe(2);
    expect(smallBatch.get("work::DEV-1")?.summary).toBe("Work DEV-1");
    expect(smallBatch.get("personal::DEV-1")?.summary).toBe("Personal DEV-1");
    expect(smallBatch.has("work::DEV-MISSING")).toBe(false);

    const largeItems = Array.from({ length: 451 }, (_, i) => ({
      instanceId: "work",
      issueId: `DEV-${i + 1}`,
    }));
    const largeBatch = store.getIssueSummariesBatch(largeItems);
    expect(largeBatch.size).toBe(3);
    expect(largeBatch.get("work::DEV-1")?.summary).toBe("Work DEV-1");
    expect(largeBatch.get("work::DEV-400")?.summary).toBe("Boundary DEV-400");
    expect(largeBatch.get("work::DEV-450")?.summary).toBe("Second chunk DEV-450");
  });
});

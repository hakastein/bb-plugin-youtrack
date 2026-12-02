import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MIGRATIONS, YouTrackStore } from "../lib/store";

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
      baseUrl: "https://yt.macrodigital.ru",
      isDefault: false,
    });
    // First instance automatically becomes default
    expect(work.isDefault).toBe(true);

    const personal = store.upsertInstance({
      id: "personal",
      name: "Personal YouTrack",
      baseUrl: "https://yt.hakaste.in",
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
      baseUrl: "https://yt.macrodigital.ru",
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
      baseUrl: "https://yt.macrodigital.ru",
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
      url: "https://yt.macrodigital.ru/issue/DEV-1",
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
      baseUrl: "https://yt.macrodigital.ru",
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
});

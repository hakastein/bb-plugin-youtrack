import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MIGRATIONS, YouTrackStore } from "../lib/store";
import {
  buildDescriptionExcerpt,
  IssueSummaryService,
  type SummaryRunner,
  type SummaryRunnerRequest,
} from "../lib/summary";
import type { IssueAiSummary, YouTrackIssueDetail, YouTrackIssueSummary } from "../lib/types";

function makeDetail(overrides: Partial<YouTrackIssueDetail> = {}): YouTrackIssueDetail {
  return {
    instanceId: "work",
    instanceName: "Work",
    id: "DEV-100",
    summary: "Investigate sync timeout",
    projectShortName: "DEV",
    state: "Open",
    type: "Bug",
    priority: "Normal",
    assignee: "Alice",
    resolved: false,
    updatedAt: 1_000,
    createdAt: 500,
    url: "https://yt.example.com/issue/DEV-100",
    description: "Long description ".repeat(60),
    renderedDescription: "",
    reporter: "Bob",
    tags: [],
    customFields: [],
    links: [],
    comments: [],
    attachments: [],
    ...overrides,
  };
}

function makeSummary(overrides: Partial<YouTrackIssueSummary> = {}): YouTrackIssueSummary {
  return {
    instanceId: "work",
    instanceName: "Work",
    id: "DEV-100",
    summary: "Investigate sync timeout",
    projectShortName: "DEV",
    state: "Open",
    type: "Bug",
    priority: "Normal",
    assignee: "Alice",
    resolved: false,
    updatedAt: 1_000,
    createdAt: 500,
    url: "https://yt.example.com/issue/DEV-100",
    ...overrides,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("IssueSummaryService", () => {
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
      baseUrl: "https://yt.example.com",
      isDefault: true,
    });
  });

  afterEach(() => {
    db.close();
  });

  it("deduplicates concurrent getOrGenerate calls into a single runner invocation", async () => {
    const detail = makeDetail();
    const deferred = createDeferred<string>();
    const run = vi.fn((_req: SummaryRunnerRequest) => deferred.promise);
    const runner: SummaryRunner = { run };
    const onSummaryGenerated = vi.fn();

    const service = new IssueSummaryService({
      store,
      runner,
      fetchIssueDetail: vi.fn(async () => ({ detail, error: null })),
      onSummaryGenerated,
    });
    service.updateSettings({ enabled: true, providerId: "claude", model: "sonnet" });

    const p1 = service.getOrGenerate({ instanceId: "work", issueId: "DEV-100" });
    const p2 = service.getOrGenerate({ instanceId: "work", issueId: "DEV-100" });

    // Let both calls advance past fetchIssueDetail into runGeneration.
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    deferred.resolve("  Sync times out under load.  ");

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(r1.summary).toBe("Sync times out under load.");
    expect(r2.summary).toBe("Sync times out under load.");
    expect(r1.error).toBeNull();
    expect(onSummaryGenerated).toHaveBeenCalledTimes(1);
  });

  it("serves cached summaries from SQLite and invalidates on prompt or issueUpdatedAt change", async () => {
    let currentDetail = makeDetail({ updatedAt: 1_000 });
    let callCount = 0;
    const runner: SummaryRunner = {
      run: vi.fn(async () => `Summary #${++callCount}`),
    };

    const service = new IssueSummaryService({
      store,
      runner,
      fetchIssueDetail: vi.fn(async () => {
        store.upsertIssueDetail(currentDetail);
        return { detail: currentDetail, error: null };
      }),
    });
    service.updateSettings({ enabled: true, providerId: "claude", model: "sonnet" });

    const first = await service.getOrGenerate({ instanceId: "work", issueId: "DEV-100" });
    expect(first.summary).toBe("Summary #1");
    expect(first.cached).toBe(false);
    expect(runner.run).toHaveBeenCalledTimes(1);

    // Second call hits the SQLite cache without invoking the runner.
    const cachedHit = await service.getOrGenerate({ instanceId: "work", issueId: "DEV-100" });
    expect(cachedHit.summary).toBe("Summary #1");
    expect(cachedHit.cached).toBe(true);
    expect(cachedHit.stale).toBe(false);
    expect(runner.run).toHaveBeenCalledTimes(1);

    // Changing the custom prompt invalidates the cached summary.
    service.updateSettings({ prompt: "Summarize in one sentence." });
    const afterPromptChange = await service.getOrGenerate({
      instanceId: "work",
      issueId: "DEV-100",
    });
    expect(afterPromptChange.summary).toBe("Summary #2");
    expect(afterPromptChange.cached).toBe(false);
    expect(runner.run).toHaveBeenCalledTimes(2);

    // Updating issueUpdatedAt invalidates the cached summary.
    currentDetail = makeDetail({ updatedAt: 2_000 });
    store.upsertIssueDetail(currentDetail);
    const afterIssueUpdate = await service.getOrGenerate({
      instanceId: "work",
      issueId: "DEV-100",
    });
    expect(afterIssueUpdate.summary).toBe("Summary #3");
    expect(afterIssueUpdate.cached).toBe(false);
    expect(runner.run).toHaveBeenCalledTimes(3);
  });

  it("bypasses runner for short issues in both getOrGenerate and resolveForIssue", async () => {
    const shortDetail = makeDetail({
      id: "DEV-200",
      description: "Fix typo in README heading.",
      comments: [
        { id: "c1", author: "Bob", text: "Line 42 has the typo.", createdAt: 1, updatedAt: 1 },
      ],
    });
    const runner: SummaryRunner = {
      run: vi.fn(async () => "Should not be called"),
    };

    const service = new IssueSummaryService({
      store,
      runner,
      fetchIssueDetail: vi.fn(async () => ({ detail: shortDetail, error: null })),
    });
    service.updateSettings({ enabled: true, providerId: "claude", model: "sonnet" });

    const generated = await service.getOrGenerate({ instanceId: "work", issueId: "DEV-200" });
    expect(runner.run).not.toHaveBeenCalled();
    expect(generated).toMatchObject({
      summary: "Fix typo in README heading.\n\nLine 42 has the typo.",
      cached: false,
      stale: false,
      providerId: null,
      model: null,
      error: null,
    });

    expect(service.resolveForIssue(shortDetail)).toBe(
      "Fix typo in README heading.\n\nLine 42 has the typo.",
    );
  });

  it("returns the English configuration error when refresh is requested without provider/model", async () => {
    const runner: SummaryRunner = {
      run: vi.fn(async () => "Unused"),
    };
    const fetchIssueDetail = vi.fn(async () => ({ detail: makeDetail(), error: null }));

    const service = new IssueSummaryService({
      store,
      runner,
      fetchIssueDetail,
    });

    const result = await service.getOrGenerate({
      instanceId: "work",
      issueId: "DEV-100",
      refresh: true,
    });
    expect(result).toMatchObject({
      summary: null,
      cached: false,
      stale: false,
      enabled: false,
      configured: false,
      error: "Select an AI provider and model in Settings → YouTrack.",
    });
    expect(fetchIssueDetail).not.toHaveBeenCalled();
    expect(runner.run).not.toHaveBeenCalled();
  });

  it("swallows background errors via onBackgroundError and respects dispose", async () => {
    const boom = new Error("provider unavailable");
    const onBackgroundError = vi.fn();
    const runner: SummaryRunner = {
      run: vi.fn(async () => {
        throw boom;
      }),
    };
    const fetchIssueDetail = vi.fn(async () => ({ detail: makeDetail(), error: null }));

    const service = new IssueSummaryService({
      store,
      runner,
      fetchIssueDetail,
      onBackgroundError,
    });
    service.updateSettings({ enabled: true, providerId: "claude", model: "sonnet" });

    service.triggerBackground("work", "DEV-100");
    await vi.waitFor(() => {
      expect(onBackgroundError).toHaveBeenCalledWith("work", "DEV-100", boom);
    });

    // After dispose(), new triggers are ignored completely.
    service.dispose();
    service.triggerBackground("work", "DEV-101");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchIssueDetail).toHaveBeenCalledTimes(1);
    expect(onBackgroundError).toHaveBeenCalledTimes(1);
  });

  it("resolves previews, triggers background generation when needed, and enriches lists", async () => {
    const longDetail = makeDetail({ id: "DEV-300", updatedAt: 1_000 });
    const shortDetail = makeDetail({
      id: "DEV-301",
      description: "Quick fix.",
      comments: [],
    });
    const savedEvents: IssueAiSummary[] = [];
    const runner: SummaryRunner = {
      run: vi.fn(async () => "Generated in background."),
    };

    const service = new IssueSummaryService({
      store,
      runner,
      fetchIssueDetail: vi.fn(async (_instanceId, issueId) => ({
        detail: issueId === "DEV-300" ? longDetail : shortDetail,
        error: null,
      })),
      onSummaryGenerated: (_instanceId, _issueId, saved) => {
        savedEvents.push(saved);
      },
    });
    service.updateSettings({ enabled: true, providerId: "claude", model: "sonnet" });

    // Short issue resolves directly without triggering background generation.
    const shortPreview = service.resolveForPreview({
      instanceId: "work",
      issueId: "DEV-301",
      detail: shortDetail,
      updatedAt: shortDetail.updatedAt,
    });
    expect(shortPreview).toEqual({
      aiSummary: "Quick fix.",
      summaryEnabled: true,
      summaryPending: false,
    });
    expect(runner.run).not.toHaveBeenCalled();

    // Long uncached issue triggers background generation.
    const longPreview = service.resolveForPreview({
      instanceId: "work",
      issueId: "DEV-300",
      detail: longDetail,
      updatedAt: longDetail.updatedAt,
    });
    expect(longPreview).toEqual({
      aiSummary: null,
      summaryEnabled: true,
      summaryPending: true,
    });

    await vi.waitFor(() => expect(savedEvents).toHaveLength(1));
    expect(savedEvents[0]?.summary).toBe("Generated in background.");

    // enrichList attaches fresh summaries and omits stale ones.
    const enriched = service.enrichList([
      makeSummary({ id: "DEV-300", updatedAt: 1_000 }),
      makeSummary({ id: "DEV-300", updatedAt: 9_999 }),
      makeSummary({ id: "DEV-301", updatedAt: 1_000 }),
    ]);
    expect(enriched[0]?.aiSummary).toBe("Generated in background.");
    expect(enriched[1]?.aiSummary).toBeUndefined();
    expect(enriched[2]?.aiSummary).toBeUndefined();
  });

  it("strips markdown for description excerpts and caps concurrent background summary runs", async () => {
    expect(
      buildDescriptionExcerpt("Look at ![shot](/api/files/1) **OAuth** [docs](https://yt.example.com)   flow."),
    ).toBe("Look at OAuth docs flow.");
    expect(buildDescriptionExcerpt("   ")).toBeNull();

    let active = 0;
    let maxActive = 0;
    const resolvers: Array<() => void> = [];
    const runner: SummaryRunner = {
      run: vi.fn(async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise<void>((resolve) => resolvers.push(resolve));
        active -= 1;
        return "Summary text.";
      }),
    };

    const service = new IssueSummaryService({
      store,
      runner,
      fetchIssueDetail: vi.fn(async (_instanceId, issueId) => ({
        detail: makeDetail({ id: issueId, description: "Long description text. ".repeat(60) }),
        error: null,
      })),
    });
    service.updateSettings({ enabled: true, providerId: "claude", model: "sonnet" });

    service.triggerBackground("work", "DEV-401");
    service.triggerBackground("work", "DEV-402");
    service.triggerBackground("work", "DEV-403");
    service.triggerBackground("work", "DEV-404");

    await vi.waitFor(() => expect(resolvers).toHaveLength(2));
    expect(maxActive).toBe(2);

    while (resolvers.length > 0) {
      resolvers.shift()!();
      await new Promise((r) => setTimeout(r, 10));
    }

    await vi.waitFor(() => expect(runner.run).toHaveBeenCalledTimes(4));
    expect(maxActive).toBe(2);
  });
});

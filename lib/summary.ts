import { createHash } from "node:crypto";
import type { IssueSummaryResult } from "./rpc-contract";
import type { YouTrackStore } from "./store";
import type {
  IssueAiSummary,
  SummarySettings,
  YouTrackIssueDetail,
  YouTrackIssueSummary,
} from "./types";

export const DEFAULT_SUMMARY_REASONING_LEVEL = "low";

// Issues within these limits are shown directly instead of spawning an LLM thread.
export const SHORT_ISSUE_MAX_CHARS = 700;
export const SHORT_ISSUE_MAX_COMMENTS = 2;

export const DEFAULT_SUMMARY_PROMPT =
  "Write a concise 2-3 sentence summary of the YouTrack issue in the issue's own language: core problem or goal, key details, and current status or context from recent comments. Output plain prose without headings, bullet lists, markdown formatting, or preamble.";

export interface SummaryRunnerRequest {
  title: string;
  providerId: string;
  model: string;
  reasoningLevel: string;
  prompt: string;
}

export interface SummaryRunner {
  run(request: SummaryRunnerRequest): Promise<string>;
}

export interface SummarySettingsPatch {
  enabled?: boolean;
  providerId?: string | null;
  model?: string | null;
  reasoningLevel?: string;
  prompt?: string | null;
}

export interface IssueSummaryServiceDeps {
  store: YouTrackStore;
  runner: SummaryRunner;
  fetchIssueDetail: (
    instanceId: string,
    issueId: string,
    options?: { refresh?: boolean; signal?: AbortSignal },
  ) => Promise<{ detail: YouTrackIssueDetail | null; error: string | null }>;
  onSummaryGenerated?: (instanceId: string, issueId: string, saved: IssueAiSummary) => void;
  onBackgroundError?: (instanceId: string, issueId: string, cause: unknown) => void;
}

function formatError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function buildDirectShortSummary(issue: YouTrackIssueDetail): string | null {
  const nonEmptyComments = issue.comments
    .map((c) => c.text.trim())
    .filter((text) => text.length > 0);
  if (nonEmptyComments.length > SHORT_ISSUE_MAX_COMMENTS) {
    return null;
  }

  const description = issue.description.trim();
  const parts: string[] = [];
  if (description) parts.push(description);
  for (const comment of nonEmptyComments) {
    parts.push(comment);
  }

  const combined = parts.join("\n\n").trim();
  if (combined.length > SHORT_ISSUE_MAX_CHARS) {
    return null;
  }
  return combined;
}

export function getEffectiveSummaryPrompt(customPrompt: string | null | undefined): string {
  const trimmed = customPrompt?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : DEFAULT_SUMMARY_PROMPT;
}

export function computePromptHash(customPrompt: string | null | undefined): string {
  const effective = getEffectiveSummaryPrompt(customPrompt);
  return createHash("sha256").update(effective).digest("hex").slice(0, 16);
}

export function isIssueSummaryCurrent(
  cached: IssueAiSummary,
  issueUpdatedAt: number | null,
  settings: SummarySettings,
): boolean {
  if (cached.promptHash !== computePromptHash(settings.prompt)) return false;
  if (settings.providerId && cached.providerId !== settings.providerId) return false;
  if (settings.model && cached.model !== settings.model) return false;
  if (issueUpdatedAt !== null && cached.issueUpdatedAt !== issueUpdatedAt) return false;
  return true;
}

export function buildIssueSummaryPrompt(
  issue: YouTrackIssueDetail,
  customPrompt: string | null | undefined,
): string {
  const instructions = getEffectiveSummaryPrompt(customPrompt);
  const lines: string[] = [
    instructions,
    "",
    "Do not call any tools or commands, and do not access files or the network. Answer immediately using only the issue data below.",
    "",
    "--- ISSUE DATA ---",
    `ID: ${issue.id}`,
    `Summary: ${issue.summary}`,
  ];

  const meta = [
    issue.state ? `State: ${issue.state}` : null,
    issue.type ? `Type: ${issue.type}` : null,
    issue.priority ? `Priority: ${issue.priority}` : null,
    issue.assignee ? `Assignee: ${issue.assignee}` : null,
    issue.reporter ? `Reporter: ${issue.reporter}` : null,
    issue.tags.length > 0 ? `Tags: ${issue.tags.join(", ")}` : null,
  ].filter(Boolean);
  if (meta.length > 0) {
    lines.push(meta.join(" | "));
  }

  const description = issue.description.trim();
  if (description) {
    lines.push("", "Description:", description.slice(0, 6000));
  }

  if (issue.links.length > 0) {
    lines.push("", "Related issues:");
    for (const link of issue.links.slice(0, 10)) {
      lines.push(`- ${link.linkType}: ${link.issueId} ${link.summary}`);
    }
  }

  if (issue.comments.length > 0) {
    const recentComments = issue.comments.slice(-5);
    lines.push("", `Recent comments (${recentComments.length} of ${issue.comments.length}):`);
    let budget = 3000;
    for (const comment of recentComments) {
      if (budget <= 0) break;
      const body = comment.text.trim().slice(0, Math.min(800, budget));
      if (!body) continue;
      lines.push(`- ${comment.author}: ${body}`);
      budget -= body.length;
    }
  }

  return lines.join("\n");
}

export function normalizeGeneratedSummary(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function buildDescriptionExcerpt(
  description: string | null | undefined,
  maxChars = 240,
): string | null {
  if (!description) return null;
  const plain = description
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[`*_>#~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return null;
  if (plain.length <= maxChars) return plain;
  return `${plain.slice(0, maxChars - 1).trimEnd()}…`;
}

const MAX_CONCURRENT_BACKGROUND_SUMMARIES = 2;

export class IssueSummaryService {
  private readonly deps: IssueSummaryServiceDeps;
  private readonly inFlight = new Map<string, Promise<IssueAiSummary>>();
  private readonly backgroundPending = new Set<string>();
  private readonly backgroundQueue: Array<() => Promise<void>> = [];
  private activeBackgroundCount = 0;
  private disposed = false;

  constructor(deps: IssueSummaryServiceDeps) {
    this.deps = deps;
  }

  getSettings(): SummarySettings {
    return this.deps.store.getSummarySettings();
  }

  updateSettings(patch: SummarySettingsPatch): SummarySettings {
    return this.deps.store.setSummarySettings(patch);
  }

  async getOrGenerate(args: {
    instanceId: string;
    issueId: string;
    refresh?: boolean;
    generate?: boolean;
    signal?: AbortSignal;
  }): Promise<IssueSummaryResult> {
    const { instanceId, issueId, refresh, generate, signal } = args;
    const settings = this.deps.store.getSummarySettings();
    const configured = Boolean(settings.providerId && settings.model);
    const cachedIssue = this.deps.store.getCachedIssue(instanceId, issueId);
    const cachedUpdatedAt = cachedIssue?.detail?.updatedAt ?? null;
    const { cached, fresh } = this.readCurrentCachedSummary(
      instanceId,
      issueId,
      cachedUpdatedAt,
      settings,
    );

    const shouldGenerate = generate ?? true;
    if (!refresh && cached && fresh) {
      return this.buildResult(settings, { cachedEntry: cached, fresh: true });
    }

    if (!refresh && cachedIssue?.detail) {
      const direct = buildDirectShortSummary(cachedIssue.detail);
      if (direct !== null) {
        return this.buildResult(settings, {
          summary: direct || null,
          providerId: null,
          model: null,
        });
      }
    }

    if (!shouldGenerate || (!refresh && !settings.enabled) || !configured) {
      const error =
        refresh && !configured
          ? "Select an AI provider and model in Settings → YouTrack."
          : null;
      return this.buildResult(settings, { cachedEntry: cached, fresh, error });
    }

    const { detail, error: detailError } = await this.deps.fetchIssueDetail(instanceId, issueId, {
      refresh: Boolean(refresh),
      signal,
    });
    if (!detail) {
      return this.buildResult(settings, {
        cachedEntry: cached,
        fresh,
        error: detailError ?? `Issue ${issueId} not found.`,
      });
    }

    const rechecked = this.readCurrentCachedSummary(
      instanceId,
      issueId,
      detail.updatedAt,
      settings,
    );
    if (!refresh && rechecked.cached && rechecked.fresh) {
      return this.buildResult(settings, { cachedEntry: rechecked.cached, fresh: true });
    }

    if (!refresh) {
      const direct = buildDirectShortSummary(detail);
      if (direct !== null) {
        return this.buildResult(settings, {
          summary: direct || null,
          providerId: null,
          model: null,
        });
      }
    }

    try {
      const generated = await this.runGeneration(instanceId, issueId, detail);
      return this.buildResult(settings, {
        summary: generated.summary,
        cached: false,
        stale: false,
        generatedAt: generated.generatedAt,
        providerId: generated.providerId,
        model: generated.model,
      });
    } catch (cause) {
      return this.buildResult(settings, {
        cachedEntry: rechecked.cached,
        fresh: rechecked.fresh,
        error: formatError(cause),
      });
    }
  }

  resolveForPreview(args: {
    instanceId: string;
    issueId: string;
    detail: YouTrackIssueDetail | null;
    updatedAt: number | null;
  }): { aiSummary: string | null; summaryEnabled: boolean; summaryPending: boolean } {
    const settings = this.deps.store.getSummarySettings();
    const summaryEnabled = Boolean(settings.enabled && settings.providerId && settings.model);
    const effectiveUpdatedAt = args.updatedAt ?? args.detail?.updatedAt ?? null;
    const { cached, fresh } = this.readCurrentCachedSummary(
      args.instanceId,
      args.issueId,
      effectiveUpdatedAt,
      settings,
    );
    const directShort = args.detail ? buildDirectShortSummary(args.detail) : null;
    const summaryPending = Boolean(summaryEnabled && !fresh && directShort === null);
    if (summaryPending) {
      this.triggerBackground(args.instanceId, args.issueId);
    }
    return {
      aiSummary: cached && fresh ? cached.summary : directShort || null,
      summaryEnabled,
      summaryPending,
    };
  }

  resolveForIssue(detail: YouTrackIssueDetail): string | null {
    const settings = this.deps.store.getSummarySettings();
    const { cached, fresh } = this.readCurrentCachedSummary(
      detail.instanceId,
      detail.id,
      detail.updatedAt,
      settings,
    );
    if (cached && fresh) {
      return cached.summary;
    }
    const direct = buildDirectShortSummary(detail);
    return direct || null;
  }

  enrichList(issues: readonly YouTrackIssueSummary[]): YouTrackIssueSummary[] {
    if (issues.length === 0) return [];
    const settings = this.deps.store.getSummarySettings();
    const cachedSummaries = this.deps.store.getIssueSummariesBatch(
      issues.map((item) => ({ instanceId: item.instanceId, issueId: item.id })),
    );
    return issues.map((item) => {
      const cached = cachedSummaries.get(`${item.instanceId}::${item.id}`);
      const aiSummary =
        cached && isIssueSummaryCurrent(cached, item.updatedAt, settings) ? cached.summary : null;
      return aiSummary ? { ...item, aiSummary } : item;
    });
  }

  triggerBackground(instanceId: string, issueId: string): void {
    if (this.disposed) return;
    const settings = this.deps.store.getSummarySettings();
    if (!settings.enabled || !settings.providerId || !settings.model) return;
    const key = `${instanceId}::${issueId}`;
    if (this.inFlight.has(key) || this.backgroundPending.has(key)) return;

    this.backgroundPending.add(key);
    this.backgroundQueue.push(async () => {
      try {
        const { detail } = await this.deps.fetchIssueDetail(instanceId, issueId, {
          refresh: false,
        });
        if (!detail || this.disposed) return;
        if (buildDirectShortSummary(detail) !== null) return;
        const { fresh } = this.readCurrentCachedSummary(instanceId, detail.id, detail.updatedAt);
        if (fresh) return;
        await this.runGeneration(instanceId, detail.id, detail);
      } catch (cause) {
        if (this.disposed) return;
        this.deps.onBackgroundError?.(instanceId, issueId, cause);
      } finally {
        this.backgroundPending.delete(key);
      }
    });
    this.drainBackgroundQueue();
  }

  dispose(): void {
    this.disposed = true;
    this.backgroundQueue.length = 0;
  }

  private drainBackgroundQueue(): void {
    while (
      !this.disposed &&
      this.activeBackgroundCount < MAX_CONCURRENT_BACKGROUND_SUMMARIES &&
      this.backgroundQueue.length > 0
    ) {
      const task = this.backgroundQueue.shift()!;
      this.activeBackgroundCount += 1;
      void task().finally(() => {
        this.activeBackgroundCount -= 1;
        this.drainBackgroundQueue();
      });
    }
  }

  private readCurrentCachedSummary(
    instanceId: string,
    issueId: string,
    issueUpdatedAt: number | null,
    settings = this.deps.store.getSummarySettings(),
  ): { cached: IssueAiSummary | null; fresh: boolean } {
    const cached = this.deps.store.getIssueSummary(instanceId, issueId);
    if (!cached) return { cached: null, fresh: false };
    return {
      cached,
      fresh: isIssueSummaryCurrent(cached, issueUpdatedAt, settings),
    };
  }

  private buildResult(
    settings: SummarySettings,
    opts: {
      cachedEntry?: IssueAiSummary | null;
      fresh?: boolean;
      summary?: string | null;
      cached?: boolean;
      stale?: boolean;
      generatedAt?: number | null;
      providerId?: string | null;
      model?: string | null;
      error?: string | null;
    },
  ): IssueSummaryResult {
    const entry = opts.cachedEntry ?? null;
    return {
      summary: opts.summary !== undefined ? opts.summary : (entry?.summary ?? null),
      cached: opts.cached ?? Boolean(entry),
      stale: opts.stale ?? (Boolean(entry) && !opts.fresh),
      enabled: settings.enabled,
      configured: Boolean(settings.providerId && settings.model),
      generatedAt: opts.generatedAt !== undefined ? opts.generatedAt : (entry?.generatedAt ?? null),
      providerId:
        opts.providerId !== undefined ? opts.providerId : (entry?.providerId ?? settings.providerId),
      model: opts.model !== undefined ? opts.model : (entry?.model ?? settings.model),
      error: opts.error ?? null,
    };
  }

  private async runGeneration(
    instanceId: string,
    issueId: string,
    detail: YouTrackIssueDetail,
  ): Promise<IssueAiSummary> {
    const settings = this.deps.store.getSummarySettings();
    const { providerId, model } = settings;
    if (!providerId || !model) {
      throw new Error("AI summary provider and model are not configured.");
    }

    const key = `${instanceId}::${issueId}`;
    const existing = this.inFlight.get(key);
    if (existing) {
      return existing;
    }

    const run = (async (): Promise<IssueAiSummary> => {
      const prompt = buildIssueSummaryPrompt(detail, settings.prompt);
      const promptHash = computePromptHash(settings.prompt);
      const raw = await this.deps.runner.run({
        title: `YouTrack summary: ${detail.id}`,
        providerId,
        model,
        reasoningLevel: settings.reasoningLevel || DEFAULT_SUMMARY_REASONING_LEVEL,
        prompt,
      });
      const text = normalizeGeneratedSummary(raw);
      if (!text) {
        throw new Error("AI provider returned an empty summary.");
      }

      const entry: IssueAiSummary = {
        instanceId,
        issueId: detail.id,
        issueUpdatedAt: detail.updatedAt,
        providerId,
        model,
        promptHash,
        summary: text,
        generatedAt: Date.now(),
      };
      if (this.disposed) {
        return entry;
      }

      const saved = this.deps.store.upsertIssueSummaryCache(entry);
      this.deps.onSummaryGenerated?.(instanceId, detail.id, saved);
      return saved;
    })();

    this.inFlight.set(key, run);
    try {
      return await run;
    } finally {
      if (this.inFlight.get(key) === run) {
        this.inFlight.delete(key);
      }
    }
  }
}

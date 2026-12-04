import type {
  FetchedAttachment,
  YouTrackConnectionConfig,
  YouTrackGateway,
} from "./gateway";
import {
  buildIssueUrl,
  decodeMentionItemId,
  decodeWireMentionItemId,
  encodeMentionItemId,
  extractIssueIdFromBranch,
  extractIssueUrlsFromText,
  formatError,
  formatMentionContext,
  getEffectiveProjectCodes,
  makeIssueKey,
  normalizeBaseUrl,
  normalizeIssueId,
  normalizeProjectShortNames,
  parseIssueUrl,
  resolveBbProjectForIssue,
  resolveThreadScope,
  slugifyInstanceId,
} from "./resolver";
import type {
  IssueGetResult,
  IssuePreview,
  IssuesSearchResult,
  IssueSummaryResult,
  PluginState,
  ThreadScopeResult,
} from "./rpc-contract";
import type { StoredInstanceRow, YouTrackStore } from "./store";
import {
  buildDescriptionExcerpt,
  IssueSummaryService,
  type SummaryRunner,
  type SummarySettingsPatch,
} from "./summary";
import type { TokenStore } from "./token-store";
import type {
  BbProjectSummary,
  LinkedThreadSummary,
  ProjectMapping,
  SavedFilter,
  SummarySettings,
  ThreadBinding,
  ThreadIssueLink,
  YouTrackInstanceView,
  YouTrackIssueDetail,
  YouTrackIssueSummary,
} from "./types";

const CACHE_TTL_MS = 5 * 60 * 1000;
const MENTION_SEARCH_TIMEOUT_MS = 1600;

export type WorkspaceErrorCode = "not_found" | "invalid";

export class WorkspaceError extends Error {
  readonly code: WorkspaceErrorCode;

  constructor(code: WorkspaceErrorCode, message: string) {
    super(message);
    this.name = "WorkspaceError";
    this.code = code;
  }
}

export interface YouTrackHost {
  listBbProjects(): Promise<BbProjectSummary[]>;
  getThreadProjectId(threadId: string): Promise<string | null>;
  listThreadsByIds(
    threadIds: readonly string[],
  ): Promise<Array<{ id: string; title: string; projectId: string | null; status: string }>>;
  notifyChange(reason: string, tags?: readonly string[]): void;
  logWarn(message: string): void;
}

export interface YouTrackWorkspaceDeps {
  pluginId: string;
  store: YouTrackStore;
  tokens: TokenStore;
  gateway: YouTrackGateway;
  summaryRunner: SummaryRunner;
  host: YouTrackHost;
}

export interface SaveInstanceInput {
  id?: string;
  name: string;
  baseUrl: string;
  token?: string;
  isDefault?: boolean;
  mapUnmappedProjects?: boolean;
  testConnection?: boolean;
  reason?: string;
}

export interface SaveInstanceResult {
  instance: YouTrackInstanceView;
  tested: boolean;
  check: { ok: boolean; error: string | null } | null;
  error: string | null;
  mappedProjectsCount: number;
}

export interface MentionSearchItem {
  id: string;
  title: string;
  subtitle: string;
  icon: string;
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
      const resource = (
        m.resource && typeof m.resource === "object" ? m.resource : m
      ) as Record<string, unknown>;
      if (resource.kind !== "plugin") continue;
      if (typeof resource.pluginId === "string" && resource.pluginId !== pluginId) continue;
      const rawId =
        typeof resource.itemId === "string"
          ? resource.itemId
          : typeof resource.id === "string"
            ? resource.id
            : null;
      if (!rawId) continue;
      const decoded = decodeWireMentionItemId(rawId);
      if (!decoded) continue;
      const key = makeIssueKey(decoded.instanceId, decoded.issueId);
      if (!seen.has(key)) {
        seen.add(key);
        found.push(decoded);
      }
    }
  }

  return found;
}

export class YouTrackWorkspace {
  readonly pluginId: string;
  private readonly store: YouTrackStore;
  private readonly tokens: TokenStore;
  private readonly gateway: YouTrackGateway;
  private readonly host: YouTrackHost;
  private readonly summaryService: IssueSummaryService;
  private disposed = false;

  constructor(deps: YouTrackWorkspaceDeps) {
    this.pluginId = deps.pluginId;
    this.store = deps.store;
    this.tokens = deps.tokens;
    this.gateway = deps.gateway;
    this.host = deps.host;
    this.summaryService = new IssueSummaryService({
      store: deps.store,
      runner: deps.summaryRunner,
      fetchIssueDetail: (instanceId, issueId, options) =>
        this.fetchAndCacheIssueDetail(instanceId, issueId, options),
      onSummaryGenerated: (instanceId, issueId) => {
        this.notify("issue-summary-generated", [
          `issue:${instanceId}:${issueId}`,
          `summary:${instanceId}:${issueId}`,
        ]);
      },
      onBackgroundError: (instanceId, issueId, cause) => {
        this.host.logWarn(
          `Background YouTrack summary failed for ${instanceId}/${issueId}: ${formatError(cause)}`,
        );
      },
    });
  }

  async buildState(): Promise<PluginState> {
    const [tokenMap, projects] = await Promise.all([
      this.tokens.readAll(),
      this.host.listBbProjects(),
    ]);
    return {
      instances: this.store.listInstanceViews((id) => Boolean(tokenMap[id])),
      projects,
      mappings: this.store.listProjectMappings(),
      savedFilters: this.store.listSavedFilters(),
      summarySettings: this.summaryService.getSettings(),
      startThreadSettings: this.store.getStartThreadSettings(),
    };
  }

  getStartThreadSettings() {
    return this.store.getStartThreadSettings();
  }

  updateStartThreadSettings(promptTemplate: string | null, reason = "start-thread-settings-updated") {
    const settings = this.store.setStartThreadSettings(promptTemplate);
    this.notify(reason, ["state"]);
    return settings;
  }

  async listInstanceViews(): Promise<YouTrackInstanceView[]> {
    const tokenMap = await this.tokens.readAll();
    return this.store.listInstanceViews((id) => Boolean(tokenMap[id]));
  }

  async getInstanceView(instanceId: string): Promise<YouTrackInstanceView | null> {
    const views = await this.listInstanceViews();
    return views.find((view) => view.id === instanceId) ?? null;
  }

  countLinks(): number {
    return this.store.countLinks();
  }

  hasProjectMapping(projectId: string): boolean {
    return this.store.getProjectMapping(projectId) !== null;
  }

  async saveInstance(
    input: SaveInstanceInput,
    signal?: AbortSignal,
  ): Promise<SaveInstanceResult> {
    let baseUrl: string;
    let id: string;
    try {
      baseUrl = normalizeBaseUrl(input.baseUrl);
      id = input.id ? slugifyInstanceId(input.id) : slugifyInstanceId(input.name);
    } catch (cause) {
      throw new WorkspaceError("invalid", formatError(cause));
    }

    const name = input.name.trim();
    if (!name) {
      throw new WorkspaceError("invalid", "Instance name cannot be empty.");
    }

    const existing = this.store.getInstance(id);
    this.store.upsertInstance({
      id,
      name,
      baseUrl,
      isDefault: input.isDefault ?? existing?.isDefault ?? false,
    });

    if (typeof input.token === "string" && input.token.trim().length > 0) {
      await this.tokens.set(id, input.token.trim());
    }

    let tested = false;
    let check: { ok: boolean; error: string | null } | null = null;
    if (input.testConnection) {
      tested = true;
      check = await this.testInstanceConnection(id, signal);
    }

    let mappedProjectsCount = 0;
    if (input.mapUnmappedProjects) {
      const bulk = await this.bulkAssignProjectMappings({
        instanceId: id,
        onlyUnmapped: true,
      });
      mappedProjectsCount = bulk.assigned.length;
    }

    this.notify(input.reason ?? "instance-saved", ["state"]);
    const view = await this.getInstanceView(id);
    return {
      instance: view!,
      tested,
      check,
      error: check?.error ?? null,
      mappedProjectsCount,
    };
  }

  async deleteInstance(instanceId: string, reason = "instance-deleted"): Promise<{ deleted: boolean }> {
    const deleted = this.store.deleteInstance(instanceId);
    await this.tokens.delete(instanceId);
    if (deleted) {
      this.notify(reason, ["state"]);
    }
    return { deleted };
  }

  async testInstance(
    instanceId: string,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; instance: YouTrackInstanceView; error: string | null }> {
    this.requireInstance(instanceId);
    const check = await this.testInstanceConnection(instanceId, signal);
    this.notify("instance-tested", ["state"]);
    const view = await this.getInstanceView(instanceId);
    return {
      ok: check.ok,
      instance: view!,
      error: check.error,
    };
  }

  setProjectMapping(args: {
    bbProjectId: string;
    instanceId: string | null;
    projectShortNames?: readonly string[];
    reason?: string;
  }): { mapping: ProjectMapping | null; existed: boolean } {
    if (args.instanceId !== null) {
      this.requireInstance(args.instanceId);
    }
    const normalizedCodes = this.parseProjectCodes(args.projectShortNames ?? []);
    const existed = this.store.getProjectMapping(args.bbProjectId) !== null;
    const mapping = this.store.setProjectMapping(args.bbProjectId, args.instanceId, normalizedCodes);
    if (args.instanceId !== null || existed) {
      this.notify(args.reason ?? "project-mapping-updated", ["state"]);
    }
    return { mapping, existed };
  }

  async bulkAssignProjectMappings(args: {
    instanceId: string;
    onlyUnmapped?: boolean;
    excludeProjectIds?: readonly string[];
  }): Promise<{ instanceId: string; assigned: string[]; skipped: string[] }> {
    this.requireInstance(args.instanceId);
    const onlyUnmapped = args.onlyUnmapped ?? true;
    const excluded = new Set(args.excludeProjectIds ?? []);
    const projects = await this.host.listBbProjects();
    const assigned: string[] = [];
    const skipped: string[] = [];

    for (const project of projects) {
      if (excluded.has(project.id)) {
        skipped.push(project.id);
        continue;
      }
      if (onlyUnmapped && this.store.getProjectMapping(project.id) !== null) {
        skipped.push(project.id);
        continue;
      }
      this.store.setProjectMapping(project.id, args.instanceId, []);
      assigned.push(project.id);
    }

    if (assigned.length > 0) {
      this.notify("project-mapping-bulk-assigned", ["state"]);
    }

    return {
      instanceId: args.instanceId,
      assigned,
      skipped,
    };
  }

  saveFilter(args: {
    id?: string;
    name: string;
    query: string;
    instanceId?: string | null;
  }): { filter: SavedFilter } {
    const trimmedName = args.name.trim();
    if (!trimmedName) {
      throw new WorkspaceError("invalid", "Filter name cannot be empty.");
    }
    const resolvedInstanceId = args.instanceId ?? null;
    if (resolvedInstanceId !== null) {
      this.requireInstance(resolvedInstanceId);
    }
    const filter = this.store.saveFilter({
      id: args.id,
      name: trimmedName,
      query: args.query,
      instanceId: resolvedInstanceId,
    });
    this.notify("filter-saved", ["state"]);
    return { filter };
  }

  deleteFilter(id: string): { deleted: boolean } {
    const deleted = this.store.deleteSavedFilter(id);
    if (deleted) {
      this.notify("filter-deleted", ["state"]);
    }
    return { deleted };
  }

  async getThreadScope(
    threadId: string,
    providedProjectId?: string | null,
  ): Promise<ThreadScopeResult> {
    const resolvedProjectId = await this.resolveThreadProjectId(threadId, providedProjectId);
    const scope = resolveThreadScope({
      threadId,
      projectId: resolvedProjectId,
      store: this.store,
    });
    const binding = this.store.getThreadBinding(threadId);
    const issues = this.store.listThreadIssues(threadId);
    return { projectId: resolvedProjectId, scope, binding, issues };
  }

  async setThreadBinding(args: {
    threadId: string;
    instanceId: string | null;
    projectShortNames?: readonly string[];
    projectId?: string | null;
    reason?: string;
  }): Promise<{ binding: ThreadBinding | null; scope: ThreadScopeResult["scope"] }> {
    if (args.instanceId !== null) {
      this.requireInstance(args.instanceId);
    }
    const normalizedCodes = this.parseProjectCodes(args.projectShortNames ?? []);
    const binding = this.store.setThreadBinding(args.threadId, args.instanceId, normalizedCodes);
    const projectId = await this.resolveThreadProjectId(args.threadId, args.projectId);
    const scope = resolveThreadScope({
      threadId: args.threadId,
      projectId,
      store: this.store,
    });
    this.notify(args.reason ?? "thread-binding-updated", ["state", `thread:${args.threadId}`]);
    return { binding, scope };
  }

  async attachIssue(args: {
    threadId: string;
    instanceId?: string;
    issueRef: string;
    makePrimary?: boolean;
    source?: string;
    projectId?: string | null;
    reason?: string;
  }): Promise<{ created: boolean; link: ThreadIssueLink; issues: ThreadIssueLink[] }> {
    const projectId = await this.resolveThreadProjectId(args.threadId, args.projectId);
    const resolved = await this.resolveIssueReference({
      issueRef: args.issueRef,
      explicitInstanceId: args.instanceId,
      threadId: args.threadId,
      projectId,
    });

    const { created, link } = this.store.attachIssue({
      threadId: args.threadId,
      instanceId: resolved.instanceId,
      issueId: resolved.issueId,
      makePrimary: args.makePrimary,
      source: args.source ?? "manual",
    });

    this.notify(args.reason ?? "thread-issue-attached", [
      "state",
      `thread:${args.threadId}`,
      `issue:${resolved.instanceId}:${resolved.issueId}`,
    ]);
    this.warmIssueCacheInBackground(resolved.instanceId, resolved.issueId);

    return {
      created,
      link,
      issues: this.store.listThreadIssues(args.threadId),
    };
  }

  detachIssue(args: {
    threadId: string;
    instanceId: string;
    issueId: string;
    reason?: string;
  }): { removed: boolean; issues: ThreadIssueLink[] } {
    const normalized = normalizeIssueId(args.issueId) ?? args.issueId;
    const removed = this.store.detachIssue({
      threadId: args.threadId,
      instanceId: args.instanceId,
      issueId: normalized,
    });
    if (removed) {
      this.notify(args.reason ?? "thread-issue-detached", [
        "state",
        `thread:${args.threadId}`,
        `issue:${args.instanceId}:${normalized}`,
      ]);
    }
    return {
      removed,
      issues: this.store.listThreadIssues(args.threadId),
    };
  }

  detachIssueByRef(args: {
    threadId: string;
    issueRef: string;
    explicitInstanceId?: string;
    reason?: string;
  }): { instanceId: string | null; issueId: string; removed: boolean } {
    const existing = this.store.listThreadIssues(args.threadId);
    const instances = this.store.listInstances();
    const fromUrl = parseIssueUrl(args.issueRef, instances);
    const targetIssueId = fromUrl?.issueId ?? normalizeIssueId(args.issueRef);
    if (!targetIssueId) {
      throw new WorkspaceError("invalid", `Invalid issue ID: ${args.issueRef}`);
    }

    const targetInstanceId =
      args.explicitInstanceId ??
      fromUrl?.instanceId ??
      existing.find((link) => link.issueId === targetIssueId)?.instanceId ??
      null;

    if (!targetInstanceId) {
      return { instanceId: null, issueId: targetIssueId, removed: false };
    }

    const { removed } = this.detachIssue({
      threadId: args.threadId,
      instanceId: targetInstanceId,
      issueId: targetIssueId,
      reason: args.reason,
    });
    return { instanceId: targetInstanceId, issueId: targetIssueId, removed };
  }

  setPrimaryIssue(args: {
    threadId: string;
    instanceId: string;
    issueId: string;
  }): { updated: boolean; issues: ThreadIssueLink[] } {
    const normalized = normalizeIssueId(args.issueId) ?? args.issueId;
    const updated = this.store.setPrimaryIssue({
      threadId: args.threadId,
      instanceId: args.instanceId,
      issueId: normalized,
    });
    if (updated) {
      this.notify("thread-issue-primary-changed", ["state", `thread:${args.threadId}`]);
    }
    return {
      updated,
      issues: this.store.listThreadIssues(args.threadId),
    };
  }

  listPrimaryIssuesForThreads(
    keys: readonly string[],
  ): Record<string, ThreadIssueLink | null> {
    return this.store.listPrimaryIssuesForThreads(keys);
  }

  async searchIssues(
    args: {
      instanceId?: string | null;
      query: string;
      top?: number;
      skip?: number;
    },
    signal?: AbortSignal,
  ): Promise<IssuesSearchResult> {
    const instances = args.instanceId
      ? [this.store.getInstance(args.instanceId)].filter(
          (row): row is StoredInstanceRow => row !== null,
        )
      : this.store.listInstances();

    const results: YouTrackIssueSummary[] = [];
    const errors: Array<{ instanceId: string; instanceName: string; error: string }> = [];

    await Promise.all(
      instances.map(async (inst) => {
        const config = await this.getConnectionConfig(inst.id);
        if (!config) {
          errors.push({
            instanceId: inst.id,
            instanceName: inst.name,
            error: "Permanent Token is not configured.",
          });
          return;
        }
        try {
          const items = await this.gateway.searchIssues(config, {
            query: args.query,
            top: args.top ?? 40,
            skip: args.skip ?? 0,
            signal,
          });
          for (const item of items) {
            this.store.upsertIssueSummary(item);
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
    return {
      issues: this.summaryService.enrichList(results),
      errors,
    };
  }

  async getIssue(
    args: { instanceId: string; issueId: string; refresh?: boolean },
    signal?: AbortSignal,
  ): Promise<IssueGetResult> {
    this.requireInstance(args.instanceId);
    const normalized = this.requireIssueId(args.issueId);
    const [{ detail, error }, linkedThreads] = await Promise.all([
      this.fetchAndCacheIssueDetail(args.instanceId, normalized, {
        refresh: args.refresh,
        signal,
      }),
      this.listLinkedThreadsForIssue(args.instanceId, normalized),
    ]);
    const suggestedBbProjectId = resolveBbProjectForIssue(args.instanceId, normalized, this.store);

    let enrichedIssue = detail;
    if (detail) {
      const aiSummary = this.summaryService.resolveForIssue(detail);
      if (aiSummary) {
        enrichedIssue = { ...detail, aiSummary };
      }
    }

    return {
      issue: enrichedIssue,
      linkedThreads,
      suggestedBbProjectId,
      error,
    };
  }

  async getIssuePreview(
    args: { instanceId: string; issueId: string },
    signal?: AbortSignal,
  ): Promise<IssuePreview> {
    const inst = this.requireInstance(args.instanceId);
    const normalized = this.requireIssueId(args.issueId);
    const fallbackUrl = buildIssueUrl(inst.baseUrl, normalized);
    const cached = this.store.getCachedIssue(args.instanceId, normalized);

    if (cached && cached.detail && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      const { aiSummary, summaryEnabled, summaryPending } =
        this.summaryService.resolveForPreview({
          instanceId: args.instanceId,
          issueId: normalized,
          detail: cached.detail,
          updatedAt: cached.detail.updatedAt,
        });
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
        aiSummary,
        descriptionExcerpt: buildDescriptionExcerpt(cached.detail.description),
        summaryEnabled,
        summaryPending,
      };
    }

    const { detail } = await this.fetchAndCacheIssueDetail(args.instanceId, normalized, {
      refresh: false,
      signal,
    });
    if (!detail) {
      const settings = this.summaryService.getSettings();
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
        descriptionExcerpt: null,
        summaryEnabled: Boolean(settings.enabled && settings.providerId && settings.model),
        summaryPending: false,
      };
    }

    const { aiSummary, summaryEnabled, summaryPending } =
      this.summaryService.resolveForPreview({
        instanceId: args.instanceId,
        issueId: detail.id,
        detail,
        updatedAt: detail.updatedAt,
      });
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
      aiSummary,
      descriptionExcerpt: buildDescriptionExcerpt(detail.description),
      summaryEnabled,
      summaryPending,
    };
  }

  prefetchIssues(args: { instanceId: string; issueIds: readonly string[] }): { queued: number } {
    if (this.disposed) return { queued: 0 };
    const inst = this.store.getInstance(args.instanceId);
    if (!inst) return { queued: 0 };

    const seen = new Set<string>();
    let queued = 0;
    for (const rawId of args.issueIds) {
      const normalized = normalizeIssueId(rawId);
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      this.warmIssueCacheInBackground(inst.id, normalized);
      queued += 1;
      if (queued >= 20) break;
    }
    return { queued };
  }

  getSummarySettings(): SummarySettings {
    return this.summaryService.getSettings();
  }

  updateSummarySettings(
    patch: SummarySettingsPatch & { autoEnableIfConfigured?: boolean; reason?: string },
  ): SummarySettings {
    const { autoEnableIfConfigured, reason, ...settingsPatch } = patch;
    const effectivePatch: SummarySettingsPatch = { ...settingsPatch };

    if (autoEnableIfConfigured && effectivePatch.enabled === undefined) {
      const current = this.summaryService.getSettings();
      const nextProvider =
        effectivePatch.providerId !== undefined ? effectivePatch.providerId : current.providerId;
      const nextModel =
        effectivePatch.model !== undefined ? effectivePatch.model : current.model;
      if (
        !current.enabled &&
        Boolean(nextProvider && nextModel) &&
        (effectivePatch.providerId !== undefined || effectivePatch.model !== undefined)
      ) {
        effectivePatch.enabled = true;
      }
    }

    const settings = this.summaryService.updateSettings(effectivePatch);
    this.notify(reason ?? "summary-settings-updated", ["state", "summary-settings"]);
    return settings;
  }

  async getIssueSummary(
    args: {
      instanceId: string;
      issueId: string;
      refresh?: boolean;
      generate?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<IssueSummaryResult> {
    this.requireInstance(args.instanceId);
    const normalized = this.requireIssueId(args.issueId);
    return this.summaryService.getOrGenerate({
      instanceId: args.instanceId,
      issueId: normalized,
      refresh: args.refresh,
      generate: args.generate,
      signal,
    });
  }

  async searchMentions(args: {
    query: string;
    projectId: string | null;
    threadId: string | null;
  }): Promise<MentionSearchItem[]> {
    const scope = resolveThreadScope({
      threadId: args.threadId,
      projectId: args.projectId,
      store: this.store,
    });
    const allInstances = this.store.listInstances();
    if (allInstances.length === 0) return [];

    const targetInstances = scope
      ? allInstances.filter((inst) => inst.id === scope.instanceId)
      : allInstances;
    const showInstanceBadge = !scope && allInstances.length > 1;

    const trimmed = args.query.trim();
    const normalizedAsId = normalizeIssueId(trimmed);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MENTION_SEARCH_TIMEOUT_MS);

    try {
      const settled = await Promise.all(
        targetInstances.map(async (inst) => {
          const config = await this.getConnectionConfig(inst.id);
          if (!config) {
            return this.store.searchCachedIssues([inst.id], trimmed, 8);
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
            const found = await this.gateway.searchIssues(config, {
              query: ytQuery,
              top: 10,
              signal: controller.signal,
            });
            for (const item of found) {
              this.store.upsertIssueSummary(item);
            }
            return found;
          } catch {
            return this.store.searchCachedIssues([inst.id], trimmed, 8);
          }
        }),
      );

      return settled
        .flat()
        .slice(0, 15)
        .map((issue) => {
          const parts: string[] = [];
          if (showInstanceBadge) parts.push(`[${issue.instanceName}]`);
          if (issue.state) parts.push(issue.state);
          if (issue.assignee) parts.push(issue.assignee);
          return {
            id: encodeMentionItemId(issue.instanceId, issue.id),
            title: `${issue.id} ${issue.summary}`,
            subtitle: parts.length > 0 ? parts.join(" · ") : issue.instanceName,
            icon: `${this.pluginId}/youtrack`,
          };
        });
    } finally {
      clearTimeout(timer);
    }
  }

  async resolveMention(itemId: string): Promise<{ context: string }> {
    const decoded = decodeMentionItemId(itemId);
    if (!decoded) {
      throw new WorkspaceError("invalid", `Invalid YouTrack mention item: ${itemId}`);
    }
    const { detail, error } = await this.fetchAndCacheIssueDetail(
      decoded.instanceId,
      decoded.issueId,
      { refresh: false },
    );
    if (!detail) {
      throw new WorkspaceError(
        "not_found",
        `Could not load YouTrack issue ${decoded.issueId}: ${error ?? "not found"}`,
      );
    }
    return { context: formatMentionContext(detail) };
  }

  autoAttachFromBranch(args: {
    threadId: string;
    projectId: string | null | undefined;
    branchName: string | null | undefined;
  }): boolean {
    const attached = this.tryAttachBranchIssue(args.threadId, args.projectId, args.branchName);
    if (!attached) return false;
    this.notify("auto-attach-branch", ["state", `thread:${args.threadId}`]);
    return true;
  }

  autoAttachFromMessage(args: {
    threadId: string;
    projectId?: string | null;
    branchName?: string | null;
    blocks: readonly unknown[];
    text: string;
  }): boolean {
    const instances = this.store.listInstances();
    if (instances.length === 0) return false;

    let attachedAny = false;

    for (const ref of extractMentionedYouTrackIds(args.blocks, this.pluginId)) {
      if (!this.store.getInstance(ref.instanceId)) continue;
      const { created } = this.store.attachIssue({
        threadId: args.threadId,
        instanceId: ref.instanceId,
        issueId: ref.issueId,
        source: "mention",
      });
      if (created) {
        attachedAny = true;
        this.warmIssueCacheInBackground(ref.instanceId, ref.issueId);
      }
    }

    for (const ref of extractIssueUrlsFromText(args.text, instances)) {
      const { created } = this.store.attachIssue({
        threadId: args.threadId,
        instanceId: ref.instanceId,
        issueId: ref.issueId,
        source: "url",
      });
      if (created) {
        attachedAny = true;
        this.warmIssueCacheInBackground(ref.instanceId, ref.issueId);
      }
    }

    if (this.tryAttachBranchIssue(args.threadId, args.projectId, args.branchName)) {
      attachedAny = true;
    }

    if (attachedAny) {
      this.notify("auto-attach-dispatch", ["state", `thread:${args.threadId}`]);
    }
    return attachedAny;
  }

  async fetchAttachment(
    instanceId: string,
    rawPath: string,
    signal?: AbortSignal,
  ): Promise<FetchedAttachment> {
    if (!instanceId || !rawPath) {
      throw new WorkspaceError("invalid", "Missing instanceId or path query parameter.");
    }
    const config = await this.getConnectionConfig(instanceId);
    if (!config) {
      throw new WorkspaceError(
        "not_found",
        "YouTrack instance not found or token not configured.",
      );
    }
    return this.gateway.fetchAttachment(config, rawPath, signal);
  }

  async resolveIssueReference(args: {
    issueRef: string;
    explicitInstanceId?: string;
    threadId?: string | null;
    projectId?: string | null;
  }): Promise<{ instanceId: string; issueId: string }> {
    const instances = this.store.listInstances();
    const trimmed = args.issueRef.trim();

    const fromUrl = parseIssueUrl(trimmed, instances);
    if (fromUrl) {
      if (args.explicitInstanceId && args.explicitInstanceId !== fromUrl.instanceId) {
        throw new WorkspaceError(
          "invalid",
          `Issue URL belongs to instance "${fromUrl.instanceId}", not "${args.explicitInstanceId}".`,
        );
      }
      return { instanceId: fromUrl.instanceId, issueId: fromUrl.issueId };
    }

    const normalizedId = normalizeIssueId(trimmed);
    if (!normalizedId) {
      throw new WorkspaceError(
        "invalid",
        `Invalid issue reference ${JSON.stringify(trimmed)}. Pass an issue ID like DEV-123 or a full URL of a configured YouTrack instance.`,
      );
    }

    if (args.explicitInstanceId) {
      const inst = this.store.getInstance(args.explicitInstanceId);
      if (!inst) {
        throw new WorkspaceError("not_found", `Unknown YouTrack instance: ${args.explicitInstanceId}`);
      }
      return { instanceId: inst.id, issueId: normalizedId };
    }

    const projectId = args.threadId
      ? await this.resolveThreadProjectId(args.threadId, args.projectId)
      : (args.projectId ?? null);
    const scope = resolveThreadScope({
      threadId: args.threadId ?? null,
      projectId,
      store: this.store,
    });
    if (scope) {
      return { instanceId: scope.instanceId, issueId: normalizedId };
    }

    throw new WorkspaceError(
      "invalid",
      `Cannot determine YouTrack instance for ${normalizedId} without a project mapping or thread binding. Pass --instance <id>, bind the thread first, or provide the full YouTrack issue URL.`,
    );
  }

  async listLinkedThreadsForIssue(
    instanceId: string,
    issueId: string,
  ): Promise<LinkedThreadSummary[]> {
    const links = this.store.listIssueThreadLinks(instanceId, issueId);
    if (links.length === 0) return [];
    const threadMap = new Map<
      string,
      { title: string; projectId: string | null; status: string }
    >();
    try {
      const threads = await this.host.listThreadsByIds(links.map((link) => link.threadId));
      for (const thread of threads) {
        threadMap.set(thread.id, {
          title: thread.title || thread.id,
          projectId: thread.projectId ?? null,
          status: thread.status,
        });
      }
    } catch {
      // Return stored links even when host thread metadata cannot be loaded.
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

  deleteThreadState(threadId: string): void {
    this.store.deleteThreadState(threadId);
    this.notify("thread-deleted", ["state", `thread:${threadId}`]);
  }

  dispose(): void {
    this.disposed = true;
    this.summaryService.dispose();
  }

  private notify(reason: string, tags: readonly string[] = ["state"]): void {
    if (this.disposed) return;
    this.host.notifyChange(reason, tags);
  }

  private requireInstance(instanceId: string): StoredInstanceRow {
    const inst = this.store.getInstance(instanceId);
    if (!inst) {
      throw new WorkspaceError("not_found", `YouTrack instance not found: ${instanceId}`);
    }
    return inst;
  }

  private requireIssueId(issueId: string): string {
    const normalized = normalizeIssueId(issueId);
    if (!normalized) {
      throw new WorkspaceError("invalid", `Invalid issue ID: ${issueId}`);
    }
    return normalized;
  }

  private parseProjectCodes(codes: readonly string[]): string[] {
    try {
      return normalizeProjectShortNames(codes);
    } catch (cause) {
      throw new WorkspaceError("invalid", formatError(cause));
    }
  }

  private async resolveThreadProjectId(
    threadId: string,
    providedProjectId?: string | null,
  ): Promise<string | null> {
    if (providedProjectId !== undefined) return providedProjectId;
    try {
      return await this.host.getThreadProjectId(threadId);
    } catch {
      return null;
    }
  }

  private async getConnectionConfig(
    instanceId: string,
  ): Promise<YouTrackConnectionConfig | null> {
    const inst = this.store.getInstance(instanceId);
    if (!inst) return null;
    const token = await this.tokens.get(instanceId);
    if (!token) return null;
    return {
      instanceId: inst.id,
      instanceName: inst.name,
      baseUrl: inst.baseUrl,
      token,
      pluginId: this.pluginId,
    };
  }

  private async testInstanceConnection(
    instanceId: string,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; error: string | null }> {
    const config = await this.getConnectionConfig(instanceId);
    if (!config) {
      const msg = "Instance has no Permanent Token configured.";
      this.store.recordConnectionCheck(instanceId, { ok: false, error: msg });
      return { ok: false, error: msg };
    }

    try {
      const [user, projects] = await Promise.all([
        this.gateway.me(config, signal),
        this.gateway.listProjects(config, signal),
      ]);
      this.store.recordConnectionCheck(instanceId, {
        ok: true,
        login: user.login,
        name: user.name,
      });
      this.store.replaceInstanceProjects(instanceId, projects);
      return { ok: true, error: null };
    } catch (cause) {
      const msg = formatError(cause);
      this.store.recordConnectionCheck(instanceId, { ok: false, error: msg });
      return { ok: false, error: msg };
    }
  }

  private async fetchAndCacheIssueDetail(
    instanceId: string,
    issueId: string,
    options?: { refresh?: boolean; signal?: AbortSignal },
  ): Promise<{ detail: YouTrackIssueDetail | null; error: string | null }> {
    const cached = this.store.getCachedIssue(instanceId, issueId);
    const isFresh =
      cached !== null &&
      cached.detail !== null &&
      Date.now() - cached.fetchedAt < CACHE_TTL_MS;

    if (!options?.refresh && isFresh && cached.detail) {
      return { detail: cached.detail, error: null };
    }

    const config = await this.getConnectionConfig(instanceId);
    if (!config) {
      return {
        detail: cached?.detail ?? null,
        error: cached?.detail ? null : "Instance token is not configured.",
      };
    }

    try {
      const detail = await this.gateway.getIssue(config, issueId, options?.signal);
      if (detail) {
        this.store.upsertIssueDetail(detail);
      }
      return { detail, error: null };
    } catch (cause) {
      if (cached?.detail) {
        return { detail: cached.detail, error: formatError(cause) };
      }
      return { detail: null, error: formatError(cause) };
    }
  }

  private warmIssueCacheInBackground(instanceId: string, issueId: string): void {
    if (this.disposed) return;
    void this.fetchAndCacheIssueDetail(instanceId, issueId, { refresh: false })
      .then(({ detail }) => {
        if (detail && !this.disposed) {
          this.notify("issue-cached", [`issue:${instanceId}:${issueId}`]);
          this.summaryService.triggerBackground(instanceId, detail.id);
        }
      })
      .catch(() => undefined);
  }

  private tryAttachBranchIssue(
    threadId: string,
    projectId: string | null | undefined,
    branchName: string | null | undefined,
  ): { instanceId: string; issueId: string } | null {
    if (!projectId || !branchName) return null;
    const mapping = this.store.getProjectMapping(projectId);
    if (!mapping) return null;
    const instance = this.store.getInstance(mapping.instanceId);
    if (!instance) return null;

    const allowedCodes = getEffectiveProjectCodes(
      this.store,
      instance.id,
      mapping.projectShortNames,
    );
    const issueId = extractIssueIdFromBranch(branchName, allowedCodes);
    if (!issueId) return null;

    const { created } = this.store.attachIssue({
      threadId,
      instanceId: instance.id,
      issueId,
      source: "branch",
    });
    if (!created) return null;

    this.warmIssueCacheInBackground(instance.id, issueId);
    return { instanceId: instance.id, issueId };
  }
}

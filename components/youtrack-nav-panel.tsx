import { useCallback, useEffect, useMemo, useState } from "react";
import {
  useBbNavigate,
  useRpc,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { IssueDetailView } from "@/components/issue-detail-view";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { useI18n, type MessageKey } from "@/lib/i18n";
import { usePluginStateQuery } from "@/lib/queries";
import { formatError } from "@/lib/resolver";
import type { IssuesSearchResult, rpcContract } from "@/lib/rpc-contract";
import type { SavedFilter, YouTrackIssueSummary } from "@/lib/types";

const DEFAULT_QUERY = "Assignee: me #Unresolved";

const QUICK_PRESETS: readonly { id: string; labelKey: MessageKey; query: string }[] = [
  { id: "mine", labelKey: "nav.preset.assignedToMe", query: DEFAULT_QUERY },
  { id: "created", labelKey: "nav.preset.reportedByMe", query: "by: me" },
  { id: "open", labelKey: "nav.preset.unresolved", query: "#Unresolved" },
];

function parseIssueSubPath(
  subPath: string,
): { instanceId: string; issueId: string } | null {
  const parts = subPath
    .split("/")
    .filter(Boolean)
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
  if (parts[0] === "issue" && parts[1] && parts[2]) {
    return { instanceId: parts[1], issueId: parts[2] };
  }
  return null;
}

export function YouTrackNavPanel({ subPath }: PluginNavPanelProps) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const { t } = useI18n();
  const {
    data: state,
    error: stateError,
    isLoading: stateLoading,
    refetch: refetchState,
  } = usePluginStateQuery();

  const [selectedInstance, setSelectedInstance] = useState<string>("all");
  const [viewMode, setViewMode] = useState<"list" | "board">("list");
  const [queryInput, setQueryInput] = useState<string>(DEFAULT_QUERY);
  const [activeQuery, setActiveQuery] = useState<string>(DEFAULT_QUERY);
  const [searchResult, setSearchResult] = useState<IssuesSearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [filterName, setFilterName] = useState("");
  const [filterQuery, setFilterQuery] = useState("");
  const [filterScope, setFilterScope] = useState<string>("all");
  const [savingFilter, setSavingFilter] = useState(false);

  const selectedIssue = useMemo(() => parseIssueSubPath(subPath), [subPath]);
  const hasInstances = (state?.instances.length ?? 0) > 0;

  const runSearch = useCallback(
    async (instanceFilter: string, query: string) => {
      setLoading(true);
      setError(null);
      try {
        const res = await rpc.call("issues_search", {
          instanceId: instanceFilter === "all" ? null : instanceFilter,
          query,
          top: 60,
        });
        setSearchResult(res);
      } catch (cause) {
        setError(formatError(cause));
      } finally {
        setLoading(false);
      }
    },
    [rpc],
  );

  // Depend on `hasInstances` instead of `state` so background state refreshes do not re-query YouTrack.
  useEffect(() => {
    if (!hasInstances || selectedIssue) return;
    void runSearch(selectedInstance, activeQuery);
  }, [hasInstances, selectedInstance, activeQuery, selectedIssue, runSearch]);

  const openIssue = useCallback(
    (instanceId: string, issueId: string) => {
      navigate.toPluginPanel("youtrack", {
        subPath: `issue/${instanceId}/${issueId}`,
      });
    },
    [navigate],
  );

  function openSaveFilterDialog() {
    setFilterName("");
    setFilterQuery(queryInput);
    setFilterScope(selectedInstance);
    setSaveDialogOpen(true);
  }

  async function handleSaveFilter(event: React.FormEvent) {
    event.preventDefault();
    const trimmedName = filterName.trim();
    if (!trimmedName) {
      toast.error(t("nav.filter.missingNameToast"));
      return;
    }
    setSavingFilter(true);
    try {
      await rpc.call("filter_save", {
        name: trimmedName,
        query: filterQuery.trim(),
        instanceId: filterScope === "all" ? null : filterScope,
      });
      toast.success(t("nav.filter.savedToast", { name: trimmedName }));
      setSaveDialogOpen(false);
      await refetchState();
    } catch (cause) {
      toast.error(formatError(cause));
    } finally {
      setSavingFilter(false);
    }
  }

  async function handleDeleteFilter(filter: SavedFilter) {
    try {
      await rpc.call("filter_delete", { id: filter.id });
      toast.success(t("nav.filter.deletedToast", { name: filter.name }));
      await refetchState();
    } catch (cause) {
      toast.error(formatError(cause));
    }
  }

  function applySavedFilter(filter: SavedFilter) {
    const nextInstance = filter.instanceId ?? "all";
    setSelectedInstance(nextInstance);
    setQueryInput(filter.query);
    setActiveQuery(filter.query);
  }

  const groupedByState = useMemo(() => {
    const groups = new Map<string, YouTrackIssueSummary[]>();
    const noStateLabel = t("nav.noState");
    for (const issue of searchResult?.issues ?? []) {
      const key = issue.state || noStateLabel;
      const list = groups.get(key) ?? [];
      list.push(issue);
      groups.set(key, list);
    }
    return Array.from(groups.entries());
  }, [searchResult, t]);

  if (selectedIssue) {
    return (
      <div className="h-full overflow-y-auto">
        <IssueDetailView
          instanceId={selectedIssue.instanceId}
          issueId={selectedIssue.issueId}
          onSelectIssue={openIssue}
          onBack={() => navigate.toPluginPanel("youtrack", { subPath: "" })}
        />
      </div>
    );
  }

  const instances = state?.instances ?? [];
  const savedFilters = state?.savedFilters ?? [];
  const instanceNameById = new Map(instances.map((inst) => [inst.id, inst.name]));
  const visibleError = error ?? (stateError ? formatError(stateError) : null);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="border-b border-border bg-card/40 px-4 py-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant={selectedInstance === "all" ? "default" : "outline"}
              onClick={() => setSelectedInstance("all")}
            >
              {t("nav.allCount", { count: instances.length })}
            </Button>
            {instances.map((inst) => (
              <Button
                key={inst.id}
                type="button"
                size="sm"
                variant={selectedInstance === inst.id ? "default" : "outline"}
                onClick={() => setSelectedInstance(inst.id)}
              >
                {inst.name}
              </Button>
            ))}
          </div>

          <div className="flex items-center gap-1 rounded-md border border-border p-0.5">
            <Button
              type="button"
              size="sm"
              variant={viewMode === "list" ? "secondary" : "ghost"}
              onClick={() => setViewMode("list")}
            >
              <Icon name="ListView" className="h-3.5 w-3.5" />
              {t("nav.list")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={viewMode === "board" ? "secondary" : "ghost"}
              onClick={() => setViewMode("board")}
            >
              <Icon name="Columns2" className="h-3.5 w-3.5" />
              {t("nav.board")}
            </Button>
          </div>
        </div>

        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (queryInput === activeQuery) {
              void runSearch(selectedInstance, queryInput);
            } else {
              setActiveQuery(queryInput);
            }
          }}
        >
          <div className="relative flex-1 min-w-[200px]">
            <Icon
              name="Search"
              className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-muted-foreground"
            />
            <Input
              type="search"
              value={queryInput}
              onChange={(event) => setQueryInput(event.target.value)}
              placeholder={t("nav.queryPlaceholder")}
              className="pl-8 text-xs font-mono"
            />
          </div>
          <Button type="submit" size="sm" disabled={loading || !hasInstances}>
            {t("common.search")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!hasInstances}
            onClick={openSaveFilterDialog}
          >
            <Icon name="Star" className="h-3.5 w-3.5" />
            {t("nav.saveFilter")}
          </Button>
        </form>

        <div className="flex flex-wrap items-center gap-1.5">
          {QUICK_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => {
                setQueryInput(preset.query);
                setActiveQuery(preset.query);
              }}
              className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${
                activeQuery === preset.query
                  ? "border-foreground bg-foreground text-background"
                  : "border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              {t(preset.labelKey)}
            </button>
          ))}

          {savedFilters.map((filter) => {
            const filterTarget = filter.instanceId ?? "all";
            const isActive =
              activeQuery === filter.query && selectedInstance === filterTarget;
            const scopeLabel = filter.instanceId
              ? instanceNameById.get(filter.instanceId) ?? filter.instanceId
              : null;
            return (
              <span
                key={filter.id}
                className={`inline-flex items-center gap-1 rounded-full border pl-2.5 pr-1 py-0.5 text-xs transition-colors ${
                  isActive
                    ? "border-foreground bg-foreground text-background"
                    : "border-border bg-card text-foreground hover:bg-accent"
                }`}
              >
                <button
                  type="button"
                  onClick={() => applySavedFilter(filter)}
                  title={`${filter.query || t("nav.filter.emptyQuery")} · ${scopeLabel ?? t("nav.filter.allInstances")}`}
                  className="inline-flex items-center gap-1"
                >
                  <span>{filter.name}</span>
                  {scopeLabel && (
                    <span className="text-[10px] opacity-75">({scopeLabel})</span>
                  )}
                </button>
                <button
                  type="button"
                  aria-label={t("nav.filter.deleteAriaLabel", { name: filter.name })}
                  onClick={() => void handleDeleteFilter(filter)}
                  className="rounded-full p-0.5 opacity-70 hover:opacity-100"
                >
                  <Icon name="X" className="h-3 w-3" />
                </button>
              </span>
            );
          })}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {stateLoading && !state ? (
          <p className="text-xs text-muted-foreground">{t("nav.loadingIssues")}</p>
        ) : !hasInstances ? (
          <div className="mx-auto max-w-md rounded-lg border border-border bg-card p-6 text-center space-y-2">
            <Icon name="youtrack/youtrack" className="mx-auto h-6 w-6 text-muted-foreground" />
            <h2 className="text-sm font-semibold">{t("nav.emptyInstancesTitle")}</h2>
            <p className="text-xs text-muted-foreground">
              {t("nav.emptyInstancesDescription")}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {visibleError && (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {visibleError}
              </div>
            )}

            {searchResult?.errors.map((err) => (
              <div
                key={err.instanceId}
                className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
              >
                <strong>{err.instanceName}:</strong> {err.error}
              </div>
            ))}

            {loading && !searchResult ? (
              <p className="text-xs text-muted-foreground">{t("nav.loadingIssues")}</p>
            ) : (searchResult?.issues.length ?? 0) === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">
                {t("nav.noMatches", { query: activeQuery || t("nav.emptyQueryShort") })}
              </p>
            ) : viewMode === "list" ? (
              <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                {searchResult!.issues.map((issue) => (
                  <li key={`${issue.instanceId}:${issue.id}`}>
                    <button
                      type="button"
                      onClick={() => openIssue(issue.instanceId, issue.id)}
                      className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-accent/50 transition-colors"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-primary">
                            {issue.id}
                          </span>
                          <span
                            className={`truncate text-sm font-medium ${
                              issue.resolved ? "line-through text-muted-foreground" : ""
                            }`}
                          >
                            {issue.summary}
                          </span>
                        </div>
                        {issue.aiSummary && (
                          <p className="line-clamp-2 text-xs text-muted-foreground">
                            {issue.aiSummary}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                          <span>{issue.instanceName}</span>
                          {issue.type && <span>· {issue.type}</span>}
                          {issue.priority && <span>· {issue.priority}</span>}
                          {issue.assignee && <span>· {issue.assignee}</span>}
                        </div>
                      </div>
                      {issue.state && (
                        <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-secondary-foreground">
                          {issue.state}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="flex gap-3 overflow-x-auto pb-2">
                {groupedByState.map(([stateName, items]) => (
                  <div
                    key={stateName}
                    className="flex w-72 shrink-0 flex-col rounded-lg border border-border bg-card/60"
                  >
                    <div className="flex items-center justify-between border-b border-border px-3 py-2">
                      <span className="text-xs font-semibold">{stateName}</span>
                      <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                        {items.length}
                      </span>
                    </div>
                    <div className="space-y-2 p-2">
                      {items.map((issue) => (
                        <button
                          key={`${issue.instanceId}:${issue.id}`}
                          type="button"
                          onClick={() => openIssue(issue.instanceId, issue.id)}
                          className="w-full rounded-md border border-border bg-card p-2.5 text-left hover:bg-accent/50 transition-colors space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-[11px] font-semibold text-primary">
                              {issue.id}
                            </span>
                            <span className="truncate text-[10px] text-muted-foreground">
                              {issue.instanceName}
                            </span>
                          </div>
                          <p className="line-clamp-2 text-xs font-medium leading-snug">
                            {issue.summary}
                          </p>
                          {issue.aiSummary && (
                            <p className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">
                              {issue.aiSummary}
                            </p>
                          )}
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                            {issue.type && <span>{issue.type}</span>}
                            {issue.assignee && <span>· {issue.assignee}</span>}
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <Dialog open={saveDialogOpen} onOpenChange={setSaveDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("nav.filter.dialogTitle")}</DialogTitle>
            <DialogDescription>{t("nav.filter.dialogDescription")}</DialogDescription>
          </DialogHeader>

          <form onSubmit={(event) => void handleSaveFilter(event)} className="space-y-3">
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">
                {t("nav.filter.nameLabel")}
              </label>
              <Input
                value={filterName}
                onChange={(event) => setFilterName(event.target.value)}
                placeholder={t("nav.filter.namePlaceholder")}
                required
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">
                {t("nav.filter.queryLabel")}
              </label>
              <Input
                value={filterQuery}
                onChange={(event) => setFilterQuery(event.target.value)}
                placeholder={t("nav.filter.queryPlaceholder")}
                className="font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">
                {t("nav.filter.scopeLabel")}
              </label>
              <select
                aria-label={t("nav.filter.scopeAriaLabel")}
                value={filterScope}
                onChange={(event) => setFilterScope(event.target.value)}
                className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="all">{t("nav.filter.allInstances")}</option>
                {instances.map((inst) => (
                  <option key={inst.id} value={inst.id}>
                    {inst.name}
                  </option>
                ))}
              </select>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setSaveDialogOpen(false)}
              >
                {t("common.cancel")}
              </Button>
              <Button type="submit" size="sm" disabled={savingFilter}>
                {t("common.save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

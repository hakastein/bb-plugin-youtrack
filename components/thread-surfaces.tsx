import { useCallback, useEffect, useState } from "react";
import {
  UrlLink,
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  experimental_useAppPanel,
  experimental_useRpcKeyedQuery,
  useBbContext,
  useBbNavigate,
  useRealtime,
  useRpc,
  type ExperimentalThreadActionTabProps,
  type ExperimentalThreadContextCardProps,
  type ExperimentalThreadHeaderRowProps,
  type ExperimentalThreadRowMetadataDataInput,
  type ExperimentalThreadRowMetadataProps,
  type PluginMessageDirectiveProps,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { IssueDetailView } from "@/components/issue-detail-view";
import { autolinkBridge } from "@/lib/autolink";
import {
  rpcContract,
  STATE_CHANGED_CHANNEL,
  type IssuePreview,
  type PluginState,
  type ThreadScopeResult,
} from "@/lib/rpc-contract";
import type { ThreadIssueLink } from "@/lib/types";

export const YOUTRACK_ISSUE_TAB = {
  id: "youtrack-issue",
  context: { kind: "thread" as const },
  availability: "action" as const,
};

function formatError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * App-wide invisible bridge that connects React hooks (RPC, navigation, active
 * route context) to the DOM autolink content script without polling.
 */
export function YouTrackAppOverlay() {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const { threadId } = useBbContext();

  useEffect(() => {
    autolinkBridge.setPreviewFetcher((instanceId, issueId) =>
      rpc.call("issue_preview", { instanceId, issueId }),
    );
    autolinkBridge.setExternalOpener((url) => navigate.openUrl(url));
    autolinkBridge.setFallbackNavigator((instanceId, issueId) =>
      navigate.toPluginPanel("youtrack", {
        subPath: `issue/${instanceId}/${issueId}`,
      }),
    );

    return () => {
      autolinkBridge.setPreviewFetcher(null);
      autolinkBridge.setExternalOpener(null);
      autolinkBridge.setFallbackNavigator(null);
    };
  }, [rpc, navigate]);

  useEffect(() => {
    if (!threadId) {
      autolinkBridge.setActiveScope(null);
    }
  }, [threadId]);

  return null;
}

/**
 * Batched sidebar row metadata badge (`DEV-123`) for each thread's primary
 * YouTrack issue.
 */
export function usePrimaryThreadIssues({
  threads,
}: ExperimentalThreadRowMetadataDataInput) {
  const keys = threads.map((t) => t.id);
  return experimental_useRpcKeyedQuery({
    contract: rpcContract,
    method: "threads_primary_issues",
    keys,
    enabled: keys.length > 0,
  }).data;
}

export function ThreadRowIssueBadge({
  thread,
  data,
}: ExperimentalThreadRowMetadataProps<
  Record<string, ThreadIssueLink | null> | undefined
>) {
  const primary = data?.[thread.id] ?? null;
  if (!primary) return null;

  return (
    <span
      className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium text-foreground"
      title={primary.summary ? `${primary.issueId}: ${primary.summary}` : primary.issueId}
    >
      <Icon name="youtrack/youtrack" className="h-3 w-3 shrink-0 text-muted-foreground" />
      <span>{primary.issueId}</span>
    </span>
  );
}

interface ThreadLinkDialogProps {
  threadId: string;
  scopeData: ThreadScopeResult | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
}

function ThreadLinkDialog({
  threadId,
  scopeData,
  open,
  onOpenChange,
  onChanged,
}: ThreadLinkDialogProps) {
  const rpc = useRpc<typeof rpcContract>();
  const [pluginState, setPluginState] = useState<PluginState | null>(null);
  const [issueRef, setIssueRef] = useState("");
  const [selectedInstanceId, setSelectedInstanceId] = useState("");
  const [bindInstanceId, setBindInstanceId] = useState("");
  const [bindCodes, setBindCodes] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    void rpc.call("state_get", null).then((s) => {
      setPluginState(s);
      setSelectedInstanceId(
        scopeData?.scope?.instanceId ?? s.instances[0]?.id ?? "",
      );
      setBindInstanceId(scopeData?.binding?.instanceId ?? "");
      setBindCodes(scopeData?.binding?.projectShortNames.join(", ") ?? "");
    });
  }, [open, rpc, scopeData]);

  async function handleAttach(event: React.FormEvent) {
    event.preventDefault();
    if (!issueRef.trim()) return;
    setBusy(true);
    try {
      await rpc.call("thread_issue_attach", {
        threadId,
        ...(selectedInstanceId ? { instanceId: selectedInstanceId } : {}),
        issueRef: issueRef.trim(),
      });
      setIssueRef("");
      toast.success("Задача привязана к треду");
      onChanged();
    } catch (cause) {
      toast.error(formatError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveBinding(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const codes = bindCodes
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean);
      await rpc.call("thread_binding_set", {
        threadId,
        instanceId: bindInstanceId || null,
        projectShortNames: bindInstanceId ? codes : [],
      });
      toast.success(
        bindInstanceId ? "Привязка треда сохранена" : "Привязка треда сброшена",
      );
      onChanged();
    } catch (cause) {
      toast.error(formatError(cause));
    } finally {
      setBusy(false);
    }
  }

  const instances = pluginState?.instances ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>YouTrack для этого треда</DialogTitle>
          <DialogDescription>
            Привяжите конкретную задачу (ID или URL) или задайте инстанс для автолинкификации.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <form onSubmit={(e) => void handleAttach(e)} className="space-y-2">
            <label className="text-xs font-semibold">Привязать задачу</label>
            <div className="flex flex-wrap gap-2">
              {instances.length > 0 && (
                <select
                  aria-label="Инстанс YouTrack"
                  value={selectedInstanceId}
                  onChange={(e) => setSelectedInstanceId(e.target.value)}
                  className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                >
                  {instances.map((inst) => (
                    <option key={inst.id} value={inst.id}>
                      {inst.name}
                    </option>
                  ))}
                </select>
              )}
              <Input
                value={issueRef}
                onChange={(e) => setIssueRef(e.target.value)}
                placeholder="DEV-123 или https://yt.../issue/DEV-123"
                className="flex-1 min-w-[180px] text-xs font-mono"
              />
              <Button type="submit" size="sm" disabled={busy || !issueRef.trim()}>
                Привязать
              </Button>
            </div>
          </form>

          {scopeData && scopeData.issues.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs font-semibold">Привязанные задачи</div>
              <ul className="divide-y divide-border rounded-md border border-border">
                {scopeData.issues.map((item) => (
                  <li
                    key={`${item.instanceId}:${item.issueId}`}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <span className="font-mono font-semibold">{item.issueId}</span>
                      <span className="truncate text-muted-foreground">
                        {item.summary ?? item.instanceName}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {!item.isPrimary && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={async () => {
                            await rpc.call("thread_issue_set_primary", {
                              threadId,
                              instanceId: item.instanceId,
                              issueId: item.issueId,
                            });
                            onChanged();
                          }}
                        >
                          Сделать основной
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={async () => {
                          await rpc.call("thread_issue_detach", {
                            threadId,
                            instanceId: item.instanceId,
                            issueId: item.issueId,
                          });
                          onChanged();
                        }}
                      >
                        <Icon name="X" className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <form
            onSubmit={(e) => void handleSaveBinding(e)}
            className="space-y-2 border-t border-border pt-3"
          >
            <label className="text-xs font-semibold">
              Явная привязка инстанса (для тредов без проекта)
            </label>
            <div className="flex flex-wrap gap-2">
              <select
                aria-label="Инстанс привязки треда"
                value={bindInstanceId}
                onChange={(e) => setBindInstanceId(e.target.value)}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="">По проекту / не задано</option>
                {instances.map((inst) => (
                  <option key={inst.id} value={inst.id}>
                    {inst.name}
                  </option>
                ))}
              </select>
              <Input
                value={bindCodes}
                disabled={!bindInstanceId}
                onChange={(e) => setBindCodes(e.target.value)}
                placeholder="Коды проектов (DEV, OPS)"
                className="flex-1 min-w-[140px] text-xs font-mono"
              />
              <Button type="submit" size="sm" variant="outline" disabled={busy}>
                Применить
              </Button>
            </div>
          </form>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Thread header row: publishes active thread's resolved YouTrack scope and
 * side-panel opener to the autolink content script, renders linked issue chips
 * with one-click side-tab open and detach, plus the attach/bind picker dialog.
 */
export function ThreadYouTrackHeaderRow({
  threadId,
  projectId,
}: ExperimentalThreadHeaderRowProps) {
  const rpc = useRpc<typeof rpcContract>();
  const panel = experimental_useAppPanel();
  const { threadId: activeRouteThreadId } = useBbContext();

  const [scopeData, setScopeData] = useState<ThreadScopeResult | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  const loadScope = useCallback(async () => {
    try {
      const next = await rpc.call("thread_scope_get", {
        threadId,
        projectId,
      });
      setScopeData(next);
    } catch {
      setScopeData(null);
    }
  }, [projectId, rpc, threadId]);

  useEffect(() => {
    void loadScope();
  }, [loadScope]);

  useRealtime(STATE_CHANGED_CHANNEL, () => {
    void loadScope();
  });

  const openIssueInPanel = useCallback(
    (instanceId: string, issueId: string) =>
      panel.openTab({
        tab: YOUTRACK_ISSUE_TAB,
        params: { instanceId, issueId },
        title: issueId,
      }),
    [panel],
  );

  useEffect(() => {
    const unregPanel = autolinkBridge.registerPanelOpener(threadId, openIssueInPanel);
    const unregPicker = autolinkBridge.registerPickerOpener(threadId, () =>
      setPickerOpen(true),
    );
    return () => {
      unregPanel();
      unregPicker();
    };
  }, [threadId, openIssueInPanel]);

  useEffect(() => {
    if (activeRouteThreadId && activeRouteThreadId !== threadId) return;
    const scope = scopeData?.scope;
    if (scope && scope.projectShortNames.length > 0) {
      autolinkBridge.setActiveScope({
        threadId,
        instanceId: scope.instanceId,
        baseUrl: scope.baseUrl,
        projectShortNames: scope.projectShortNames,
      });
    } else if (!activeRouteThreadId || activeRouteThreadId === threadId) {
      autolinkBridge.setActiveScope(null);
    }
  }, [activeRouteThreadId, scopeData, threadId]);

  const issues = scopeData?.issues ?? [];
  const hasBinding = Boolean(scopeData?.binding);
  const shouldShowBar = issues.length > 0 || hasBinding;

  return (
    <>
      {shouldShowBar && (
        <div
          data-bb-youtrack-ignore=""
          className="flex flex-wrap items-center gap-1.5 border-b border-border bg-card/40 px-3 py-1.5 text-xs"
        >
          <Icon name="youtrack/youtrack" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          {issues.map((issue) => (
            <span
              key={`${issue.instanceId}:${issue.issueId}`}
              className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5"
            >
              <button
                type="button"
                className="inline-flex items-center gap-1 hover:underline"
                onClick={() => openIssueInPanel(issue.instanceId, issue.issueId)}
                title={issue.summary ?? issue.issueId}
              >
                <span className="font-mono font-semibold text-primary">{issue.issueId}</span>
                {issue.state && (
                  <span className="text-[10px] text-muted-foreground">{issue.state}</span>
                )}
              </button>
              <button
                type="button"
                aria-label={`Отвязать ${issue.issueId}`}
                className="ml-0.5 text-muted-foreground hover:text-foreground"
                onClick={async () => {
                  await rpc.call("thread_issue_detach", {
                    threadId,
                    instanceId: issue.instanceId,
                    issueId: issue.issueId,
                  });
                  void loadScope();
                }}
              >
                <Icon name="X" className="h-3 w-3" />
              </button>
            </span>
          ))}
          {issues.length === 0 && scopeData?.scope && (
            <span className="text-[11px] text-muted-foreground">
              YouTrack: {scopeData.scope.instanceName}
            </span>
          )}
          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            className="inline-flex items-center gap-1 rounded-full border border-dashed border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Icon name="Plus" className="h-3 w-3" />
            Задача
          </button>
        </div>
      )}

      <ThreadLinkDialog
        threadId={threadId}
        scopeData={scopeData}
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        onChanged={() => void loadScope()}
      />
    </>
  );
}

/**
 * Thread context card row: shows linked primary issue (or quick "Link YouTrack"
 * action) inside BB's Thread Context Card.
 */
export function ThreadYouTrackContextCardRow({
  threadId,
  projectId,
}: ExperimentalThreadContextCardProps) {
  const rpc = useRpc<typeof rpcContract>();
  const panel = experimental_useAppPanel();
  const [scopeData, setScopeData] = useState<ThreadScopeResult | null>(null);

  const loadScope = useCallback(async () => {
    try {
      setScopeData(await rpc.call("thread_scope_get", { threadId, projectId }));
    } catch {
      setScopeData(null);
    }
  }, [projectId, rpc, threadId]);

  useEffect(() => {
    void loadScope();
  }, [loadScope]);

  useRealtime(STATE_CHANGED_CHANNEL, () => {
    void loadScope();
  });

  const primary = scopeData?.issues[0] ?? null;
  if (!primary && !scopeData?.scope) {
    return null;
  }

  if (primary) {
    return (
      <ThreadContextCardRow
        icon="youtrack/youtrack"
        label={primary.summary ? `${primary.issueId}: ${primary.summary}` : primary.issueId}
        trailing={
          scopeData && scopeData.issues.length > 1
            ? `+${scopeData.issues.length - 1}`
            : (primary.state ?? undefined)
        }
        onClick={() =>
          panel.openTab({
            tab: YOUTRACK_ISSUE_TAB,
            params: { instanceId: primary.instanceId, issueId: primary.issueId },
            title: primary.issueId,
          })
        }
      />
    );
  }

  return (
    <ThreadContextCardRow
      icon="youtrack/youtrack"
      label="Привязать задачу YouTrack"
      trailing={scopeData?.scope?.instanceName}
      onClick={() => autolinkBridge.openThreadPicker(threadId)}
    />
  );
}

/**
 * Thread side tab (`experimental_tab` with `context: { kind: "thread" }`)
 * showing the full read-only YouTrack issue details and switcher for all
 * issues linked to this thread.
 */
export function ThreadYouTrackTab({
  threadId,
  params,
}: ExperimentalThreadActionTabProps) {
  const rpc = useRpc<typeof rpcContract>();
  const [issues, setIssues] = useState<ThreadIssueLink[]>([]);
  const [active, setActive] = useState<{ instanceId: string; issueId: string } | null>(() => {
    if (
      params &&
      typeof params === "object" &&
      !Array.isArray(params) &&
      typeof params.instanceId === "string" &&
      typeof params.issueId === "string"
    ) {
      return { instanceId: params.instanceId, issueId: params.issueId };
    }
    return null;
  });

  useEffect(() => {
    if (
      params &&
      typeof params === "object" &&
      !Array.isArray(params) &&
      typeof params.instanceId === "string" &&
      typeof params.issueId === "string"
    ) {
      setActive({ instanceId: params.instanceId, issueId: params.issueId });
    }
  }, [params]);

  const loadIssues = useCallback(async () => {
    try {
      const res = await rpc.call("thread_scope_get", { threadId });
      setIssues(res.issues);
      if (!active && res.issues[0]) {
        setActive({
          instanceId: res.issues[0].instanceId,
          issueId: res.issues[0].issueId,
        });
      }
    } catch {
      // ignore
    }
  }, [active, rpc, threadId]);

  useEffect(() => {
    void loadIssues();
  }, [loadIssues]);

  useRealtime(STATE_CHANGED_CHANNEL, () => {
    void loadIssues();
  });

  if (!active) {
    return (
      <div className="space-y-3 p-4 text-xs text-muted-foreground">
        <p>К этому треду ещё не привязана ни одна задача YouTrack.</p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => autolinkBridge.openThreadPicker(threadId)}
        >
          <Icon name="Plus" className="h-3.5 w-3.5" />
          Привязать задачу
        </Button>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {issues.length > 1 && (
        <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-1.5">
          {issues.map((item) => {
            const isSelected =
              item.instanceId === active.instanceId && item.issueId === active.issueId;
            return (
              <button
                key={`${item.instanceId}:${item.issueId}`}
                type="button"
                onClick={() =>
                  setActive({ instanceId: item.instanceId, issueId: item.issueId })
                }
                className={`rounded px-2 py-0.5 font-mono text-[11px] ${
                  isSelected
                    ? "bg-foreground text-background font-semibold"
                    : "bg-muted text-muted-foreground hover:text-foreground"
                }`}
              >
                {item.issueId}
              </button>
            );
          })}
        </div>
      )}
      <div className="flex-1 overflow-y-auto">
        <IssueDetailView
          compact
          instanceId={active.instanceId}
          issueId={active.issueId}
          onSelectIssue={(nextInstanceId, nextIssueId) =>
            setActive({ instanceId: nextInstanceId, issueId: nextIssueId })
          }
        />
      </div>
    </div>
  );
}

/**
 * Bonus message directive `::youtrack{id="DEV-123"}` rendering a rich inline
 * issue card inside assistant messages.
 */
export function YouTrackDirectiveCard({
  attributes,
  source,
  message,
}: PluginMessageDirectiveProps) {
  const rpc = useRpc<typeof rpcContract>();
  const panel = experimental_useAppPanel();
  const navigate = useBbNavigate();

  const rawId = (attributes.id ?? attributes.key ?? "").trim();
  const explicitInstance = (attributes.instance ?? "").trim() || null;

  const [preview, setPreview] = useState<IssuePreview | null>(null);
  const [resolvedInstanceId, setResolvedInstanceId] = useState<string | null>(
    explicitInstance,
  );
  const [generatingSummary, setGeneratingSummary] = useState(false);
  const [failed, setFailed] = useState(false);

  const fetchCardPreview = useCallback(async () => {
    if (!/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(rawId)) {
      setFailed(true);
      return;
    }

    let targetInstance = explicitInstance;
    if (!targetInstance) {
      try {
        const scopeRes = await rpc.call("thread_scope_get", {
          threadId: message.threadId,
          projectId: message.projectId,
        });
        targetInstance = scopeRes.scope?.instanceId ?? null;
      } catch {
        targetInstance = null;
      }
    }
    if (!targetInstance) {
      setFailed(true);
      return;
    }
    setResolvedInstanceId(targetInstance);
    try {
      const res = await rpc.call("issue_preview", {
        instanceId: targetInstance,
        issueId: rawId,
      });
      setPreview(res);
    } catch {
      setFailed(true);
    }
  }, [explicitInstance, message.projectId, message.threadId, rawId, rpc]);

  useEffect(() => {
    void fetchCardPreview();
  }, [fetchCardPreview]);

  useRealtime(STATE_CHANGED_CHANNEL, () => {
    void fetchCardPreview();
  });

  async function handleGenerateSummary() {
    if (!resolvedInstanceId || generatingSummary) return;
    setGeneratingSummary(true);
    try {
      const res = await rpc.call("issue_summary_get", {
        instanceId: resolvedInstanceId,
        issueId: rawId,
        refresh: true,
        generate: true,
      });
      if (res.summary) {
        setPreview((prev) => (prev ? { ...prev, aiSummary: res.summary } : prev));
      }
    } catch {
      // ignore transient errors in compact inline card
    } finally {
      setGeneratingSummary(false);
    }
  }

  if (failed || !rawId) {
    return <code className="text-xs">{source}</code>;
  }

  return (
    <div
      data-bb-youtrack-ignore=""
      className="my-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs space-y-1.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left hover:underline"
          onClick={() => {
            if (!resolvedInstanceId) return;
            const opened = panel.openTab({
              tab: YOUTRACK_ISSUE_TAB,
              params: { instanceId: resolvedInstanceId, issueId: rawId },
              title: rawId,
            });
            if (!opened) {
              navigate.toPluginPanel("youtrack", {
                subPath: `issue/${resolvedInstanceId}/${rawId}`,
              });
            }
          }}
        >
          <Icon name="youtrack/youtrack" className="h-4 w-4 shrink-0 text-primary" />
          <span className="shrink-0 font-mono font-semibold text-primary">{rawId}</span>
          <span className="truncate font-medium">
            {preview?.summary ?? (attributes.title || "Загрузка…")}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-2">
          {preview?.state && (
            <span className="rounded-full bg-secondary px-2 py-0.5 text-[10px] font-medium">
              {preview.state}
            </span>
          )}
          {preview?.assignee && (
            <span className="text-[11px] text-muted-foreground">{preview.assignee}</span>
          )}
          {preview?.url && (
            <UrlLink
              href={preview.url}
              className="inline-flex items-center text-muted-foreground hover:text-foreground"
              aria-label={`Открыть ${rawId} в YouTrack`}
            >
              <Icon name="ExternalLink" className="h-3.5 w-3.5" />
            </UrlLink>
          )}
        </div>
      </div>

      {preview?.aiSummary ? (
        <p className="line-clamp-3 pl-6 text-[11px] leading-snug text-muted-foreground">
          {preview.aiSummary}
        </p>
      ) : preview?.summaryEnabled ? (
        <div className="pl-6">
          <button
            type="button"
            disabled={generatingSummary}
            onClick={() => void handleGenerateSummary()}
            className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-60"
          >
            <Icon name="AiContentGenerator01" className="h-3 w-3" />
            <span>{generatingSummary ? "Генерация саммари…" : "Саммари"}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

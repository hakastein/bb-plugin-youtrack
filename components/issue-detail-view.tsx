import { useCallback, useEffect, useState } from "react";
import {
  Markdown,
  UrlLink,
  experimental_saveFile,
  useBbNavigate,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { StartThreadDialog } from "@/components/start-thread-dialog";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { useI18n } from "@/lib/i18n";
import { useIssueQuery } from "@/lib/queries";
import { formatError } from "@/lib/resolver";
import type { IssueGetResult, IssueSummaryResult, rpcContract } from "@/lib/rpc-contract";

interface IssueDetailViewProps {
  instanceId: string;
  issueId: string;
  compact?: boolean;
  contextProjectId?: string | null;
  onSelectIssue?: (instanceId: string, issueId: string) => void;
  onBack?: () => void;
}

function formatTimestamp(ms: number | null): string {
  if (!ms) return "";
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return "";
  }
}

export function IssueDetailView({
  instanceId,
  issueId,
  compact = false,
  contextProjectId = null,
  onSelectIssue,
  onBack,
}: IssueDetailViewProps) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const { t } = useI18n();

  const issueKey = `${instanceId}::${issueId}`;
  const {
    data: queryData,
    error: queryError,
    isLoading,
  } = useIssueQuery(instanceId, issueId);

  const [refreshed, setRefreshed] = useState<{
    key: string;
    data: IssueGetResult | null;
    error: string | null;
  } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [startDialogOpen, setStartDialogOpen] = useState(false);

  const [summaryState, setSummaryState] = useState<IssueSummaryResult | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);

  useEffect(() => {
    setRefreshed(null);
  }, [queryData, issueKey]);

  const loadSummary = useCallback(
    async (options?: { refresh?: boolean; generate?: boolean }) => {
      const shouldGenerate = options?.generate ?? false;
      const shouldRefresh = options?.refresh ?? false;
      if (shouldGenerate || shouldRefresh) {
        setSummaryLoading(true);
      }
      try {
        const result = await rpc.call("issue_summary_get", {
          instanceId,
          issueId,
          refresh: shouldRefresh,
          generate: shouldGenerate || shouldRefresh,
        });
        setSummaryState(result);
        return result;
      } catch (cause) {
        setSummaryState((prev) => ({
          summary: prev?.summary ?? null,
          cached: prev?.cached ?? false,
          stale: prev?.stale ?? false,
          enabled: prev?.enabled ?? false,
          configured: prev?.configured ?? false,
          generatedAt: prev?.generatedAt ?? null,
          providerId: prev?.providerId ?? null,
          model: prev?.model ?? null,
          error: formatError(cause),
        }));
        return null;
      } finally {
        if (shouldGenerate || shouldRefresh) {
          setSummaryLoading(false);
        }
      }
    },
    [instanceId, issueId, rpc],
  );

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const result = await rpc.call("issue_get", {
        instanceId,
        issueId,
        refresh: true,
      });
      setRefreshed({ key: issueKey, data: result, error: result.error });
      void loadSummary({ generate: false });
    } catch (cause) {
      setRefreshed((prev) => ({
        key: issueKey,
        data: prev?.key === issueKey ? prev.data : (queryData ?? null),
        error: formatError(cause),
      }));
    } finally {
      setRefreshing(false);
    }
  }, [instanceId, issueId, issueKey, loadSummary, queryData, rpc]);

  useEffect(() => {
    let cancelled = false;
    setSummaryState(null);
    void loadSummary({ generate: false }).then((res) => {
      if (cancelled || !res) return;
      if (res.enabled && res.configured && (!res.summary || res.stale)) {
        void loadSummary({ generate: true });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [loadSummary]);

  const activeRefreshed = refreshed?.key === issueKey ? refreshed : null;
  const data = activeRefreshed?.data ?? queryData ?? null;
  const error =
    activeRefreshed?.error ??
    data?.error ??
    (queryError ? formatError(queryError) : null);

  if (isLoading && !data) {
    return (
      <div className="p-4 text-xs text-muted-foreground">
        {t("issue.loading", { id: issueId })}
      </div>
    );
  }

  const issue = data?.issue ?? null;
  if (!issue) {
    return (
      <div className="space-y-3 p-4">
        {onBack && (
          <Button type="button" variant="ghost" size="sm" onClick={onBack}>
            <Icon name="ArrowLeft" className="h-3.5 w-3.5" />
            {t("common.back")}
          </Button>
        )}
        <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
          {error
            ? t("issue.loadErrorReason", { id: issueId, error })
            : t("issue.loadError", { id: issueId })}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={refreshing}
          onClick={() => void handleRefresh()}
        >
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  return (
    <div className={compact ? "space-y-4 p-3" : "mx-auto w-full max-w-4xl space-y-5 p-4 md:p-5"}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {onBack && (
            <Button type="button" variant="ghost" size="sm" onClick={onBack}>
              <Icon name="ArrowLeft" className="h-3.5 w-3.5" />
              {t("issue.backToList")}
            </Button>
          )}
          <span className="rounded bg-muted px-2 py-0.5 font-mono text-xs font-semibold">
            {issue.id}
          </span>
          <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
            {issue.instanceName}
          </span>
          {issue.state && (
            <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-secondary-foreground">
              {issue.state}
            </span>
          )}
          {issue.resolved && (
            <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
              {t("issue.resolved")}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            title={t("issue.refreshTitle")}
          >
            <Icon name="RotateCcw" className="h-3.5 w-3.5" />
          </Button>
          <Button type="button" variant="outline" size="sm" asChild>
            <UrlLink href={issue.url}>
              <Icon name="ExternalLink" className="h-3.5 w-3.5" />
              {t("issue.openInYouTrack")}
            </UrlLink>
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            onClick={() => setStartDialogOpen(true)}
          >
            <Icon name="MessageSquarePlus" className="h-3.5 w-3.5" />
            {t("issue.startThread")}
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {t("issue.cachedNotice", { error })}
        </div>
      )}

      <h1
        className={
          compact
            ? "text-base font-semibold leading-snug"
            : "text-lg font-semibold leading-snug"
        }
      >
        {issue.summary}
      </h1>

      {(summaryState?.configured || summaryState?.summary || summaryLoading) && (
        <section className="rounded-lg border border-border bg-muted/30 p-3 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Icon name="AiContentGenerator01" className="h-3.5 w-3.5 text-primary" />
              <span>{t("issue.summary.title")}</span>
              {summaryState?.stale && !summaryLoading && (
                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                  {t("issue.summary.stale")}
                </span>
              )}
            </div>
            {summaryState?.configured && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={summaryLoading}
                onClick={() => void loadSummary({ refresh: true, generate: true })}
              >
                <Icon
                  name="RotateCcw"
                  className={`h-3 w-3 ${summaryLoading ? "animate-spin" : ""}`}
                />
                {summaryLoading
                  ? t("issue.summary.generating")
                  : summaryState.summary
                    ? t("issue.summary.refresh")
                    : t("issue.summary.generate")}
              </Button>
            )}
          </div>
          {summaryState?.summary ? (
            <p className="text-xs leading-relaxed text-foreground/90">{summaryState.summary}</p>
          ) : summaryLoading ? (
            <p className="text-xs text-muted-foreground">{t("issue.summary.generatingBody")}</p>
          ) : summaryState?.error ? (
            <p className="text-xs text-destructive">{summaryState.error}</p>
          ) : (
            <p className="text-xs text-muted-foreground">{t("issue.summary.empty")}</p>
          )}
          {summaryState?.summary && summaryState.error && (
            <p className="text-[11px] text-destructive">{summaryState.error}</p>
          )}
        </section>
      )}

      {issue.customFields.length > 0 && (
        <div className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-card p-3 sm:grid-cols-3">
          {issue.customFields
            .filter((f) => f.value !== null)
            .map((field) => (
              <div key={field.name} className="min-w-0">
                <div className="truncate text-[11px] text-muted-foreground">{field.name}</div>
                <div className="truncate text-xs font-medium">{field.value}</div>
              </div>
            ))}
          {issue.reporter && (
            <div className="min-w-0">
              <div className="truncate text-[11px] text-muted-foreground">
                {t("issue.reporter")}
              </div>
              <div className="truncate text-xs font-medium">{issue.reporter}</div>
            </div>
          )}
        </div>
      )}

      {issue.tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {issue.tags.map((tag) => (
            <span
              key={tag}
              className="rounded-full border border-border bg-muted/40 px-2 py-0.5 text-[11px]"
            >
              #{tag}
            </span>
          ))}
        </div>
      )}

      <section className="space-y-1.5">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t("issue.description")}
        </h2>
        <div className="rounded-lg border border-border bg-card p-3 text-sm">
          {issue.renderedDescription.trim() ? (
            <Markdown content={issue.renderedDescription} />
          ) : (
            <p className="text-xs text-muted-foreground">{t("issue.noDescription")}</p>
          )}
        </div>
      </section>

      {issue.attachments.length > 0 && (
        <section className="space-y-1.5">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {t("issue.attachments", { count: issue.attachments.length })}
          </h2>
          <div className="flex flex-wrap gap-2">
            {issue.attachments.map((att) => (
              <a
                key={att.id}
                href={att.proxyUrl}
                download={att.name}
                onClick={(event) => {
                  event.preventDefault();
                  void experimental_saveFile({ fileName: att.name, url: att.proxyUrl });
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs hover:bg-accent"
              >
                <Icon name="Paperclip" className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="max-w-[200px] truncate">{att.name}</span>
              </a>
            ))}
          </div>
        </section>
      )}

      {issue.links.length > 0 && (
        <section className="space-y-1.5">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {t("issue.links", { count: issue.links.length })}
          </h2>
          <ul className="divide-y divide-border rounded-lg border border-border bg-card">
            {issue.links.map((link, idx) => (
              <li
                key={`${link.linkType}-${link.issueId}-${idx}`}
                className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 text-[11px] text-muted-foreground">
                    {link.linkType}
                  </span>
                  {onSelectIssue ? (
                    <button
                      type="button"
                      className="shrink-0 font-mono font-semibold text-primary hover:underline"
                      onClick={() => onSelectIssue(issue.instanceId, link.issueId)}
                    >
                      {link.issueId}
                    </button>
                  ) : (
                    <UrlLink
                      href={link.url}
                      className="shrink-0 font-mono font-semibold text-primary hover:underline"
                    >
                      {link.issueId}
                    </UrlLink>
                  )}
                  <span
                    className={`truncate ${link.resolved ? "line-through text-muted-foreground" : ""}`}
                  >
                    {link.summary}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-1.5">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t("issue.linkedThreads", { count: data?.linkedThreads.length ?? 0 })}
        </h2>
        {!data || data.linkedThreads.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("issue.linkedThreadsEmpty")}</p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border bg-card">
            {data.linkedThreads.map((thread) => (
              <li
                key={thread.threadId}
                className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
              >
                <button
                  type="button"
                  className="flex min-w-0 items-center gap-2 text-left hover:underline"
                  onClick={() => navigate.toThread(thread.threadId)}
                >
                  <Icon
                    name="MessageSquare"
                    className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                  />
                  <span className="truncate font-medium">{thread.title}</span>
                </button>
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {thread.status}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {issue.comments.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {t("issue.comments", { count: issue.comments.length })}
          </h2>
          <div className="space-y-2">
            {issue.comments.map((comment) => (
              <div
                key={comment.id}
                className="rounded-lg border border-border bg-card p-3 text-xs"
              >
                <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span className="font-medium text-foreground">{comment.author}</span>
                  <span>{formatTimestamp(comment.createdAt)}</span>
                </div>
                <div className="text-sm">
                  <Markdown content={comment.text} />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <StartThreadDialog
        issue={issue}
        suggestedBbProjectId={data?.suggestedBbProjectId ?? null}
        contextProjectId={contextProjectId}
        open={startDialogOpen}
        onOpenChange={setStartDialogOpen}
      />
    </div>
  );
}

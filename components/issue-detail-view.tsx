import { useCallback, useEffect, useState } from "react";
import {
  Markdown,
  UrlLink,
  experimental_saveFile,
  useBbNavigate,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { StartThreadDialog } from "@/components/start-thread-dialog";
import {
  STATE_CHANGED_CHANNEL,
  type IssueGetResult,
  type IssueSummaryResult,
  type rpcContract,
} from "@/lib/rpc-contract";

interface IssueDetailViewProps {
  instanceId: string;
  issueId: string;
  compact?: boolean;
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
  onSelectIssue,
  onBack,
}: IssueDetailViewProps) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();

  const [data, setData] = useState<IssueGetResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [startDialogOpen, setStartDialogOpen] = useState(false);

  const [summaryState, setSummaryState] = useState<IssueSummaryResult | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);

  const load = useCallback(
    async (refresh = false) => {
      if (refresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      try {
        const result = await rpc.call("issue_get", {
          instanceId,
          issueId,
          refresh,
        });
        setData(result);
        setError(result.error);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [instanceId, issueId, rpc],
  );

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
          error: cause instanceof Error ? cause.message : String(cause),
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

  useEffect(() => {
    void load(false);
  }, [load]);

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

  useRealtime(STATE_CHANGED_CHANNEL, () => {
    void load(false);
    void loadSummary({ generate: false });
  });

  if (loading && !data) {
    return (
      <div className="p-4 text-xs text-muted-foreground">
        Загрузка {issueId}…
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
            Назад
          </Button>
        )}
        <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
          Не удалось загрузить задачу {issueId}
          {error ? `: ${error}` : "."}
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void load(true)}>
          Повторить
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
              К списку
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
              Resolved
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={refreshing}
            onClick={() => void load(true)}
            title="Обновить из YouTrack"
          >
            <Icon name="RotateCcw" className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            asChild
          >
            <UrlLink href={issue.url}>
              <Icon name="ExternalLink" className="h-3.5 w-3.5" />
              Открыть в YouTrack
            </UrlLink>
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            onClick={() => setStartDialogOpen(true)}
          >
            <Icon name="MessageSquarePlus" className="h-3.5 w-3.5" />
            Начать тред
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          Показана кэшированная версия ({error})
        </div>
      )}

      <h1 className={compact ? "text-base font-semibold leading-snug" : "text-lg font-semibold leading-snug"}>
        {issue.summary}
      </h1>

      {(summaryState?.configured || summaryState?.summary || summaryLoading) && (
        <section className="rounded-lg border border-border bg-muted/30 p-3 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Icon name="AiContentGenerator01" className="h-3.5 w-3.5 text-primary" />
              <span>Краткое саммари</span>
              {summaryState?.stale && !summaryLoading && (
                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                  устарело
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
                <Icon name="RotateCcw" className={`h-3 w-3 ${summaryLoading ? "animate-spin" : ""}`} />
                {summaryLoading
                  ? "Генерация…"
                  : summaryState.summary
                    ? "Обновить"
                    : "Сгенерировать"}
              </Button>
            )}
          </div>
          {summaryState?.summary ? (
            <p className="text-xs leading-relaxed text-foreground/90">{summaryState.summary}</p>
          ) : summaryLoading ? (
            <p className="text-xs text-muted-foreground">Генерируется краткое саммари…</p>
          ) : summaryState?.error ? (
            <p className="text-xs text-destructive">{summaryState.error}</p>
          ) : (
            <p className="text-xs text-muted-foreground">
              Саммари ещё не сгенерировано. Нажмите «Сгенерировать».
            </p>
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
              <div className="truncate text-[11px] text-muted-foreground">Reporter</div>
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
          Описание
        </h2>
        <div className="rounded-lg border border-border bg-card p-3 text-sm">
          {issue.renderedDescription.trim() ? (
            <Markdown content={issue.renderedDescription} />
          ) : (
            <p className="text-xs text-muted-foreground">Описание отсутствует.</p>
          )}
        </div>
      </section>

      {issue.attachments.length > 0 && (
        <section className="space-y-1.5">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Вложения ({issue.attachments.length})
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
            Связи и подзадачи ({issue.links.length})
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
                  <span className={`truncate ${link.resolved ? "line-through text-muted-foreground" : ""}`}>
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
          Связанные треды BB ({data?.linkedThreads.length ?? 0})
        </h2>
        {!data || data.linkedThreads.length === 0 ? (
          <p className="text-xs text-muted-foreground">Связанных тредов пока нет.</p>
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
                  <Icon name="MessageSquare" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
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
            Комментарии ({issue.comments.length})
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
        open={startDialogOpen}
        onOpenChange={setStartDialogOpen}
      />
    </div>
  );
}

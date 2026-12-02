import { useEffect, useState } from "react";
import {
  UrlLink,
  experimental_useAppPanel,
  useBbNavigate,
  useRpc,
  type PluginMessageDirectiveProps,
} from "@get-bb/plugin-sdk/app";
import { YOUTRACK_ISSUE_TAB } from "@/components/thread/thread-youtrack-tab";
import { Icon } from "@/components/ui/icon";
import { useI18n } from "@/lib/i18n";
import { useIssuePreviewQuery, useThreadScopeQuery } from "@/lib/queries";
import type { rpcContract } from "@/lib/rpc-contract";
import { ISSUE_ID_REGEX } from "@/lib/types";

export function YouTrackDirectiveCard({
  attributes,
  source,
  message,
}: PluginMessageDirectiveProps) {
  const rpc = useRpc<typeof rpcContract>();
  const panel = experimental_useAppPanel();
  const navigate = useBbNavigate();
  const { t } = useI18n();

  const rawId = (attributes.id ?? attributes.key ?? "").trim();
  const explicitInstance = (attributes.instance ?? "").trim() || null;
  const isValidId = ISSUE_ID_REGEX.test(rawId);

  const scopeQuery = useThreadScopeQuery(
    message.threadId,
    message.projectId,
    isValidId && !explicitInstance,
  );
  const resolvedInstanceId = explicitInstance ?? scopeQuery.data?.scope?.instanceId ?? null;
  const previewQuery = useIssuePreviewQuery(
    resolvedInstanceId,
    rawId,
    isValidId && Boolean(resolvedInstanceId),
  );

  const [generatedSummary, setGeneratedSummary] = useState<string | null>(null);
  const [generatingSummary, setGeneratingSummary] = useState(false);

  useEffect(() => {
    setGeneratedSummary(null);
  }, [resolvedInstanceId, rawId]);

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
        setGeneratedSummary(res.summary);
        void previewQuery.refetch();
      }
    } catch {
    } finally {
      setGeneratingSummary(false);
    }
  }

  const scopeUnresolved =
    !explicitInstance &&
    !scopeQuery.isLoading &&
    (Boolean(scopeQuery.error) ||
      (scopeQuery.data !== undefined && !scopeQuery.data.scope?.instanceId));
  const previewFailed = Boolean(previewQuery.error) && !previewQuery.data;

  if (!rawId || !isValidId || scopeUnresolved || previewFailed) {
    return <code className="text-xs">{source}</code>;
  }

  const preview = previewQuery.data ?? null;
  const displayedSummary = generatedSummary ?? preview?.aiSummary ?? null;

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
            {preview?.summary ?? (attributes.title || t("thread.directiveLoading"))}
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
              aria-label={t("thread.directiveOpenAriaLabel", { id: rawId })}
            >
              <Icon name="ExternalLink" className="h-3.5 w-3.5" />
            </UrlLink>
          )}
        </div>
      </div>

      {displayedSummary ? (
        <p className="line-clamp-3 pl-6 text-[11px] leading-snug text-muted-foreground">
          {displayedSummary}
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
            <span>
              {generatingSummary
                ? t("thread.directiveSummarizing")
                : t("thread.directiveSummarize")}
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

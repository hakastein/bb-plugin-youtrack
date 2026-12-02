import { useEffect } from "react";
import {
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  experimental_useAppPanel,
  experimental_useRpcKeyedQuery,
  useBbContext,
  useBbNavigate,
  useRealtime,
  useRpc,
  type ExperimentalThreadContextCardProps,
  type ExperimentalThreadRowMetadataDataInput,
  type ExperimentalThreadRowMetadataProps,
} from "@get-bb/plugin-sdk/app";
import { ThreadYouTrackHeaderRow } from "@/components/thread/thread-header-row";
import {
  ThreadYouTrackTab,
  YOUTRACK_ISSUE_TAB,
} from "@/components/thread/thread-youtrack-tab";
import { YouTrackDirectiveCard } from "@/components/thread/youtrack-directive-card";
import { Icon } from "@/components/ui/icon";
import { autolinkBridge } from "@/lib/autolink";
import { useI18n } from "@/lib/i18n";
import { useThreadScopeQuery } from "@/lib/queries";
import { rpcContract, STATE_CHANGED_CHANNEL } from "@/lib/rpc-contract";
import { threadPickerBridge } from "@/lib/thread-picker-bridge";
import type { ThreadIssueLink } from "@/lib/types";

export {
  ThreadYouTrackHeaderRow,
  ThreadYouTrackTab,
  YouTrackDirectiveCard,
  YOUTRACK_ISSUE_TAB,
};

// Connects React-only BB hooks (RPC, navigation, active route) to the DOM autolink script.
export function YouTrackAppOverlay() {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const { threadId } = useBbContext();

  useEffect(() => {
    autolinkBridge.setPreviewFetcher((instanceId, issueId) =>
      rpc.call("issue_preview", { instanceId, issueId }),
    );
    autolinkBridge.setIssuePrefetcher((instanceId, issueIds) => {
      void rpc.call("issues_prefetch", { instanceId, issueIds }).catch(() => undefined);
    });
    autolinkBridge.setExternalOpener((url) => navigate.openUrl(url));
    autolinkBridge.setFallbackNavigator((instanceId, issueId) =>
      navigate.toPluginPanel("youtrack", {
        subPath: `issue/${instanceId}/${issueId}`,
      }),
    );

    return () => {
      autolinkBridge.setPreviewFetcher(null);
      autolinkBridge.setIssuePrefetcher(null);
      autolinkBridge.setExternalOpener(null);
      autolinkBridge.setFallbackNavigator(null);
    };
  }, [rpc, navigate]);

  useRealtime(STATE_CHANGED_CHANNEL, (payload) => {
    const reason =
      payload && typeof payload === "object" && "reason" in payload
        ? (payload as { reason?: unknown }).reason
        : null;
    if (reason === "issue-summary-generated" || reason === "issue-cached") {
      autolinkBridge.notifyPreviewInvalidated();
    }
  });

  useEffect(() => {
    if (!threadId) {
      autolinkBridge.setActiveScope(null);
    }
  }, [threadId]);

  return null;
}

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

export function ThreadYouTrackContextCardRow({
  threadId,
  projectId,
}: ExperimentalThreadContextCardProps) {
  const panel = experimental_useAppPanel();
  const { data: scopeData } = useThreadScopeQuery(threadId, projectId);
  const { t } = useI18n();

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
      label={t("thread.contextCardLink")}
      trailing={scopeData?.scope?.instanceName}
      onClick={() => threadPickerBridge.open(threadId)}
    />
  );
}

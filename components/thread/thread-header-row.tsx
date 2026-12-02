import { useCallback, useEffect, useState } from "react";
import {
  experimental_useAppPanel,
  useBbContext,
  useRpc,
  type ExperimentalThreadHeaderRowProps,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { ThreadLinkDialog } from "@/components/thread/thread-link-dialog";
import { YOUTRACK_ISSUE_TAB } from "@/components/thread/thread-youtrack-tab";
import { Icon } from "@/components/ui/icon";
import { autolinkBridge } from "@/lib/autolink";
import { useI18n } from "@/lib/i18n";
import { useThreadScopeQuery } from "@/lib/queries";
import { formatError } from "@/lib/resolver";
import type { rpcContract } from "@/lib/rpc-contract";
import { threadPickerBridge } from "@/lib/thread-picker-bridge";

export function ThreadYouTrackHeaderRow({
  threadId,
  projectId,
}: ExperimentalThreadHeaderRowProps) {
  const rpc = useRpc<typeof rpcContract>();
  const panel = experimental_useAppPanel();
  const { threadId: activeRouteThreadId } = useBbContext();
  const { t } = useI18n();

  const { data: scopeData, refetch } = useThreadScopeQuery(threadId, projectId);
  const [pickerOpen, setPickerOpen] = useState(false);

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
    const unregPicker = threadPickerBridge.register(threadId, () => setPickerOpen(true));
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
                aria-label={t("thread.detachAriaLabel", { id: issue.issueId })}
                className="ml-0.5 text-muted-foreground hover:text-foreground"
                onClick={async () => {
                  try {
                    await rpc.call("thread_issue_detach", {
                      threadId,
                      instanceId: issue.instanceId,
                      issueId: issue.issueId,
                    });
                    void refetch();
                  } catch (cause) {
                    toast.error(formatError(cause));
                  }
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
            {t("thread.chipAddIssue")}
          </button>
        </div>
      )}

      <ThreadLinkDialog
        threadId={threadId}
        scopeData={scopeData ?? null}
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        onChanged={() => void refetch()}
      />
    </>
  );
}

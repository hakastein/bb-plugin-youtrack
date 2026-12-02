import { useCallback, useEffect, useState } from "react";
import {
  experimental_useAppPanel,
  useBbContext,
  type ExperimentalThreadHeaderRowProps,
} from "@get-bb/plugin-sdk/app";
import { LinkedIssueMenu } from "@/components/thread/linked-issue-menu";
import { ThreadLinkDialog } from "@/components/thread/thread-link-dialog";
import { YOUTRACK_ISSUE_TAB } from "@/components/thread/thread-youtrack-tab";
import { Icon } from "@/components/ui/icon";
import { autolinkBridge } from "@/lib/autolink";
import { useI18n } from "@/lib/i18n";
import { useThreadScopeQuery } from "@/lib/queries";
import { threadPickerBridge } from "@/lib/thread-picker-bridge";

export function ThreadYouTrackHeaderRow({
  threadId,
  projectId,
}: ExperimentalThreadHeaderRowProps) {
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
  const current = issues.find((issue) => issue.isPrimary) ?? issues[0];
  const hasBinding = Boolean(scopeData?.binding);
  const shouldShowBar = issues.length > 0 || hasBinding;

  return (
    <>
      {shouldShowBar && (
        <div
          data-bb-youtrack-ignore=""
          className="flex items-center gap-1.5 border-b border-border bg-card/40 px-3 py-1.5 text-xs"
        >
          <Icon name="youtrack/youtrack" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          {current && (
            <LinkedIssueMenu
              issues={issues}
              current={current}
              onSelect={(issue) => openIssueInPanel(issue.instanceId, issue.issueId)}
            />
          )}
          {issues.length === 0 && scopeData?.scope && (
            <span className="text-[11px] text-muted-foreground">
              YouTrack: {scopeData.scope.instanceName}
            </span>
          )}
          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full border border-dashed border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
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

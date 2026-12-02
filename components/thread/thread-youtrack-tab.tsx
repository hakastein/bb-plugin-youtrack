import { useEffect, useState } from "react";
import type { ExperimentalThreadActionTabProps } from "@get-bb/plugin-sdk/app";
import { IssueDetailView } from "@/components/issue-detail-view";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { useI18n } from "@/lib/i18n";
import { useThreadScopeQuery } from "@/lib/queries";
import { threadPickerBridge } from "@/lib/thread-picker-bridge";

export const YOUTRACK_ISSUE_TAB = {
  id: "youtrack-issue",
  context: { kind: "thread" as const },
  availability: "action" as const,
};

function parseTabIssueParams(
  params: unknown,
): { instanceId: string; issueId: string } | null {
  if (
    params &&
    typeof params === "object" &&
    !Array.isArray(params) &&
    typeof (params as Record<string, unknown>).instanceId === "string" &&
    typeof (params as Record<string, unknown>).issueId === "string"
  ) {
    return {
      instanceId: (params as Record<string, string>).instanceId,
      issueId: (params as Record<string, string>).issueId,
    };
  }
  return null;
}

export function ThreadYouTrackTab({
  threadId,
  params,
}: ExperimentalThreadActionTabProps) {
  const { data: scopeData } = useThreadScopeQuery(threadId);
  const { t } = useI18n();

  const [selected, setSelected] = useState<{ instanceId: string; issueId: string } | null>(
    () => parseTabIssueParams(params),
  );

  useEffect(() => {
    const next = parseTabIssueParams(params);
    if (next) {
      setSelected(next);
    }
  }, [params]);

  const issues = scopeData?.issues ?? [];
  const active =
    selected ??
    (issues[0] ? { instanceId: issues[0].instanceId, issueId: issues[0].issueId } : null);

  if (!active) {
    return (
      <div className="space-y-3 p-4 text-xs text-muted-foreground">
        <p>{t("thread.emptyTab")}</p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => threadPickerBridge.open(threadId)}
        >
          <Icon name="Plus" className="h-3.5 w-3.5" />
          {t("thread.linkIssueLabel")}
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
                  setSelected({ instanceId: item.instanceId, issueId: item.issueId })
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
            setSelected({ instanceId: nextInstanceId, issueId: nextIssueId })
          }
        />
      </div>
    </div>
  );
}

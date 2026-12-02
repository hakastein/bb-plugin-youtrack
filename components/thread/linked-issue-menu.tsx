import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { usePortalScopeProps } from "@/lib/portal-scope";
import type { ThreadIssueLink } from "@/lib/types";
import { cn } from "@/lib/utils";

type IssueRef = { instanceId: string; issueId: string };
type CurrentIssue = IssueRef & { state?: string | null; summary?: string | null };

const sameIssue = (a: IssueRef, b: IssueRef) =>
  a.instanceId === b.instanceId && a.issueId === b.issueId;

export function orderLinkedIssues(issues: ThreadIssueLink[]): ThreadIssueLink[] {
  return [...issues.filter((i) => !i.resolved), ...issues.filter((i) => i.resolved)];
}

export function LinkedIssueMenu({
  issues,
  current,
  onSelect,
  className,
}: {
  issues: ThreadIssueLink[];
  current: CurrentIssue;
  onSelect: (issue: IssueRef) => void;
  className?: string;
}) {
  const scopeProps = usePortalScopeProps();
  const others = issues.filter((issue) => !sameIssue(issue, current)).length;
  const label = (
    <>
      <span className="font-mono font-semibold text-primary">{current.issueId}</span>
      {current.state && (
        <span className="truncate text-[10px] text-muted-foreground">{current.state}</span>
      )}
      {others > 0 && (
        <span className="shrink-0 rounded-full bg-muted px-1.5 text-[10px] font-medium text-muted-foreground">
          +{others}
        </span>
      )}
    </>
  );
  const triggerClass = cn(
    "inline-flex min-w-0 items-center gap-1.5 rounded-full border border-border bg-background px-2 py-0.5 hover:bg-accent",
    className,
  );

  if (others === 0) {
    return (
      <button
        type="button"
        className={triggerClass}
        title={current.summary ?? current.issueId}
        onClick={() => onSelect(current)}
      >
        {label}
      </button>
    );
  }

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className={triggerClass} title={current.summary ?? current.issueId}>
        {label}
        <Icon name="ChevronDown" className="h-3 w-3 shrink-0 text-muted-foreground" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          {...scopeProps}
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="z-50 max-h-[min(60vh,var(--radix-dropdown-menu-content-available-height))] w-[min(26rem,calc(100vw-1rem))] overflow-y-auto rounded-md border border-border bg-popover p-1 text-xs text-popover-foreground shadow-md"
        >
          {orderLinkedIssues(issues).map((issue) => (
            <DropdownMenu.Item
              key={`${issue.instanceId}:${issue.issueId}`}
              onSelect={() => onSelect(issue)}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 outline-none data-[highlighted]:bg-accent",
                issue.resolved && "opacity-60",
                sameIssue(issue, current) && "bg-accent/60",
              )}
            >
              <span className="shrink-0 font-mono font-semibold text-primary">{issue.issueId}</span>
              {issue.state && (
                <span className="shrink-0 text-[10px] text-muted-foreground">{issue.state}</span>
              )}
              <span className="min-w-0 truncate text-muted-foreground">{issue.summary}</span>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

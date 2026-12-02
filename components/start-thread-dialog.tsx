import {
  experimental_NewThreadComposer as NewThreadComposer,
  useBbNavigate,
  useRpc,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "@/lib/i18n";
import { formatError } from "@/lib/resolver";
import type { rpcContract } from "@/lib/rpc-contract";
import type { YouTrackIssueDetail } from "@/lib/types";

interface StartThreadDialogProps {
  issue: YouTrackIssueDetail;
  suggestedBbProjectId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function buildInitialPrompt(issue: YouTrackIssueDetail): string {
  const lines = [
    `YouTrack issue: ${issue.id} — ${issue.summary}`,
    `URL: ${issue.url}`,
  ];
  const meta = [
    issue.state ? `State: ${issue.state}` : null,
    issue.type ? `Type: ${issue.type}` : null,
    issue.priority ? `Priority: ${issue.priority}` : null,
    issue.assignee ? `Assignee: ${issue.assignee}` : null,
  ].filter(Boolean);
  if (meta.length > 0) {
    lines.push(meta.join(" | "));
  }
  const snippet = issue.description.trim();
  if (snippet) {
    lines.push("", snippet.length > 2000 ? `${snippet.slice(0, 2000)}\n…` : snippet);
  }
  return lines.join("\n");
}

export function StartThreadDialog({
  issue,
  suggestedBbProjectId,
  open,
  onOpenChange,
}: StartThreadDialogProps) {
  const sdk = useSdk();
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const { t } = useI18n();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("startThread.title", { id: issue.id })}</DialogTitle>
          <DialogDescription>{t("startThread.description")}</DialogDescription>
        </DialogHeader>

        <div className="min-h-[260px]">
          <NewThreadComposer
            defaultProjectId={suggestedBbProjectId ?? undefined}
            initialPrompt={buildInitialPrompt(issue)}
            draftKey={`youtrack-start:${issue.instanceId}:${issue.id}`}
            layout="document"
            onSubmit={async (request) => {
              const created = await sdk.threads.spawn({
                ...request,
                title: `${issue.id}: ${issue.summary}`.slice(0, 120),
              });
              try {
                await rpc.call("thread_issue_attach", {
                  threadId: created.id,
                  instanceId: issue.instanceId,
                  issueRef: issue.id,
                  makePrimary: true,
                  source: "start-thread",
                });
              } catch (cause) {
                toast.warning(
                  t("startThread.linkFailed", {
                    id: issue.id,
                    error: formatError(cause),
                  }),
                );
              }
              onOpenChange(false);
              navigate.toThread(created.id);
            }}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

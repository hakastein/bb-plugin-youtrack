import { useMemo } from "react";
import {
  experimental_NewThreadComposer as NewThreadComposer,
  experimental_usePluginId,
  useBbContext,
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
import { usePluginStateQuery } from "@/lib/queries";
import { formatError } from "@/lib/resolver";
import type { rpcContract } from "@/lib/rpc-contract";
import {
  attachStartThreadIssueMentions,
  renderStartThreadPrompt,
} from "@/lib/start-thread-template";
import type { YouTrackIssueDetail } from "@/lib/types";

interface StartThreadDialogProps {
  issue: YouTrackIssueDetail;
  suggestedBbProjectId: string | null;
  contextProjectId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function StartThreadDialog({
  issue,
  suggestedBbProjectId,
  contextProjectId,
  open,
  onOpenChange,
}: StartThreadDialogProps) {
  const sdk = useSdk();
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const pluginId = experimental_usePluginId();
  const bbContext = useBbContext();
  const defaultProjectId = contextProjectId ?? bbContext.projectId ?? suggestedBbProjectId;
  const { t } = useI18n();
  const { data: pluginState, isLoading } = usePluginStateQuery(open);

  const customTemplate = pluginState?.startThreadSettings.promptTemplate ?? null;
  const initialPrompt = useMemo(
    () => renderStartThreadPrompt(issue, customTemplate),
    [issue, customTemplate],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("startThread.title", { id: issue.id })}</DialogTitle>
          <DialogDescription>{t("startThread.description")}</DialogDescription>
        </DialogHeader>

        <div className="min-h-[260px]">
          {isLoading && !pluginState ? (
            <p className="py-4 text-xs text-muted-foreground">{t("common.loading")}</p>
          ) : (
            <NewThreadComposer
              defaultProjectId={defaultProjectId ?? undefined}
              initialPrompt={initialPrompt}
              draftKey={`youtrack-start:${issue.instanceId}:${issue.id}`}
              layout="document"
              onSubmit={async (request) => {
                const created = await sdk.threads.spawn({
                  ...request,
                  input: attachStartThreadIssueMentions(request.input, issue, pluginId),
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
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

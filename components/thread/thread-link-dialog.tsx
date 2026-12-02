import { useEffect, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/lib/i18n";
import { usePluginStateQuery } from "@/lib/queries";
import { formatError, parseProjectShortNamesCsv } from "@/lib/resolver";
import type { rpcContract, ThreadScopeResult } from "@/lib/rpc-contract";

interface ThreadLinkDialogProps {
  threadId: string;
  scopeData: ThreadScopeResult | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
}

export function ThreadLinkDialog({
  threadId,
  scopeData,
  open,
  onOpenChange,
  onChanged,
}: ThreadLinkDialogProps) {
  const rpc = useRpc<typeof rpcContract>();
  const { data: pluginState } = usePluginStateQuery(open);
  const { t } = useI18n();

  const [issueRef, setIssueRef] = useState("");
  const [selectedInstanceId, setSelectedInstanceId] = useState("");
  const [bindInstanceId, setBindInstanceId] = useState("");
  const [bindCodes, setBindCodes] = useState("");
  const [busy, setBusy] = useState(false);

  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      setSelectedInstanceId(
        scopeData?.scope?.instanceId ?? pluginState?.instances[0]?.id ?? "",
      );
      setBindInstanceId(scopeData?.binding?.instanceId ?? "");
      setBindCodes(scopeData?.binding?.projectShortNames.join(", ") ?? "");
    }
  }, [open, pluginState, scopeData]);

  useEffect(() => {
    if (!open || selectedInstanceId) return;
    const fallback = scopeData?.scope?.instanceId ?? pluginState?.instances[0]?.id ?? "";
    if (fallback) {
      setSelectedInstanceId(fallback);
    }
  }, [open, pluginState, scopeData, selectedInstanceId]);

  async function handleAttach(event: React.FormEvent) {
    event.preventDefault();
    if (!issueRef.trim()) return;
    setBusy(true);
    try {
      await rpc.call("thread_issue_attach", {
        threadId,
        ...(selectedInstanceId ? { instanceId: selectedInstanceId } : {}),
        issueRef: issueRef.trim(),
      });
      setIssueRef("");
      toast.success(t("thread.linkedToast"));
      onChanged();
    } catch (cause) {
      toast.error(formatError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveBinding(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const codes = parseProjectShortNamesCsv(bindCodes);
      await rpc.call("thread_binding_set", {
        threadId,
        instanceId: bindInstanceId || null,
        projectShortNames: bindInstanceId ? codes : [],
      });
      toast.success(
        bindInstanceId
          ? t("thread.bindingSavedToast")
          : t("thread.bindingClearedToast"),
      );
      onChanged();
    } catch (cause) {
      toast.error(formatError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function handleSetPrimary(instanceId: string, issueId: string) {
    setBusy(true);
    try {
      await rpc.call("thread_issue_set_primary", {
        threadId,
        instanceId,
        issueId,
      });
      onChanged();
    } catch (cause) {
      toast.error(formatError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function handleDetach(instanceId: string, issueId: string) {
    setBusy(true);
    try {
      await rpc.call("thread_issue_detach", {
        threadId,
        instanceId,
        issueId,
      });
      onChanged();
    } catch (cause) {
      toast.error(formatError(cause));
    } finally {
      setBusy(false);
    }
  }

  const instances = pluginState?.instances ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("thread.dialogTitle")}</DialogTitle>
          <DialogDescription>{t("thread.dialogDescription")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <form onSubmit={(e) => void handleAttach(e)} className="space-y-2">
            <label className="text-xs font-semibold">{t("thread.linkIssueLabel")}</label>
            <div className="flex flex-wrap gap-2">
              {instances.length > 0 && (
                <select
                  aria-label={t("thread.instanceAriaLabel")}
                  value={selectedInstanceId}
                  onChange={(e) => setSelectedInstanceId(e.target.value)}
                  className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                >
                  {instances.map((inst) => (
                    <option key={inst.id} value={inst.id}>
                      {inst.name}
                    </option>
                  ))}
                </select>
              )}
              <Input
                value={issueRef}
                onChange={(e) => setIssueRef(e.target.value)}
                placeholder={t("thread.issueRefPlaceholder")}
                className="flex-1 min-w-[180px] text-xs font-mono"
              />
              <Button type="submit" size="sm" disabled={busy || !issueRef.trim()}>
                {t("thread.linkButton")}
              </Button>
            </div>
          </form>

          {scopeData && scopeData.issues.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs font-semibold">{t("thread.linkedIssues")}</div>
              <ul className="divide-y divide-border rounded-md border border-border">
                {scopeData.issues.map((item) => (
                  <li
                    key={`${item.instanceId}:${item.issueId}`}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <span className="font-mono font-semibold">{item.issueId}</span>
                      <span className="truncate text-muted-foreground">
                        {item.summary ?? item.instanceName}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {!item.isPrimary && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={() => void handleSetPrimary(item.instanceId, item.issueId)}
                        >
                          {t("thread.makePrimary")}
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={t("thread.detachAriaLabel", { id: item.issueId })}
                        disabled={busy}
                        onClick={() => void handleDetach(item.instanceId, item.issueId)}
                      >
                        <Icon name="X" className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <form
            onSubmit={(e) => void handleSaveBinding(e)}
            className="space-y-2 border-t border-border pt-3"
          >
            <label className="text-xs font-semibold">{t("thread.bindingLabel")}</label>
            <div className="flex flex-wrap gap-2">
              <select
                aria-label={t("thread.bindingAriaLabel")}
                value={bindInstanceId}
                onChange={(e) => setBindInstanceId(e.target.value)}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="">{t("thread.bindingNoneOption")}</option>
                {instances.map((inst) => (
                  <option key={inst.id} value={inst.id}>
                    {inst.name}
                  </option>
                ))}
              </select>
              <Input
                value={bindCodes}
                disabled={!bindInstanceId}
                onChange={(e) => setBindCodes(e.target.value)}
                placeholder={t("thread.bindingCodesPlaceholder")}
                className="flex-1 min-w-[140px] text-xs font-mono"
              />
              <Button type="submit" size="sm" variant="outline" disabled={busy}>
                {t("common.apply")}
              </Button>
            </div>
          </form>
        </div>
      </DialogContent>
    </Dialog>
  );
}

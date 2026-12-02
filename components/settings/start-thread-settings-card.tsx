import { useEffect, useMemo, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useI18n } from "@/lib/i18n";
import { formatError } from "@/lib/resolver";
import type { rpcContract } from "@/lib/rpc-contract";
import {
  SAMPLE_START_THREAD_ISSUE,
  START_THREAD_PLACEHOLDERS,
  renderStartThreadPrompt,
} from "@/lib/start-thread-template";
import type { StartThreadSettings } from "@/lib/types";

interface StartThreadSettingsCardProps {
  startThreadSettings: StartThreadSettings;
  onMutated: () => Promise<void>;
}

export function StartThreadSettingsCard({
  startThreadSettings,
  onMutated,
}: StartThreadSettingsCardProps) {
  const rpc = useRpc<typeof rpcContract>();
  const { t } = useI18n();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [template, setTemplate] = useState(startThreadSettings.promptTemplate ?? "");

  // Sync from background query refreshes only when the user has no unsaved edits.
  useEffect(() => {
    if (dirty) return;
    setTemplate(startThreadSettings.promptTemplate ?? "");
  }, [dirty, startThreadSettings]);

  const preview = useMemo(
    () => renderStartThreadPrompt(SAMPLE_START_THREAD_ISSUE, template),
    [template],
  );

  function insertPlaceholder(token: string) {
    const el = textareaRef.current;
    setDirty(true);
    if (!el) {
      setTemplate((prev) => `${prev}${token}`);
      return;
    }
    const start = el.selectionStart ?? template.length;
    const end = el.selectionEnd ?? template.length;
    const next = `${template.slice(0, start)}${token}${template.slice(end)}`;
    setTemplate(next);
    const caret = start + token.length;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  }

  async function handleSave(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const res = await rpc.call("start_thread_settings_set", {
        promptTemplate: template.trim() ? template.trim() : null,
      });
      setTemplate(res.settings.promptTemplate ?? "");
      setDirty(false);
      toast.success(t("settings.startThread.savedToast"));
      await onMutated();
    } catch (cause) {
      toast.error(formatError(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm font-medium">{t("settings.startThread.title")}</CardTitle>
        <CardDescription>{t("settings.startThread.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={(event) => void handleSave(event)} className="space-y-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs text-muted-foreground">
                {t("settings.startThread.templateLabel")}
              </label>
              {template.trim().length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={saving}
                  onClick={() => {
                    setDirty(true);
                    setTemplate("");
                  }}
                >
                  {t("settings.startThread.resetDefault")}
                </Button>
              )}
            </div>
            <textarea
              ref={textareaRef}
              aria-label={t("settings.startThread.templateAriaLabel")}
              rows={4}
              value={template}
              onChange={(e) => {
                setDirty(true);
                setTemplate(e.target.value);
              }}
              placeholder={startThreadSettings.defaultPromptTemplate}
              className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs leading-relaxed placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
          </div>

          <div className="space-y-1.5">
            <div className="text-[11px] text-muted-foreground">
              {t("settings.startThread.placeholdersLabel")}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {START_THREAD_PLACEHOLDERS.map((item) => (
                <button
                  key={item.token}
                  type="button"
                  disabled={saving}
                  onClick={() => insertPlaceholder(item.insertText)}
                  className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[11px] text-foreground hover:bg-accent disabled:opacity-50"
                >
                  {item.token}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <div className="text-[11px] text-muted-foreground">
              {t("settings.startThread.previewLabel")}
            </div>
            <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/30 px-3 py-2 font-mono text-[11px] leading-relaxed text-foreground/90">
              {preview}
            </pre>
          </div>

          <div className="flex items-center justify-end">
            <Button type="submit" size="sm" disabled={saving}>
              {t("settings.startThread.saveButton")}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

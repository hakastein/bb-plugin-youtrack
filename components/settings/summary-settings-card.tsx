import { useEffect, useState } from "react";
import {
  experimental_ProviderModelPicker as ProviderModelPicker,
  experimental_useProviders,
  useRpc,
  type ExperimentalProviderModelPickerValue,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { useI18n } from "@/lib/i18n";
import { formatError } from "@/lib/resolver";
import type { rpcContract } from "@/lib/rpc-contract";
import type { SummarySettings } from "@/lib/types";

interface SummarySettingsCardProps {
  summarySettings: SummarySettings;
  onMutated: () => Promise<void>;
}

export function SummarySettingsCard({
  summarySettings,
  onMutated,
}: SummarySettingsCardProps) {
  const rpc = useRpc<typeof rpcContract>();
  const providersState = experimental_useProviders();
  const { t } = useI18n();

  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [enabled, setEnabled] = useState(summarySettings.enabled);
  const [providerId, setProviderId] = useState<string | null>(summarySettings.providerId);
  const [model, setModel] = useState<string | null>(summarySettings.model);
  const [reasoningLevel, setReasoningLevel] = useState(
    summarySettings.reasoningLevel || "low",
  );
  const [prompt, setPrompt] = useState(summarySettings.prompt ?? "");

  // Sync from background query refreshes only when the user has no unsaved edits.
  useEffect(() => {
    if (dirty) return;
    setEnabled(summarySettings.enabled);
    setProviderId(summarySettings.providerId);
    setModel(summarySettings.model);
    setReasoningLevel(summarySettings.reasoningLevel || "low");
    setPrompt(summarySettings.prompt ?? "");
  }, [dirty, summarySettings]);

  function handlePickerChange(next: ExperimentalProviderModelPickerValue) {
    const wasUnconfigured = !providerId || !model;
    setDirty(true);
    setProviderId(next.providerId);
    setModel(next.model);
    setReasoningLevel(next.reasoningLevel || "low");
    if (wasUnconfigured && next.providerId && next.model) {
      setEnabled(true);
    }
  }

  async function handleSaveSummarySettings(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const res = await rpc.call("summary_settings_set", {
        enabled,
        providerId,
        model,
        reasoningLevel: reasoningLevel || "low",
        prompt: prompt.trim() ? prompt.trim() : null,
      });
      setEnabled(res.settings.enabled);
      setProviderId(res.settings.providerId);
      setModel(res.settings.model);
      setReasoningLevel(res.settings.reasoningLevel);
      setPrompt(res.settings.prompt ?? "");
      setDirty(false);
      toast.success(t("settings.summary.savedToast"));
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
        <CardTitle className="text-sm font-medium">{t("settings.summary.title")}</CardTitle>
        <CardDescription>{t("settings.summary.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={(event) => void handleSaveSummarySettings(event)} className="space-y-4">
          <label className="flex items-center gap-2 text-xs">
            <Checkbox
              checked={enabled}
              onCheckedChange={(checked) => {
                setDirty(true);
                setEnabled(checked === true);
              }}
            />
            <span>{t("settings.summary.enableLabel")}</span>
          </label>

          <div className="space-y-1.5">
            <div className="text-xs text-muted-foreground">
              {t("settings.summary.providerModelLabel")}
            </div>
            {providersState.status === "ready" && providersState.providers.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t("settings.summary.noProviders")}
              </p>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <ProviderModelPicker
                  value={{
                    providerId: providerId ?? providersState.providers[0]?.id ?? "",
                    model: model ?? "",
                    reasoningLevel: reasoningLevel || "low",
                  }}
                  onChange={handlePickerChange}
                  disabled={saving}
                />
                {providerId && model ? (
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {providerId} / {model} ({reasoningLevel || "low"})
                  </span>
                ) : (
                  <span className="text-[11px] text-muted-foreground">
                    {t("settings.summary.noModelSelected")}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs text-muted-foreground">
                {t("settings.summary.promptLabel")}
              </label>
              {prompt.trim().length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={saving}
                  onClick={() => {
                    setDirty(true);
                    setPrompt("");
                  }}
                >
                  {t("settings.summary.resetDefault")}
                </Button>
              )}
            </div>
            <textarea
              aria-label={t("settings.summary.promptAriaLabel")}
              rows={4}
              value={prompt}
              onChange={(e) => {
                setDirty(true);
                setPrompt(e.target.value);
              }}
              placeholder={summarySettings.defaultPrompt}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs leading-relaxed placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
          </div>

          <div className="flex items-center justify-end">
            <Button type="submit" size="sm" disabled={saving}>
              {t("settings.summary.saveButton")}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

import { useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/lib/i18n";
import { formatError } from "@/lib/resolver";
import type { rpcContract } from "@/lib/rpc-contract";
import type { YouTrackInstanceView } from "@/lib/types";

interface InstancesCardProps {
  instances: YouTrackInstanceView[];
  onMutated: () => Promise<void>;
}

export function InstancesCard({ instances, onMutated }: InstancesCardProps) {
  const rpc = useRpc<typeof rpcContract>();
  const { t } = useI18n();

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [nameInput, setNameInput] = useState("");
  const [baseUrlInput, setBaseUrlInput] = useState("");
  const [tokenInput, setTokenInput] = useState("");
  const [isDefaultInput, setIsDefaultInput] = useState(false);
  const [mapUnmappedInput, setMapUnmappedInput] = useState(false);

  function startEdit(inst: YouTrackInstanceView) {
    setEditingId(inst.id);
    setNameInput(inst.name);
    setBaseUrlInput(inst.baseUrl);
    setTokenInput("");
    setIsDefaultInput(inst.isDefault);
    setMapUnmappedInput(false);
  }

  function resetForm() {
    setEditingId(null);
    setNameInput("");
    setBaseUrlInput("");
    setTokenInput("");
    setIsDefaultInput(false);
    setMapUnmappedInput(false);
  }

  async function handleSaveInstance(event: React.FormEvent) {
    event.preventDefault();
    if (!nameInput.trim() || !baseUrlInput.trim()) {
      toast.error(t("settings.instances.missingFieldsToast"));
      return;
    }

    setBusyKey("save-instance");
    try {
      const res = await rpc.call("instance_save", {
        ...(editingId ? { id: editingId } : {}),
        name: nameInput.trim(),
        baseUrl: baseUrlInput.trim(),
        ...(tokenInput.trim() ? { token: tokenInput.trim() } : {}),
        isDefault: isDefaultInput,
        mapUnmappedProjects: mapUnmappedInput,
        testConnection: Boolean(tokenInput.trim() || editingId),
      });
      if (res.error) {
        toast.warning(
          res.mappedProjectsCount > 0
            ? t("settings.instances.savedMappedWarningToast", {
                mapped: res.mappedProjectsCount,
                error: res.error,
              })
            : t("settings.instances.savedWarningToast", { error: res.error }),
        );
      } else {
        toast.success(
          res.mappedProjectsCount > 0
            ? t("settings.instances.savedMappedToast", {
                name: res.instance.name,
                projects: res.instance.projects.length,
                mapped: res.mappedProjectsCount,
              })
            : t("settings.instances.savedToast", {
                name: res.instance.name,
                projects: res.instance.projects.length,
              }),
        );
      }
      resetForm();
      await onMutated();
    } catch (cause) {
      toast.error(formatError(cause));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleTestInstance(instanceId: string) {
    setBusyKey(`test:${instanceId}`);
    try {
      const res = await rpc.call("instance_test", { instanceId });
      if (res.ok) {
        toast.success(
          t("settings.instances.testSuccessToast", {
            name: res.instance.name,
            login: res.instance.currentUserLogin ?? "?",
            projects: res.instance.projects.length,
          }),
        );
      } else {
        toast.error(
          t("settings.instances.testErrorToast", {
            name: res.instance.name,
            error: res.error ?? t("settings.instances.connectionFailed"),
          }),
        );
      }
      await onMutated();
    } catch (cause) {
      toast.error(formatError(cause));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDeleteInstance(inst: YouTrackInstanceView) {
    setBusyKey(`delete:${inst.id}`);
    try {
      await rpc.call("instance_delete", { instanceId: inst.id });
      toast.success(t("settings.instances.deletedToast", { name: inst.name }));
      if (editingId === inst.id) resetForm();
      await onMutated();
    } catch (cause) {
      toast.error(formatError(cause));
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm font-medium">
          {t("settings.instances.title", { count: instances.length })}
        </CardTitle>
        <CardDescription>{t("settings.instances.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {instances.length > 0 && (
          <ul className="divide-y divide-border rounded-md border border-border">
            {instances.map((inst) => {
              const activeCodes = inst.projects
                .filter((p) => !p.archived)
                .slice(0, 8)
                .map((p) => p.shortName)
                .join(", ");
              return (
                <li
                  key={inst.id}
                  className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium">{inst.name}</span>
                      <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                        {inst.id}
                      </span>
                      {inst.isDefault && (
                        <span className="rounded-full bg-secondary px-2 py-0.5 text-[10px] font-medium">
                          {t("settings.instances.default")}
                        </span>
                      )}
                      <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
                        {inst.hasToken
                          ? t("settings.instances.tokenSaved")
                          : t("settings.instances.noToken")}
                      </span>
                    </div>
                    <p className="truncate font-mono text-xs text-muted-foreground">
                      {inst.baseUrl}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      {inst.currentUserLogin
                        ? `${t("settings.instances.user", {
                            name: inst.currentUserName ?? inst.currentUserLogin,
                            login: inst.currentUserLogin,
                          })} · `
                        : ""}
                      {t("settings.instances.cachedProjects", { count: inst.projects.length })}
                      {activeCodes ? ` (${activeCodes})` : ""}
                    </p>
                    {inst.lastError && (
                      <p className="text-[11px] text-destructive">
                        {t("settings.instances.lastError", { error: inst.lastError })}
                      </p>
                    )}
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busyKey !== null}
                      onClick={() => void handleTestInstance(inst.id)}
                    >
                      <Icon name="RotateCcw" className="h-3.5 w-3.5" />
                      {t("common.test")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busyKey !== null}
                      onClick={() => startEdit(inst)}
                    >
                      {t("common.edit")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={t("settings.instances.deleteAriaLabel", { name: inst.name })}
                      disabled={busyKey !== null}
                      onClick={() => void handleDeleteInstance(inst)}
                    >
                      <Icon name="Trash2" className="h-3.5 w-3.5 text-destructive" />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <form
          onSubmit={(event) => void handleSaveInstance(event)}
          className="space-y-3 rounded-md border border-border bg-muted/20 p-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">
              {editingId
                ? t("settings.instances.editTitle", { id: editingId })
                : t("settings.instances.addTitle")}
            </span>
            {editingId && (
              <Button type="button" variant="ghost" size="sm" onClick={resetForm}>
                {t("common.cancel")}
              </Button>
            )}
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">
                {t("settings.instances.name")}
              </label>
              <Input
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder={t("settings.instances.namePlaceholder")}
                required
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">
                {t("settings.instances.baseUrl")}
              </label>
              <Input
                value={baseUrlInput}
                onChange={(e) => setBaseUrlInput(e.target.value)}
                placeholder={t("settings.instances.baseUrlPlaceholder")}
                required
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">
              {t("settings.instances.token")} (
              {editingId
                ? t("settings.instances.tokenKeepHint")
                : t("settings.instances.tokenFormatHint")}
              )
            </label>
            <Input
              type="password"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder={t("settings.instances.tokenFormatHint")}
            />
          </div>

          <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-end sm:justify-between">
            <div className="space-y-1.5">
              <label className="flex items-center gap-2 text-xs">
                <Checkbox
                  checked={isDefaultInput}
                  onCheckedChange={(checked) => setIsDefaultInput(checked === true)}
                />
                <span>{t("settings.instances.setDefault")}</span>
              </label>
              <label className="flex items-center gap-2 text-xs">
                <Checkbox
                  checked={mapUnmappedInput}
                  onCheckedChange={(checked) => setMapUnmappedInput(checked === true)}
                />
                <span>{t("settings.instances.mapUnmapped")}</span>
              </label>
            </div>

            <Button type="submit" size="sm" disabled={busyKey !== null}>
              {editingId ? t("common.save") : t("settings.instances.addAndTest")}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

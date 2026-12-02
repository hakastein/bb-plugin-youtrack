import { useCallback, useEffect, useState } from "react";
import {
  experimental_ProviderModelPicker as ProviderModelPicker,
  experimental_useProviders,
  useRealtime,
  useRpc,
  type ExperimentalProviderModelPickerValue,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import {
  STATE_CHANGED_CHANNEL,
  type PluginState,
  type rpcContract,
} from "@/lib/rpc-contract";
import type { YouTrackInstanceView } from "@/lib/types";

function formatError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function YouTrackSettingsSection() {
  const rpc = useRpc<typeof rpcContract>();
  const providersState = experimental_useProviders();

  const [state, setState] = useState<PluginState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [nameInput, setNameInput] = useState("");
  const [baseUrlInput, setBaseUrlInput] = useState("");
  const [tokenInput, setTokenInput] = useState("");
  const [isDefaultInput, setIsDefaultInput] = useState(false);
  const [mapUnmappedInput, setMapUnmappedInput] = useState(false);

  const [bulkInstanceId, setBulkInstanceId] = useState("");

  const [summaryEnabled, setSummaryEnabled] = useState(false);
  const [summaryProviderId, setSummaryProviderId] = useState<string | null>(null);
  const [summaryModel, setSummaryModel] = useState<string | null>(null);
  const [summaryReasoningLevel, setSummaryReasoningLevel] = useState("low");
  const [summaryPrompt, setSummaryPrompt] = useState("");

  const [mappingDrafts, setMappingDrafts] = useState<
    Record<string, { instanceId: string; codes: string }>
  >({});

  const refetch = useCallback(async () => {
    try {
      const next = await rpc.call("state_get", null);
      setState(next);
      setError(null);
      setSummaryEnabled(next.summarySettings.enabled);
      setSummaryProviderId(next.summarySettings.providerId);
      setSummaryModel(next.summarySettings.model);
      setSummaryReasoningLevel(next.summarySettings.reasoningLevel || "low");
      setSummaryPrompt(next.summarySettings.prompt ?? "");
      setBulkInstanceId((current) => {
        if (current && next.instances.some((inst) => inst.id === current)) {
          return current;
        }
        return (
          next.instances.find((inst) => inst.isDefault)?.id ??
          next.instances[0]?.id ??
          ""
        );
      });
      const nextDrafts: Record<string, { instanceId: string; codes: string }> = {};
      for (const project of next.projects) {
        const mapping = next.mappings.find((m) => m.bbProjectId === project.id);
        nextDrafts[project.id] = {
          instanceId: mapping?.instanceId ?? "",
          codes: mapping?.projectShortNames.join(", ") ?? "",
        };
      }
      setMappingDrafts(nextDrafts);
    } catch (cause) {
      setError(formatError(cause));
    }
  }, [rpc]);

  useEffect(() => {
    void refetch();
  }, [refetch]);

  useRealtime(STATE_CHANGED_CHANNEL, () => {
    void refetch();
  });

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
      toast.error("Укажите название и Base URL инстанса.");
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
      const mappedNote =
        res.mappedProjectsCount > 0
          ? `, привязано BB-проектов: ${res.mappedProjectsCount}`
          : "";
      if (res.error) {
        toast.warning(`Инстанс сохранён${mappedNote}, но проверка не прошла: ${res.error}`);
      } else {
        toast.success(
          `Инстанс «${res.instance.name}» сохранён (${res.instance.projects.length} проектов${mappedNote})`,
        );
      }
      resetForm();
      await refetch();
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
          `${res.instance.name}: подключено (@${res.instance.currentUserLogin ?? "?"}, ${res.instance.projects.length} проектов)`,
        );
      } else {
        toast.error(`${res.instance.name}: ${res.error ?? "ошибка подключения"}`);
      }
      await refetch();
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
      toast.success(`Инстанс «${inst.name}» удалён`);
      if (editingId === inst.id) resetForm();
      await refetch();
    } catch (cause) {
      toast.error(formatError(cause));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSaveMapping(bbProjectId: string, projectName: string) {
    const draft = mappingDrafts[bbProjectId];
    if (!draft) return;
    setBusyKey(`map:${bbProjectId}`);
    try {
      const codes = draft.codes
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean);
      await rpc.call("project_mapping_set", {
        bbProjectId,
        instanceId: draft.instanceId || null,
        projectShortNames: draft.instanceId ? codes : [],
      });
      toast.success(
        draft.instanceId
          ? `Маппинг для ${projectName} сохранён`
          : `Маппинг для ${projectName} очищен`,
      );
      await refetch();
    } catch (cause) {
      toast.error(formatError(cause));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleBulkAssignUnmapped() {
    if (!bulkInstanceId) return;
    setBusyKey("bulk-map");
    try {
      const res = await rpc.call("project_mapping_bulk_assign", {
        instanceId: bulkInstanceId,
        onlyUnmapped: true,
      });
      const instName =
        state?.instances.find((inst) => inst.id === bulkInstanceId)?.name ??
        bulkInstanceId;
      toast.success(
        `Привязано ${res.assigned.length} BB-проектов к «${instName}» (пропущено: ${res.skipped.length})`,
      );
      await refetch();
    } catch (cause) {
      toast.error(formatError(cause));
    } finally {
      setBusyKey(null);
    }
  }

  function handlePickerChange(next: ExperimentalProviderModelPickerValue) {
    const wasUnconfigured = !summaryProviderId || !summaryModel;
    setSummaryProviderId(next.providerId);
    setSummaryModel(next.model);
    setSummaryReasoningLevel(next.reasoningLevel || "low");
    if (wasUnconfigured && next.providerId && next.model) {
      setSummaryEnabled(true);
    }
  }

  async function handleSaveSummarySettings(event: React.FormEvent) {
    event.preventDefault();
    setBusyKey("summary-settings");
    try {
      const res = await rpc.call("summary_settings_set", {
        enabled: summaryEnabled,
        providerId: summaryProviderId,
        model: summaryModel,
        reasoningLevel: summaryReasoningLevel || "low",
        prompt: summaryPrompt.trim() ? summaryPrompt.trim() : null,
      });
      setSummaryEnabled(res.settings.enabled);
      setSummaryProviderId(res.settings.providerId);
      setSummaryModel(res.settings.model);
      setSummaryReasoningLevel(res.settings.reasoningLevel);
      setSummaryPrompt(res.settings.prompt ?? "");
      toast.success("Настройки AI-саммари сохранены");
      await refetch();
    } catch (cause) {
      toast.error(formatError(cause));
    } finally {
      setBusyKey(null);
    }
  }

  if (error) {
    return (
      <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
        Ошибка загрузки настроек YouTrack: {error}
      </div>
    );
  }

  if (!state) {
    return <p className="text-xs text-muted-foreground">Загрузка настроек YouTrack…</p>;
  }

  const mappedProjectIds = new Set(state.mappings.map((m) => m.bbProjectId));
  const unmappedCount = state.projects.filter((p) => !mappedProjectIds.has(p.id)).length;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-sm font-medium">
            Инстансы YouTrack ({state.instances.length})
          </CardTitle>
          <CardDescription>
            Поддерживается несколько инстансов (например, рабочий и личный). Permanent Token
            хранится только в серверном секретном хранилище BB и никогда не отправляется в браузер.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {state.instances.length > 0 && (
            <ul className="divide-y divide-border rounded-md border border-border">
              {state.instances.map((inst) => (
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
                          default
                        </span>
                      )}
                      <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
                        {inst.hasToken ? "Токен сохранён" : "Нет токена"}
                      </span>
                    </div>
                    <p className="truncate font-mono text-xs text-muted-foreground">
                      {inst.baseUrl}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      {inst.currentUserLogin
                        ? `Пользователь: ${inst.currentUserName ?? inst.currentUserLogin} (@${inst.currentUserLogin}) · `
                        : ""}
                      Проектов в кэше: {inst.projects.length}
                      {inst.projects.length > 0
                        ? ` (${inst.projects
                            .filter((p) => !p.archived)
                            .slice(0, 8)
                            .map((p) => p.shortName)
                            .join(", ")})`
                        : ""}
                    </p>
                    {inst.lastError && (
                      <p className="text-[11px] text-destructive">
                        Последняя ошибка: {inst.lastError}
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
                      <Icon name="RefreshCw" className="h-3.5 w-3.5" />
                      Проверить
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busyKey !== null}
                      onClick={() => startEdit(inst)}
                    >
                      Изменить
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busyKey !== null}
                      onClick={() => void handleDeleteInstance(inst)}
                    >
                      <Icon name="Trash2" className="h-3.5 w-3.5 text-destructive" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <form
            onSubmit={(event) => void handleSaveInstance(event)}
            className="space-y-3 rounded-md border border-border bg-muted/20 p-3"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold">
                {editingId ? `Редактирование «${editingId}»` : "Добавить инстанс YouTrack"}
              </span>
              {editingId && (
                <Button type="button" variant="ghost" size="sm" onClick={resetForm}>
                  Отмена
                </Button>
              )}
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground">Название</label>
                <Input
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder="Work YouTrack"
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground">Base URL</label>
                <Input
                  value={baseUrlInput}
                  onChange={(e) => setBaseUrlInput(e.target.value)}
                  placeholder="https://yt.example.com"
                  required
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">
                Permanent Token{" "}
                {editingId ? "(оставьте пустым, чтобы не менять текущий)" : "(perm:...)"}
              </label>
              <Input
                type="password"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="perm:..."
              />
            </div>

            <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-end sm:justify-between">
              <div className="space-y-1.5">
                <label className="flex items-center gap-2 text-xs">
                  <Checkbox
                    checked={isDefaultInput}
                    onCheckedChange={(checked) => setIsDefaultInput(checked === true)}
                  />
                  <span>Сделать инстансом по умолчанию</span>
                </label>
                <label className="flex items-center gap-2 text-xs">
                  <Checkbox
                    checked={mapUnmappedInput}
                    onCheckedChange={(checked) => setMapUnmappedInput(checked === true)}
                  />
                  <span>
                    Привязать все существующие BB-проекты без маппинга к этому инстансу
                  </span>
                </label>
              </div>

              <Button type="submit" size="sm" disabled={busyKey !== null}>
                {editingId ? "Сохранить" : "Добавить и проверить"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <CardTitle className="text-sm font-medium">
                Маппинг BB-проектов ({state.projects.length})
              </CardTitle>
              <CardDescription>
                Укажите, к какому инстансу и кодам проектов YouTrack относится каждый BB-проект.
                В тредах без проекта или маппинга автолинкификация не угадывает префиксы.
              </CardDescription>
            </div>

            {state.instances.length > 0 && state.projects.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  aria-label="Инстанс для массовой привязки"
                  value={bulkInstanceId}
                  onChange={(e) => setBulkInstanceId(e.target.value)}
                  className="h-7 rounded-md border border-input bg-background px-2 text-xs"
                >
                  {state.instances.map((inst) => (
                    <option key={inst.id} value={inst.id}>
                      {inst.name}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busyKey !== null || unmappedCount === 0 || !bulkInstanceId}
                  onClick={() => void handleBulkAssignUnmapped()}
                >
                  Привязать непривязанные ({unmappedCount})
                </Button>
              </div>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {state.projects.length === 0 ? (
            <p className="text-xs text-muted-foreground">BB-проекты не найдены.</p>
          ) : (
            <ul className="divide-y divide-border">
              {state.projects.map((project) => {
                const draft = mappingDrafts[project.id] ?? { instanceId: "", codes: "" };
                const selectedInst = state.instances.find((i) => i.id === draft.instanceId);
                return (
                  <li
                    key={project.id}
                    className="flex flex-col gap-2 py-2.5 lg:flex-row lg:items-center lg:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{project.name}</p>
                      {project.path && (
                        <p className="truncate text-[11px] text-muted-foreground">
                          {project.path}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label={`Инстанс YouTrack для ${project.name}`}
                        value={draft.instanceId}
                        onChange={(e) =>
                          setMappingDrafts((prev) => ({
                            ...prev,
                            [project.id]: {
                              instanceId: e.target.value,
                              codes: prev[project.id]?.codes ?? "",
                            },
                          }))
                        }
                        className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                      >
                        <option value="">Не привязан</option>
                        {state.instances.map((inst) => (
                          <option key={inst.id} value={inst.id}>
                            {inst.name}
                          </option>
                        ))}
                      </select>

                      <Input
                        aria-label={`Коды проектов YouTrack для ${project.name}`}
                        value={draft.codes}
                        disabled={!draft.instanceId}
                        onChange={(e) =>
                          setMappingDrafts((prev) => ({
                            ...prev,
                            [project.id]: {
                              instanceId: prev[project.id]?.instanceId ?? "",
                              codes: e.target.value,
                            },
                          }))
                        }
                        placeholder={
                          selectedInst && selectedInst.projects.length > 0
                            ? `Все (${selectedInst.projects
                                .filter((p) => !p.archived)
                                .slice(0, 4)
                                .map((p) => p.shortName)
                                .join(", ")})`
                            : "DEV, OPS (пусто = все)"
                        }
                        className="w-44 text-xs font-mono"
                      />

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busyKey === `map:${project.id}`}
                        onClick={() => void handleSaveMapping(project.id, project.name)}
                      >
                        Сохранить
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm font-medium">AI-саммари задач</CardTitle>
          <CardDescription>
            Краткое описание задачи в 2–3 предложения на базе заголовка, описания и последних
            комментариев. Результат кэшируется в SQLite и автоматически обновляется при изменении
            задачи или промпта.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={(event) => void handleSaveSummarySettings(event)} className="space-y-4">
            <label className="flex items-center gap-2 text-xs">
              <Checkbox
                checked={summaryEnabled}
                onCheckedChange={(checked) => setSummaryEnabled(checked === true)}
              />
              <span>Включить автоматическое AI-саммари задач</span>
            </label>

            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">Провайдер и модель</div>
              {providersState.status === "ready" && providersState.providers.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  Нет подключённых AI-провайдеров в BB.
                </p>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <ProviderModelPicker
                    value={{
                      providerId:
                        summaryProviderId ?? providersState.providers[0]?.id ?? "codex",
                      model: summaryModel ?? "",
                      reasoningLevel: summaryReasoningLevel || "low",
                    }}
                    onChange={handlePickerChange}
                    disabled={busyKey !== null}
                  />
                  {summaryProviderId && summaryModel ? (
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {summaryProviderId} / {summaryModel} ({summaryReasoningLevel || "low"})
                    </span>
                  ) : (
                    <span className="text-[11px] text-muted-foreground">
                      Модель не выбрана
                    </span>
                  )}
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs text-muted-foreground">
                  Промпт генерации (оставьте пустым для встроенного)
                </label>
                {summaryPrompt.trim().length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busyKey !== null}
                    onClick={() => setSummaryPrompt("")}
                  >
                    Сбросить на встроенный
                  </Button>
                )}
              </div>
              <textarea
                aria-label="Промпт генерации AI-саммари"
                rows={4}
                value={summaryPrompt}
                onChange={(e) => setSummaryPrompt(e.target.value)}
                placeholder={state.summarySettings.defaultPrompt}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs leading-relaxed placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
            </div>

            <div className="flex items-center justify-end">
              <Button type="submit" size="sm" disabled={busyKey !== null}>
                Сохранить настройки саммари
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/lib/i18n";
import { formatError, parseProjectShortNamesCsv } from "@/lib/resolver";
import type { rpcContract } from "@/lib/rpc-contract";
import type { BbProjectSummary, ProjectMapping, YouTrackInstanceView } from "@/lib/types";

interface MappingDraft {
  instanceId: string;
  codes: string;
}

interface ProjectMappingsCardProps {
  instances: YouTrackInstanceView[];
  projects: BbProjectSummary[];
  mappings: ProjectMapping[];
  onMutated: () => Promise<void>;
}

function getDefaultBulkInstanceId(instances: YouTrackInstanceView[]): string {
  return instances.find((inst) => inst.isDefault)?.id ?? instances[0]?.id ?? "";
}

export function ProjectMappingsCard({
  instances,
  projects,
  mappings,
  onMutated,
}: ProjectMappingsCardProps) {
  const rpc = useRpc<typeof rpcContract>();
  const { t } = useI18n();

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [bulkInstanceId, setBulkInstanceId] = useState(() =>
    getDefaultBulkInstanceId(instances),
  );
  // Only store unsaved per-project edits so background state refreshes never clobber user input.
  const [dirtyDrafts, setDirtyDrafts] = useState<Record<string, MappingDraft>>({});

  useEffect(() => {
    setBulkInstanceId((current) => {
      if (current && instances.some((inst) => inst.id === current)) {
        return current;
      }
      return getDefaultBulkInstanceId(instances);
    });
  }, [instances]);

  function getServerDraft(projectId: string): MappingDraft {
    const mapping = mappings.find((m) => m.bbProjectId === projectId);
    return {
      instanceId: mapping?.instanceId ?? "",
      codes: mapping?.projectShortNames.join(", ") ?? "",
    };
  }

  function updateDraft(projectId: string, patch: Partial<MappingDraft>) {
    setDirtyDrafts((prev) => {
      const base = prev[projectId] ?? getServerDraft(projectId);
      return {
        ...prev,
        [projectId]: { ...base, ...patch },
      };
    });
  }

  async function handleSaveMapping(bbProjectId: string, projectName: string) {
    const draft = dirtyDrafts[bbProjectId] ?? getServerDraft(bbProjectId);
    setBusyKey(`map:${bbProjectId}`);
    try {
      const codes = parseProjectShortNamesCsv(draft.codes);
      await rpc.call("project_mapping_set", {
        bbProjectId,
        instanceId: draft.instanceId || null,
        projectShortNames: draft.instanceId ? codes : [],
      });
      setDirtyDrafts((prev) => {
        if (!(bbProjectId in prev)) return prev;
        const next = { ...prev };
        delete next[bbProjectId];
        return next;
      });
      toast.success(
        draft.instanceId
          ? t("settings.mappings.savedToast", { project: projectName })
          : t("settings.mappings.clearedToast", { project: projectName }),
      );
      await onMutated();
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
        instances.find((inst) => inst.id === bulkInstanceId)?.name ?? bulkInstanceId;
      if (res.assigned.length > 0) {
        setDirtyDrafts((prev) => {
          const next = { ...prev };
          for (const projectId of res.assigned) {
            delete next[projectId];
          }
          return next;
        });
      }
      toast.success(
        t("settings.mappings.bulkToast", {
          assigned: res.assigned.length,
          instance: instName,
          skipped: res.skipped.length,
        }),
      );
      await onMutated();
    } catch (cause) {
      toast.error(formatError(cause));
    } finally {
      setBusyKey(null);
    }
  }

  const mappedProjectIds = new Set(mappings.map((m) => m.bbProjectId));
  const unmappedCount = projects.filter((p) => !mappedProjectIds.has(p.id)).length;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle className="text-sm font-medium">
              {t("settings.mappings.title", { count: projects.length })}
            </CardTitle>
            <CardDescription>{t("settings.mappings.description")}</CardDescription>
          </div>

          {instances.length > 0 && projects.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <select
                aria-label={t("settings.mappings.bulkInstanceAriaLabel")}
                value={bulkInstanceId}
                onChange={(e) => setBulkInstanceId(e.target.value)}
                className="h-7 rounded-md border border-input bg-background px-2 text-xs"
              >
                {instances.map((inst) => (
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
                {t("settings.mappings.bulkMapButton", { count: unmappedCount })}
              </Button>
            </div>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {projects.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("settings.mappings.empty")}</p>
        ) : (
          <ul className="divide-y divide-border">
            {projects.map((project) => {
              const draft = dirtyDrafts[project.id] ?? getServerDraft(project.id);
              const selectedInst = instances.find((i) => i.id === draft.instanceId);
              const activeCodes = selectedInst
                ? selectedInst.projects
                    .filter((p) => !p.archived)
                    .slice(0, 4)
                    .map((p) => p.shortName)
                    .join(", ")
                : "";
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
                      aria-label={t("settings.mappings.instanceAriaLabel", {
                        project: project.name,
                      })}
                      value={draft.instanceId}
                      onChange={(e) =>
                        updateDraft(project.id, { instanceId: e.target.value })
                      }
                      className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                    >
                      <option value="">{t("settings.mappings.unmapped")}</option>
                      {instances.map((inst) => (
                        <option key={inst.id} value={inst.id}>
                          {inst.name}
                        </option>
                      ))}
                    </select>

                    <Input
                      aria-label={t("settings.mappings.codesAriaLabel", {
                        project: project.name,
                      })}
                      value={draft.codes}
                      disabled={!draft.instanceId}
                      onChange={(e) => updateDraft(project.id, { codes: e.target.value })}
                      placeholder={
                        activeCodes
                          ? t("settings.mappings.codesAllPlaceholder", { codes: activeCodes })
                          : t("settings.mappings.codesPlaceholder")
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
                      {t("common.save")}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

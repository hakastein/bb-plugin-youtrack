import { InstancesCard } from "@/components/settings/instances-card";
import { ProjectMappingsCard } from "@/components/settings/project-mappings-card";
import { StartThreadSettingsCard } from "@/components/settings/start-thread-settings-card";
import { SummarySettingsCard } from "@/components/settings/summary-settings-card";
import { useI18n } from "@/lib/i18n";
import { usePluginStateQuery } from "@/lib/queries";
import { formatError } from "@/lib/resolver";

export function YouTrackSettingsSection() {
  const { data: state, error, refetch } = usePluginStateQuery();
  const { t } = useI18n();

  if (error && !state) {
    return (
      <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
        {t("settings.loadError", { error: formatError(error) })}
      </div>
    );
  }

  if (!state) {
    return <p className="text-xs text-muted-foreground">{t("settings.loading")}</p>;
  }

  return (
    <div className="space-y-4">
      <InstancesCard instances={state.instances} onMutated={refetch} />
      <ProjectMappingsCard
        instances={state.instances}
        projects={state.projects}
        mappings={state.mappings}
        onMutated={refetch}
      />
      <StartThreadSettingsCard
        startThreadSettings={state.startThreadSettings}
        onMutated={refetch}
      />
      <SummarySettingsCard summarySettings={state.summarySettings} onMutated={refetch} />
    </div>
  );
}

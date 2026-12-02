import "./app.css";
import {
  definePluginApp,
  experimental_THREAD_ACTION_GROUPS,
  experimental_THREAD_INFO_ROW_GROUPS,
} from "@get-bb/plugin-sdk/app";
import { YouTrackSettingsSection } from "@/components/settings-section";
import {
  ThreadRowIssueBadge,
  ThreadYouTrackContextCardRow,
  ThreadYouTrackHeaderRow,
  ThreadYouTrackTab,
  usePrimaryThreadIssues,
  YouTrackAppOverlay,
  YouTrackDirectiveCard,
  YOUTRACK_ISSUE_TAB,
} from "@/components/thread-surfaces";
import { YouTrackNavPanel } from "@/components/youtrack-nav-panel";
import { mountYouTrackAutolink } from "@/lib/autolink";
import { t } from "@/lib/i18n";
import { threadPickerBridge } from "@/lib/thread-picker-bridge";
import type { ThreadIssueLink } from "@/lib/types";

export default definePluginApp((app) => {
  app.contentScripts.register({
    id: "youtrack-autolink",
    mount({ signal }) {
      return mountYouTrackAutolink({
        signal,
        getLabels: () => ({
          loading: t("autolink.tooltipLoading"),
          hint: t("autolink.tooltipHint"),
          generatingSummary: t("autolink.generatingSummary"),
        }),
      });
    },
  });

  app.slots.experimental_appOverlay({
    id: "youtrack-bridge",
    component: YouTrackAppOverlay,
  });

  app.slots.navPanel({
    id: "youtrack",
    title: "YouTrack",
    icon: "youtrack/youtrack",
    path: "youtrack",
    component: YouTrackNavPanel,
  });

  app.slots.settingsSection({
    id: "youtrack-settings",
    title: "YouTrack",
    description: t("app.settingsDescription"),
    component: YouTrackSettingsSection,
  });

  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "action",
    id: "youtrack-issue",
    title: "YouTrack",
    icon: "youtrack/youtrack",
    component: ThreadYouTrackTab,
    layout: "flush",
    run: ({ experimental_panel }) => {
      experimental_panel.openTab({
        tab: YOUTRACK_ISSUE_TAB,
        title: "YouTrack",
      });
    },
  });

  app.slots.experimental_threadHeaderRow({
    id: "youtrack-issues",
    order: 20,
    component: ThreadYouTrackHeaderRow,
  });

  app.slots.experimental_threadContextCardRow({
    id: "youtrack-issue",
    group: experimental_THREAD_INFO_ROW_GROUPS.pullRequest,
    order: 30,
    component: ThreadYouTrackContextCardRow,
  });

  app.slots.experimental_threadRowMetadata<
    Record<string, ThreadIssueLink | null> | undefined
  >({
    id: "youtrack-issue",
    order: 20,
    useData: usePrimaryThreadIssues,
    component: ThreadRowIssueBadge,
  });

  app.slots.experimental_threadAction({
    id: "youtrack-link",
    title: t("app.linkIssueAction"),
    icon: "youtrack/youtrack",
    group: experimental_THREAD_ACTION_GROUPS.organize,
    order: 50,
    item: ({ thread }) => ({
      label: t("app.linkIssueAction"),
      icon: "youtrack/youtrack",
      run: () => {
        threadPickerBridge.open(thread.id);
      },
    }),
  });

  app.slots.messageDirective({
    id: "youtrack",
    component: YouTrackDirectiveCard,
  });
});

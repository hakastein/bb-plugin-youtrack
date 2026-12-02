import { useCallback, useEffect, useState } from "react";

export type UiLocale = "en" | "ru";
export type MessageParams = Record<string, string | number>;

const EN_MESSAGES = {
  // App slots and actions
  "app.settingsDescription":
    "Configure YouTrack instances, BB project mappings, and optional AI issue summaries.",
  "app.linkIssueAction": "YouTrack: Link issue",

  // Common labels and actions
  "common.save": "Save",
  "common.cancel": "Cancel",
  "common.delete": "Delete",
  "common.edit": "Edit",
  "common.test": "Test",
  "common.retry": "Retry",
  "common.refresh": "Refresh",
  "common.back": "Back",
  "common.close": "Close",
  "common.loading": "Loading…",
  "common.all": "All",
  "common.search": "Search",
  "common.apply": "Apply",

  // Settings shell
  "settings.loading": "Loading settings…",
  "settings.loadError": "Failed to load settings: {error}",

  // Settings: YouTrack instances
  "settings.instances.title": "YouTrack instances ({count})",
  "settings.instances.description":
    "Connect one or more YouTrack servers. Permanent tokens are stored server-side in a 0600 secrets file.",
  "settings.instances.default": "default",
  "settings.instances.tokenSaved": "Token saved",
  "settings.instances.noToken": "No token",
  "settings.instances.user": "User: {name} (@{login})",
  "settings.instances.cachedProjects": "Cached projects: {count}",
  "settings.instances.lastError": "Last error: {error}",
  "settings.instances.addTitle": "Add YouTrack instance",
  "settings.instances.editTitle": "Edit \"{id}\"",
  "settings.instances.name": "Name",
  "settings.instances.namePlaceholder": "Work YouTrack",
  "settings.instances.baseUrl": "Base URL",
  "settings.instances.baseUrlPlaceholder": "https://yt.example.com",
  "settings.instances.token": "Permanent token",
  "settings.instances.tokenKeepHint": "leave blank to keep current",
  "settings.instances.tokenFormatHint": "perm:...",
  "settings.instances.setDefault": "Set as default instance",
  "settings.instances.mapUnmapped": "Map unmapped BB projects to this instance",
  "settings.instances.addAndTest": "Add & test",
  "settings.instances.deleteAriaLabel": "Delete instance {name}",
  "settings.instances.missingFieldsToast": "Enter an instance name and Base URL.",
  "settings.instances.savedToast": "Saved \"{name}\" ({projects} projects)",
  "settings.instances.savedMappedToast":
    "Saved \"{name}\" ({projects} projects, {mapped} mapped)",
  "settings.instances.savedWarningToast":
    "Instance saved, connection check failed: {error}",
  "settings.instances.savedMappedWarningToast":
    "Instance saved ({mapped} mapped), connection check failed: {error}",
  "settings.instances.testSuccessToast":
    "{name}: connected (@{login}, {projects} projects)",
  "settings.instances.testErrorToast": "{name}: {error}",
  "settings.instances.connectionFailed": "Connection failed",
  "settings.instances.deletedToast": "Deleted \"{name}\"",

  // Settings: BB project mappings
  "settings.mappings.title": "BB project mappings ({count})",
  "settings.mappings.description":
    "Map each BB project to a YouTrack instance and optional project codes. Unmapped threads never guess prefixes.",
  "settings.mappings.bulkInstanceAriaLabel": "Instance for bulk mapping",
  "settings.mappings.bulkMapButton": "Map unmapped ({count})",
  "settings.mappings.empty": "No BB projects found",
  "settings.mappings.unmapped": "Unmapped",
  "settings.mappings.instanceAriaLabel": "YouTrack instance for {project}",
  "settings.mappings.codesAriaLabel": "YouTrack project codes for {project}",
  "settings.mappings.codesAllPlaceholder": "All ({codes})",
  "settings.mappings.codesPlaceholder": "DEV, OPS (empty = all)",
  "settings.mappings.savedToast": "Mapping saved for {project}",
  "settings.mappings.clearedToast": "Mapping cleared for {project}",
  "settings.mappings.bulkToast":
    "Mapped {assigned} project(s) to \"{instance}\" (skipped {skipped})",

  // Settings: AI summaries
  "settings.summary.title": "AI issue summaries",
  "settings.summary.description":
    "Generate a 2–3 sentence summary from title, description, and recent comments. Cached in SQLite and refreshed on changes.",
  "settings.summary.enableLabel": "Enable automatic AI summaries",
  "settings.summary.providerModelLabel": "Provider and model",
  "settings.summary.noProviders": "No AI providers configured in BB",
  "settings.summary.noModelSelected": "No model selected",
  "settings.summary.promptLabel": "Summary prompt (blank = default)",
  "settings.summary.promptAriaLabel": "AI summary prompt",
  "settings.summary.resetDefault": "Reset default",
  "settings.summary.saveButton": "Save summary settings",
  "settings.summary.savedToast": "AI summary settings saved",

  // Settings: Start thread template
  "settings.startThread.title": "Start thread template",
  "settings.startThread.description":
    "Initial prompt template when starting a thread from an issue. {{mention}} attaches a YouTrack @-mention on send.",
  "settings.startThread.templateLabel": "Prompt template (blank = Implement {{mention}})",
  "settings.startThread.templateAriaLabel": "Start thread prompt template",
  "settings.startThread.placeholdersLabel": "Placeholders (click to insert)",
  "settings.startThread.previewLabel": "Preview",
  "settings.startThread.resetDefault": "Reset default",
  "settings.startThread.saveButton": "Save template",
  "settings.startThread.savedToast": "Start thread template saved",

  // Navigation panel
  "nav.allCount": "All ({count})",
  "nav.list": "List",
  "nav.board": "Board",
  "nav.queryPlaceholder": "YouTrack query, e.g. project: DEV Assignee: me #Unresolved",
  "nav.saveFilter": "Save filter",
  "nav.preset.assignedToMe": "Assigned to me",
  "nav.preset.reportedByMe": "Reported by me",
  "nav.preset.unresolved": "Unresolved",
  "nav.filter.dialogTitle": "Save filter",
  "nav.filter.dialogDescription":
    "Saved filters appear next to presets in the YouTrack panel.",
  "nav.filter.nameLabel": "Name",
  "nav.filter.namePlaceholder": "Open bugs",
  "nav.filter.queryLabel": "YouTrack query",
  "nav.filter.queryPlaceholder": "project: DEV Type: Bug #Unresolved",
  "nav.filter.scopeLabel": "Scope",
  "nav.filter.scopeAriaLabel": "Filter scope",
  "nav.filter.allInstances": "All instances",
  "nav.filter.emptyQuery": "(empty query)",
  "nav.filter.deleteAriaLabel": "Delete filter {name}",
  "nav.filter.missingNameToast": "Enter a filter name.",
  "nav.filter.savedToast": "Saved filter \"{name}\"",
  "nav.filter.deletedToast": "Deleted filter \"{name}\"",
  "nav.emptyInstancesTitle": "No YouTrack instances connected",
  "nav.emptyInstancesDescription":
    "Add a server with a Permanent Token in Settings → YouTrack.",
  "nav.loadingIssues": "Loading issues…",
  "nav.noMatches": "No issues matched {query}",
  "nav.emptyQueryShort": "(empty)",
  "nav.noState": "No state",

  // Issue detail view
  "issue.loading": "Loading {id}…",
  "issue.loadError": "Failed to load {id}",
  "issue.loadErrorReason": "Failed to load {id}: {error}",
  "issue.backToList": "Back to list",
  "issue.refreshTitle": "Refresh from YouTrack",
  "issue.openInYouTrack": "Open in YouTrack",
  "issue.startThread": "Start thread",
  "issue.cachedNotice": "Cached version ({error})",
  "issue.summary.title": "Summary",
  "issue.summary.stale": "stale",
  "issue.summary.generate": "Generate",
  "issue.summary.refresh": "Refresh",
  "issue.summary.generating": "Generating…",
  "issue.summary.generatingBody": "Generating summary…",
  "issue.summary.empty": "No summary yet",
  "issue.description": "Description",
  "issue.noDescription": "No description",
  "issue.attachments": "Attachments ({count})",
  "issue.links": "Links & subtasks ({count})",
  "issue.linkedThreads": "Linked threads ({count})",
  "issue.linkedThreadsEmpty": "No linked threads",
  "issue.comments": "Comments ({count})",
  "issue.reporter": "Reporter",
  "issue.resolved": "Resolved",

  // Start thread dialog
  "startThread.title": "Start thread for {id}",
  "startThread.description":
    "Choose a BB project, model, and environment. The issue links to the new thread automatically.",
  "startThread.linkFailed": "Thread created, failed to link {id}: {error}",

  // Thread surfaces and directive card
  "thread.dialogTitle": "YouTrack for this thread",
  "thread.dialogDescription":
    "Link an issue by ID or URL, or bind an instance for autolinks.",
  "thread.linkIssueLabel": "Link issue",
  "thread.instanceAriaLabel": "YouTrack instance",
  "thread.issueRefPlaceholder": "DEV-123 or https://yt.example.com/issue/DEV-123",
  "thread.linkButton": "Link",
  "thread.linkedIssues": "Linked issues",
  "thread.makePrimary": "Make primary",
  "thread.detachAriaLabel": "Detach {id}",
  "thread.bindingLabel": "Explicit instance binding (for threads without a project)",
  "thread.bindingAriaLabel": "Thread instance binding",
  "thread.bindingNoneOption": "Use project mapping / none",
  "thread.bindingCodesPlaceholder": "Project codes (DEV, OPS)",
  "thread.chipAddIssue": "Issue",
  "thread.contextCardLink": "Link YouTrack issue",
  "thread.emptyTab": "No issues linked to this thread",
  "thread.directiveLoading": "Loading…",
  "thread.directiveOpenAriaLabel": "Open {id} in YouTrack",
  "thread.directiveSummarize": "Summarize",
  "thread.directiveSummarizing": "Generating summary…",
  "thread.linkedToast": "Issue linked",
  "thread.bindingSavedToast": "Thread binding saved",
  "thread.bindingClearedToast": "Thread binding cleared",

  // Autolink tooltip
  "autolink.tooltipLoading": "Loading…",
  "autolink.tooltipHint": "Click to open · Cmd/Ctrl+Click for YouTrack",
  "autolink.generatingSummary": "Generating summary…",
} as const;

export type MessageKey = keyof typeof EN_MESSAGES;

export const MESSAGES: Record<UiLocale, Record<MessageKey, string>> = {
  en: EN_MESSAGES,
  ru: {
    // App slots and actions
    "app.settingsDescription":
      "Инстансы YouTrack, привязки проектов BB и ИИ-резюме задач.",
    "app.linkIssueAction": "YouTrack: Привязать задачу",

    // Common labels and actions
    "common.save": "Сохранить",
    "common.cancel": "Отмена",
    "common.delete": "Удалить",
    "common.edit": "Изменить",
    "common.test": "Проверить",
    "common.retry": "Повторить",
    "common.refresh": "Обновить",
    "common.back": "Назад",
    "common.close": "Закрыть",
    "common.loading": "Загрузка…",
    "common.all": "Все",
    "common.search": "Найти",
    "common.apply": "Применить",

    // Settings shell
    "settings.loading": "Загрузка настроек…",
    "settings.loadError": "Не удалось загрузить настройки: {error}",

    // Settings: YouTrack instances
    "settings.instances.title": "Инстансы YouTrack ({count})",
    "settings.instances.description":
      "Подключите один или несколько серверов YouTrack. Постоянные токены хранятся на сервере в файле секретов (0600).",
    "settings.instances.default": "по умолчанию",
    "settings.instances.tokenSaved": "Токен сохранён",
    "settings.instances.noToken": "Нет токена",
    "settings.instances.user": "Пользователь: {name} (@{login})",
    "settings.instances.cachedProjects": "Проектов в кеше: {count}",
    "settings.instances.lastError": "Последняя ошибка: {error}",
    "settings.instances.addTitle": "Добавить инстанс YouTrack",
    "settings.instances.editTitle": "Редактировать «{id}»",
    "settings.instances.name": "Название",
    "settings.instances.namePlaceholder": "Рабочий YouTrack",
    "settings.instances.baseUrl": "Базовый URL",
    "settings.instances.baseUrlPlaceholder": "https://yt.example.com",
    "settings.instances.token": "Постоянный токен",
    "settings.instances.tokenKeepHint": "оставьте пустым, чтобы сохранить текущий",
    "settings.instances.tokenFormatHint": "perm:...",
    "settings.instances.setDefault": "Сделать инстансом по умолчанию",
    "settings.instances.mapUnmapped":
      "Привязать непривязанные проекты BB к этому инстансу",
    "settings.instances.addAndTest": "Добавить и проверить",
    "settings.instances.deleteAriaLabel": "Удалить инстанс {name}",
    "settings.instances.missingFieldsToast": "Укажите название инстанса и базовый URL.",
    "settings.instances.savedToast": "Инстанс «{name}» сохранён (проектов: {projects})",
    "settings.instances.savedMappedToast":
      "Инстанс «{name}» сохранён (проектов: {projects}, привязано: {mapped})",
    "settings.instances.savedWarningToast":
      "Инстанс сохранён, проверка подключения не прошла: {error}",
    "settings.instances.savedMappedWarningToast":
      "Инстанс сохранён (привязано: {mapped}), проверка подключения не прошла: {error}",
    "settings.instances.testSuccessToast":
      "{name}: подключено (@{login}, проектов: {projects})",
    "settings.instances.testErrorToast": "{name}: {error}",
    "settings.instances.connectionFailed": "Ошибка подключения",
    "settings.instances.deletedToast": "Инстанс «{name}» удалён",

    // Settings: BB project mappings
    "settings.mappings.title": "Привязки проектов BB ({count})",
    "settings.mappings.description":
      "Привяжите проекты BB к инстансу YouTrack и кодам проектов. В непривязанных тредах автоссылки не угадываются.",
    "settings.mappings.bulkInstanceAriaLabel": "Инстанс для массовой привязки",
    "settings.mappings.bulkMapButton": "Привязать непривязанные ({count})",
    "settings.mappings.empty": "Проекты BB не найдены",
    "settings.mappings.unmapped": "Не привязан",
    "settings.mappings.instanceAriaLabel": "Инстанс YouTrack для {project}",
    "settings.mappings.codesAriaLabel": "Коды проектов YouTrack для {project}",
    "settings.mappings.codesAllPlaceholder": "Все ({codes})",
    "settings.mappings.codesPlaceholder": "DEV, OPS (пусто = все)",
    "settings.mappings.savedToast": "Привязка сохранена: {project}",
    "settings.mappings.clearedToast": "Привязка сброшена: {project}",
    "settings.mappings.bulkToast":
      "Привязано к «{instance}»: {assigned} (пропущено: {skipped})",

    // Settings: AI summaries
    "settings.summary.title": "ИИ-резюме задач",
    "settings.summary.description":
      "Резюме из 2–3 предложений по заголовку, описанию и комментариям. Кешируется в SQLite и обновляется при изменениях.",
    "settings.summary.enableLabel": "Включить автоматические ИИ-резюме",
    "settings.summary.providerModelLabel": "Провайдер и модель",
    "settings.summary.noProviders": "Провайдеры ИИ не настроены",
    "settings.summary.noModelSelected": "Модель не выбрана",
    "settings.summary.promptLabel": "Промпт резюме (пусто = по умолчанию)",
    "settings.summary.promptAriaLabel": "Промпт для ИИ-резюме",
    "settings.summary.resetDefault": "Сбросить",
    "settings.summary.saveButton": "Сохранить настройки",
    "settings.summary.savedToast": "Настройки ИИ-резюме сохранены",

    // Settings: Start thread template
    "settings.startThread.title": "Шаблон старта треда",
    "settings.startThread.description":
      "Шаблон стартового промпта при создании треда из задачи. {{mention}} при отправке превращается в @-упоминание YouTrack.",
    "settings.startThread.templateLabel": "Шаблон промпта (пусто = Implement {{mention}})",
    "settings.startThread.templateAriaLabel": "Шаблон промпта старта треда",
    "settings.startThread.placeholdersLabel": "Плейсхолдеры (клик — вставить)",
    "settings.startThread.previewLabel": "Предпросмотр",
    "settings.startThread.resetDefault": "Сбросить",
    "settings.startThread.saveButton": "Сохранить шаблон",
    "settings.startThread.savedToast": "Шаблон старта треда сохранён",

    // Navigation panel
    "nav.allCount": "Все ({count})",
    "nav.list": "Список",
    "nav.board": "Доска",
    "nav.queryPlaceholder":
      "Запрос YouTrack, напр. project: DEV Assignee: me #Unresolved",
    "nav.saveFilter": "Сохранить фильтр",
    "nav.preset.assignedToMe": "Назначенные мне",
    "nav.preset.reportedByMe": "Созданные мной",
    "nav.preset.unresolved": "Нерешённые",
    "nav.filter.dialogTitle": "Сохранить фильтр",
    "nav.filter.dialogDescription":
      "Сохранённые фильтры отображаются рядом с пресетами в панели YouTrack.",
    "nav.filter.nameLabel": "Название",
    "nav.filter.namePlaceholder": "Открытые баги",
    "nav.filter.queryLabel": "Запрос YouTrack",
    "nav.filter.queryPlaceholder": "project: DEV Type: Bug #Unresolved",
    "nav.filter.scopeLabel": "Область",
    "nav.filter.scopeAriaLabel": "Область фильтра",
    "nav.filter.allInstances": "Все инстансы",
    "nav.filter.emptyQuery": "(пустой запрос)",
    "nav.filter.deleteAriaLabel": "Удалить фильтр {name}",
    "nav.filter.missingNameToast": "Введите название фильтра.",
    "nav.filter.savedToast": "Фильтр «{name}» сохранён",
    "nav.filter.deletedToast": "Фильтр «{name}» удалён",
    "nav.emptyInstancesTitle": "Нет подключённых инстансов YouTrack",
    "nav.emptyInstancesDescription":
      "Добавьте сервер с постоянным токеном в Настройки → YouTrack.",
    "nav.loadingIssues": "Загрузка задач…",
    "nav.noMatches": "Нет задач по запросу {query}",
    "nav.emptyQueryShort": "(пусто)",
    "nav.noState": "Без статуса",

    // Issue detail view
    "issue.loading": "Загрузка {id}…",
    "issue.loadError": "Не удалось загрузить {id}",
    "issue.loadErrorReason": "Не удалось загрузить {id}: {error}",
    "issue.backToList": "К списку",
    "issue.refreshTitle": "Обновить из YouTrack",
    "issue.openInYouTrack": "Открыть в YouTrack",
    "issue.startThread": "Начать тред",
    "issue.cachedNotice": "Версия из кеша ({error})",
    "issue.summary.title": "Резюме",
    "issue.summary.stale": "устарело",
    "issue.summary.generate": "Сгенерировать",
    "issue.summary.refresh": "Обновить",
    "issue.summary.generating": "Генерация…",
    "issue.summary.generatingBody": "Генерация резюме…",
    "issue.summary.empty": "Резюме ещё не создано",
    "issue.description": "Описание",
    "issue.noDescription": "Нет описания",
    "issue.attachments": "Вложения ({count})",
    "issue.links": "Связи и подзадачи ({count})",
    "issue.linkedThreads": "Связанные треды ({count})",
    "issue.linkedThreadsEmpty": "Нет связанных тредов",
    "issue.comments": "Комментарии ({count})",
    "issue.reporter": "Автор",
    "issue.resolved": "Решена",

    // Start thread dialog
    "startThread.title": "Начать тред по {id}",
    "startThread.description":
      "Выберите проект BB, модель и окружение. Задача привяжется к новому треду автоматически.",
    "startThread.linkFailed": "Тред создан, не удалось привязать {id}: {error}",

    // Thread surfaces and directive card
    "thread.dialogTitle": "YouTrack в этом треде",
    "thread.dialogDescription":
      "Привяжите задачу по ID или URL либо укажите инстанс для автоссылок.",
    "thread.linkIssueLabel": "Привязать задачу",
    "thread.instanceAriaLabel": "Инстанс YouTrack",
    "thread.issueRefPlaceholder": "DEV-123 или https://yt.example.com/issue/DEV-123",
    "thread.linkButton": "Привязать",
    "thread.linkedIssues": "Привязанные задачи",
    "thread.makePrimary": "Сделать основной",
    "thread.detachAriaLabel": "Отвязать {id}",
    "thread.bindingLabel": "Привязка инстанса (для тредов без проекта)",
    "thread.bindingAriaLabel": "Привязка инстанса треда",
    "thread.bindingNoneOption": "Из привязки проекта / нет",
    "thread.bindingCodesPlaceholder": "Коды проектов (DEV, OPS)",
    "thread.chipAddIssue": "Задача",
    "thread.contextCardLink": "Привязать задачу YouTrack",
    "thread.emptyTab": "К треду не привязаны задачи",
    "thread.directiveLoading": "Загрузка…",
    "thread.directiveOpenAriaLabel": "Открыть {id} в YouTrack",
    "thread.directiveSummarize": "Резюмировать",
    "thread.directiveSummarizing": "Генерация резюме…",
    "thread.linkedToast": "Задача привязана",
    "thread.bindingSavedToast": "Привязка треда сохранена",
    "thread.bindingClearedToast": "Привязка треда сброшена",

    // Autolink tooltip
    "autolink.tooltipLoading": "Загрузка…",
    "autolink.tooltipHint": "Клик — открыть · Cmd/Ctrl+клик — YouTrack",
    "autolink.generatingSummary": "Генерация резюме…",
  },
};

function normalizeLocaleCandidate(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

function isRussianTag(tag: string | null): boolean {
  return Boolean(tag && (tag === "ru" || tag.startsWith("ru-") || tag.startsWith("ru_")));
}

function resolveSystemLocaleCandidate(): string | null {
  if (typeof navigator !== "undefined") {
    const nav = normalizeLocaleCandidate(navigator.languages?.[0] ?? navigator.language);
    if (nav) return nav;
  }
  try {
    return normalizeLocaleCandidate(Intl.DateTimeFormat().resolvedOptions().locale);
  } catch {
    return null;
  }
}

// Prefers an explicit non-default <html lang> override, then falls back to OS/browser locale
// so BB's default <html lang="en"> never masks the user's system language.
export function resolveUiLocale(override?: string | null): UiLocale {
  const explicit = normalizeLocaleCandidate(override);
  if (explicit) {
    return isRussianTag(explicit) ? "ru" : "en";
  }

  const docLang =
    typeof document !== "undefined"
      ? normalizeLocaleCandidate(document.documentElement?.lang)
      : null;
  if (isRussianTag(docLang)) {
    return "ru";
  }

  const systemLocale = resolveSystemLocaleCandidate();
  if (isRussianTag(systemLocale)) {
    return "ru";
  }

  return "en";
}

export function formatMessage(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : match,
  );
}

export function translate(
  locale: UiLocale,
  key: MessageKey,
  params?: MessageParams,
): string {
  const catalog = MESSAGES[locale] ?? MESSAGES.en;
  const template = catalog[key] ?? MESSAGES.en[key];
  return formatMessage(template, params);
}

export function t(key: MessageKey, params?: MessageParams): string {
  return translate(resolveUiLocale(), key, params);
}

export function useI18n(): {
  locale: UiLocale;
  t: (key: MessageKey, params?: MessageParams) => string;
} {
  const [locale, setLocale] = useState<UiLocale>(() => resolveUiLocale());

  useEffect(() => {
    const syncLocale = () => {
      setLocale(resolveUiLocale());
    };
    syncLocale();

    let observer: MutationObserver | null = null;
    if (
      typeof document !== "undefined" &&
      document.documentElement &&
      typeof MutationObserver !== "undefined"
    ) {
      observer = new MutationObserver(syncLocale);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["lang"],
      });
    }

    if (typeof window !== "undefined") {
      window.addEventListener("languagechange", syncLocale);
    }

    return () => {
      observer?.disconnect();
      if (typeof window !== "undefined") {
        window.removeEventListener("languagechange", syncLocale);
      }
    };
  }, []);

  const translateForLocale = useCallback(
    (key: MessageKey, params?: MessageParams) => translate(locale, key, params),
    [locale],
  );

  return { locale, t: translateForLocale };
}

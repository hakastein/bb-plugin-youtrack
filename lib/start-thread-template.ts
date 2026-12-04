import type { NewThreadRequest } from "@get-bb/plugin-sdk/app";
import { encodeWireMentionItemId, YOUTRACK_MENTION_PROVIDER_ID } from "./resolver";
import type { YouTrackIssueDetail } from "./types";

type StartThreadPromptInput = NewThreadRequest["input"][number];

export const DEFAULT_START_THREAD_TEMPLATE = "Implement {{mention}}";

export interface StartThreadPlaceholder {
  readonly token: string;
  readonly insertText: string;
}

export const START_THREAD_PLACEHOLDERS: readonly StartThreadPlaceholder[] = [
  { token: "{{mention}}", insertText: "{{mention}}" },
  { token: "{{url}}", insertText: "{{url}}" },
  { token: "{{id}}", insertText: "{{id}}" },
  { token: "{{summary}}", insertText: "{{summary}}" },
  { token: "{{description}}", insertText: "{{description}}" },
  { token: "{{state}}", insertText: "{{state}}" },
  { token: "{{type}}", insertText: "{{type}}" },
  { token: "{{priority}}", insertText: "{{priority}}" },
  { token: "{{assignee}}", insertText: "{{assignee}}" },
  { token: "{{reporter}}", insertText: "{{reporter}}" },
  { token: "{{project}}", insertText: "{{project}}" },
  { token: "{{instance}}", insertText: "{{instance}}" },
  { token: "{{instanceId}}", insertText: "{{instanceId}}" },
  { token: "{{tags}}", insertText: "{{tags}}" },
  { token: "{{links}}", insertText: "{{links}}" },
  { token: "{{aiSummary}}", insertText: "{{aiSummary}}" },
  { token: "{{field:Name}}", insertText: "{{field:Name}}" },
];

export const SAMPLE_START_THREAD_ISSUE: YouTrackIssueDetail = {
  instanceId: "work",
  instanceName: "Work YouTrack",
  id: "DEV-123",
  summary: "Fix OAuth callback redirect",
  projectShortName: "DEV",
  state: "In Progress",
  type: "Bug",
  priority: "Major",
  assignee: "Alice",
  reporter: "Bob",
  resolved: false,
  updatedAt: null,
  createdAt: null,
  url: "https://yt.example.com/issue/DEV-123",
  description: "Callback drops the state query parameter after login.",
  renderedDescription: "Callback drops the state query parameter after login.",
  tags: ["auth", "backend"],
  customFields: [
    { name: "State", value: "In Progress", color: null },
    { name: "Sprint", value: "2026-W48", color: null },
  ],
  links: [
    {
      direction: "INWARD",
      linkType: "subtask of",
      issueId: "DEV-100",
      summary: "Auth overhaul",
      resolved: false,
      url: "https://yt.example.com/issue/DEV-100",
    },
  ],
  comments: [],
  attachments: [],
  aiSummary: "OAuth callback loses the state query parameter after login.",
};

export function getEffectiveStartThreadTemplate(
  customTemplate: string | null | undefined,
): string {
  const trimmed = customTemplate?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : DEFAULT_START_THREAD_TEMPLATE;
}

function formatIssueLinks(issue: YouTrackIssueDetail): string {
  return issue.links
    .map((link) => {
      const done = link.resolved ? " [resolved]" : "";
      return `- ${link.linkType}: ${link.issueId} ${link.summary}${done}`;
    })
    .join("\n");
}

function resolvePlaceholder(issue: YouTrackIssueDetail, rawKey: string): string | null {
  const key = rawKey.trim();
  if (key.toLowerCase().startsWith("field:")) {
    const fieldName = key.slice("field:".length).trim().toLowerCase();
    if (!fieldName) return "";
    const match = issue.customFields.find((f) => f.name.trim().toLowerCase() === fieldName);
    return match?.value?.trim() ?? "";
  }

  switch (key) {
    case "mention":
      return `@${issue.id}`;
    case "url":
      return issue.url;
    case "id":
      return issue.id;
    case "summary":
      return issue.summary;
    case "description":
      return issue.description.trim();
    case "state":
      return issue.state ?? "";
    case "type":
      return issue.type ?? "";
    case "priority":
      return issue.priority ?? "";
    case "assignee":
      return issue.assignee ?? "";
    case "reporter":
      return issue.reporter ?? "";
    case "project":
      return issue.projectShortName;
    case "instance":
      return issue.instanceName;
    case "instanceId":
      return issue.instanceId;
    case "tags":
      return issue.tags.join(", ");
    case "links":
      return formatIssueLinks(issue);
    case "aiSummary":
      return issue.aiSummary?.trim() ?? "";
    default:
      return null;
  }
}

export function renderStartThreadPrompt(
  issue: YouTrackIssueDetail,
  customTemplate?: string | null,
): string {
  const template = getEffectiveStartThreadTemplate(customTemplate);
  const rendered = template.replace(
    /\{\{\s*([a-zA-Z0-9_]+(?::[^}]+)?)\s*\}\}/g,
    (full, key: string) => {
      const resolved = resolvePlaceholder(issue, key);
      return resolved === null ? full : resolved;
    },
  );

  return rendered
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// A draft ending in an @-token opens the composer's mention menu on load; the trailing space keeps it closed.
export function renderStartThreadDraft(
  issue: YouTrackIssueDetail,
  customTemplate?: string | null,
): string {
  const prompt = renderStartThreadPrompt(issue, customTemplate);
  return /@\S+$/.test(prompt) ? `${prompt} ` : prompt;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Converts plain `@ISSUE-ID` tokens in submitted prompt blocks into live BB plugin mentions.
export function attachStartThreadIssueMentions(
  input: readonly StartThreadPromptInput[],
  issue: Pick<YouTrackIssueDetail, "instanceId" | "id">,
  pluginId: string,
  providerId = YOUTRACK_MENTION_PROVIDER_ID,
): StartThreadPromptInput[] {
  const token = `@${issue.id}`;
  const pattern = new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(token)}(?![A-Za-z0-9_-])`, "gi");
  const wireItemId = encodeWireMentionItemId(issue.instanceId, issue.id, providerId);
  const icon = `${pluginId}/youtrack`;

  return input.map((block) => {
    if (block.type !== "text" || !block.text) return block;

    const existing = block.mentions ?? [];
    const added: typeof existing = [];
    for (const match of block.text.matchAll(pattern)) {
      const start = match.index;
      if (start === undefined) continue;
      const end = start + match[0].length;
      const overlaps = existing.some((m) => start < m.end && end > m.start);
      if (overlaps) continue;
      added.push({
        start,
        end,
        resource: {
          kind: "plugin",
          pluginId,
          itemId: wireItemId,
          label: issue.id,
          icon,
        },
      });
    }

    if (added.length === 0) return block;
    return {
      ...block,
      mentions: [...existing, ...added].sort((a, b) => a.start - b.start),
    };
  });
}

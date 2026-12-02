import { createHash } from "node:crypto";
import type { IssueAiSummary, SummarySettings, YouTrackIssueDetail } from "./types";

export const DEFAULT_SUMMARY_REASONING_LEVEL = "low";

/**
 * Issues whose description + comments are already concise (within these limits)
 * are displayed directly without spawning an LLM summarization thread.
 */
export const SHORT_ISSUE_MAX_CHARS = 700;
export const SHORT_ISSUE_MAX_COMMENTS = 2;

export const DEFAULT_SUMMARY_PROMPT =
  "Дай краткое саммари задачи YouTrack в 2–3 лаконичных предложениях на языке самой задачи: суть проблемы или цели, ключевые детали и актуальный статус/контекст из последних комментариев. Пиши сплошным текстом без заголовков, списков, markdown-разметки и вводных фраз.";

/**
 * Returns the issue's own concise text when the issue is already short enough
 * not to need LLM summarization (e.g. short description + up to 2 short
 * comments). Returns `null` when the issue is long enough to warrant AI
 * summarization.
 */
export function buildDirectShortSummary(issue: YouTrackIssueDetail): string | null {
  const nonEmptyComments = issue.comments
    .map((c) => c.text.trim())
    .filter((text) => text.length > 0);
  if (nonEmptyComments.length > SHORT_ISSUE_MAX_COMMENTS) {
    return null;
  }

  const description = issue.description.trim();
  const parts: string[] = [];
  if (description) parts.push(description);
  for (const comment of nonEmptyComments) {
    parts.push(comment);
  }

  const combined = parts.join("\n\n").trim();
  if (combined.length > SHORT_ISSUE_MAX_CHARS) {
    return null;
  }
  return combined;
}

export function getEffectiveSummaryPrompt(customPrompt: string | null | undefined): string {
  const trimmed = customPrompt?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : DEFAULT_SUMMARY_PROMPT;
}

export function computePromptHash(customPrompt: string | null | undefined): string {
  const effective = getEffectiveSummaryPrompt(customPrompt);
  return createHash("sha256").update(effective).digest("hex").slice(0, 16);
}

export function isIssueSummaryCurrent(
  cached: IssueAiSummary,
  issueUpdatedAt: number | null,
  settings: SummarySettings,
): boolean {
  if (cached.promptHash !== computePromptHash(settings.prompt)) return false;
  if (settings.providerId && cached.providerId !== settings.providerId) return false;
  if (settings.model && cached.model !== settings.model) return false;
  if (issueUpdatedAt !== null && cached.issueUpdatedAt !== issueUpdatedAt) return false;
  return true;
}

export function buildIssueSummaryPrompt(
  issue: YouTrackIssueDetail,
  customPrompt: string | null | undefined,
): string {
  const instructions = getEffectiveSummaryPrompt(customPrompt);
  const lines: string[] = [
    instructions,
    "",
    "Не вызывай никаких инструментов и команд, не обращайся к файлам или сети — отвечай сразу, опираясь только на данные задачи ниже.",
    "",
    "--- ДАННЫЕ ЗАДАЧИ ---",
    `ID: ${issue.id}`,
    `Заголовок: ${issue.summary}`,
  ];

  const meta = [
    issue.state ? `Статус: ${issue.state}` : null,
    issue.type ? `Тип: ${issue.type}` : null,
    issue.priority ? `Приоритет: ${issue.priority}` : null,
    issue.assignee ? `Исполнитель: ${issue.assignee}` : null,
    issue.reporter ? `Автор: ${issue.reporter}` : null,
    issue.tags.length > 0 ? `Теги: ${issue.tags.join(", ")}` : null,
  ].filter(Boolean);
  if (meta.length > 0) {
    lines.push(meta.join(" | "));
  }

  const description = issue.description.trim();
  if (description) {
    lines.push("", "Описание:", description.slice(0, 6000));
  }

  if (issue.links.length > 0) {
    lines.push("", "Связанные задачи:");
    for (const link of issue.links.slice(0, 10)) {
      lines.push(`- ${link.linkType}: ${link.issueId} ${link.summary}`);
    }
  }

  if (issue.comments.length > 0) {
    const recentComments = issue.comments.slice(-5);
    lines.push("", `Последние комментарии (${recentComments.length} из ${issue.comments.length}):`);
    let budget = 3000;
    for (const comment of recentComments) {
      if (budget <= 0) break;
      const body = comment.text.trim().slice(0, Math.min(800, budget));
      if (!body) continue;
      lines.push(`- ${comment.author}: ${body}`);
      budget -= body.length;
    }
  }

  return lines.join("\n");
}

export function normalizeGeneratedSummary(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

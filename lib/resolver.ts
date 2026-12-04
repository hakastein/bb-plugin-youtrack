import type { StoredInstanceRow, YouTrackStore } from "./store";
import {
  INSTANCE_ID_REGEX,
  ISSUE_ID_REGEX,
  PROJECT_SHORT_NAME_REGEX,
  type ResolvedThreadScope,
  type YouTrackAttachment,
  type YouTrackIssueDetail,
} from "./types";

const MAX_MENTION_DESCRIPTION_CHARS = 5000;

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid YouTrack base URL: ${JSON.stringify(raw)}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`YouTrack base URL must use http:// or https://: ${JSON.stringify(raw)}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("YouTrack base URL must not contain embedded credentials.");
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${cleanPath}`;
}

export function slugifyInstanceId(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 48);
  if (!slug || !INSTANCE_ID_REGEX.test(slug)) {
    throw new Error(`Invalid instance ID: ${JSON.stringify(raw)}`);
  }
  return slug;
}

export function normalizeIssueId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!ISSUE_ID_REGEX.test(trimmed)) return null;
  const dash = trimmed.lastIndexOf("-");
  return `${trimmed.slice(0, dash).toUpperCase()}-${trimmed.slice(dash + 1)}`;
}

export function normalizeProjectShortNames(codes: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of codes) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (!PROJECT_SHORT_NAME_REGEX.test(trimmed)) {
      throw new Error(`Invalid YouTrack project code: ${JSON.stringify(raw)}`);
    }
    const key = trimmed.toUpperCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(trimmed);
    }
  }
  return result;
}

export function parseProjectShortNamesCsv(raw: string): string[] {
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

export function getIssueProjectPrefix(issueId: string): string {
  const dash = issueId.lastIndexOf("-");
  return dash > 0 ? issueId.slice(0, dash) : "";
}

export function buildIssueUrl(baseUrl: string, issueId: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/issue/${encodeURIComponent(issueId)}`;
}

export function makeIssueKey(instanceId: string, issueId: string): string {
  return `${instanceId}::${issueId}`;
}

export function formatError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export interface ParsedIssueReference {
  instanceId: string;
  issueId: string;
  url: string;
}

// Only matches URLs whose origin and base path belong to a configured instance.
export function parseIssueUrl(
  rawUrl: string,
  instances: readonly Pick<StoredInstanceRow, "id" | "baseUrl">[],
): ParsedIssueReference | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }

  for (const instance of instances) {
    let base: URL;
    try {
      base = new URL(instance.baseUrl);
    } catch {
      continue;
    }
    if (parsed.origin !== base.origin) continue;
    const basePath = base.pathname.replace(/\/+$/, "");
    if (basePath && !parsed.pathname.startsWith(`${basePath}/`)) continue;
    const relPath = basePath ? parsed.pathname.slice(basePath.length) : parsed.pathname;
    const match = relPath.match(/^\/issues?\/([A-Za-z][A-Za-z0-9_]*-\d+)(?:\/|$)/);
    if (!match?.[1]) continue;
    const issueId = normalizeIssueId(match[1]);
    if (!issueId) continue;
    return {
      instanceId: instance.id,
      issueId,
      url: buildIssueUrl(instance.baseUrl, issueId),
    };
  }

  return null;
}

export function extractIssueUrlsFromText(
  text: string,
  instances: readonly Pick<StoredInstanceRow, "id" | "baseUrl">[],
): ParsedIssueReference[] {
  if (!text || instances.length === 0) return [];
  const urlRegex = /https?:\/\/[^\s<>()"'[\]]+/gi;
  const matches = text.match(urlRegex) ?? [];
  const results: ParsedIssueReference[] = [];
  const seen = new Set<string>();

  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?]+$/, "");
    const parsed = parseIssueUrl(cleaned, instances);
    if (!parsed) continue;
    const key = makeIssueKey(parsed.instanceId, parsed.issueId);
    if (!seen.has(key)) {
      seen.add(key);
      results.push(parsed);
    }
  }
  return results;
}

// Requires an explicit prefix allowlist so non-issue tokens like UTF-8 never match.
export function extractIssueIdFromBranch(
  branchName: string | null | undefined,
  allowedShortNames: readonly string[],
): string | null {
  if (!branchName || allowedShortNames.length === 0) return null;
  const canonicalByUpper = new Map<string, string>();
  for (const code of allowedShortNames) {
    const trimmed = code.trim();
    if (trimmed) {
      canonicalByUpper.set(trimmed.toUpperCase(), trimmed);
    }
  }
  if (canonicalByUpper.size === 0) return null;

  const regex = /(?:^|[^A-Za-z0-9_])([A-Za-z][A-Za-z0-9_]*)-(\d+)(?=$|[^0-9])/g;
  for (const match of branchName.matchAll(regex)) {
    const rawPrefix = match[1];
    const num = match[2];
    if (!rawPrefix || !num) continue;
    const canonical = canonicalByUpper.get(rawPrefix.toUpperCase());
    if (canonical) {
      return `${canonical}-${num}`;
    }
  }
  return null;
}

export function getEffectiveProjectCodes(
  store: YouTrackStore,
  instanceId: string,
  explicitShortNames: readonly string[],
): string[] {
  if (explicitShortNames.length > 0) {
    return [...explicitShortNames];
  }
  const cached = store.listInstanceProjects(instanceId);
  return cached.filter((p) => !p.archived).map((p) => p.shortName);
}

// Resolution order: thread binding -> attached issue -> project mapping -> null (never defaults).
export function resolveThreadScope(args: {
  threadId: string | null;
  projectId: string | null;
  store: YouTrackStore;
}): ResolvedThreadScope | null {
  const { threadId, projectId, store } = args;

  if (threadId) {
    const binding = store.getThreadBinding(threadId);
    if (binding) {
      const instance = store.getInstance(binding.instanceId);
      if (instance) {
        return {
          source: "thread-binding",
          instanceId: instance.id,
          instanceName: instance.name,
          baseUrl: instance.baseUrl,
          projectShortNames: getEffectiveProjectCodes(
            store,
            instance.id,
            binding.projectShortNames,
          ),
        };
      }
    }

    const attached = store.listThreadIssues(threadId);
    if (attached.length > 0) {
      const primary = attached[0]!;
      const instance = store.getInstance(primary.instanceId);
      if (instance) {
        const cachedCodes = getEffectiveProjectCodes(store, instance.id, []);
        const attachedPrefixes = attached
          .filter((item) => item.instanceId === instance.id)
          .map((item) => getIssueProjectPrefix(item.issueId))
          .filter(Boolean);
        const merged = Array.from(new Set([...cachedCodes, ...attachedPrefixes]));
        return {
          source: "attached-issue",
          instanceId: instance.id,
          instanceName: instance.name,
          baseUrl: instance.baseUrl,
          projectShortNames: merged,
        };
      }
    }
  }

  if (projectId) {
    const mapping = store.getProjectMapping(projectId);
    if (mapping) {
      const instance = store.getInstance(mapping.instanceId);
      if (instance) {
        return {
          source: "project-mapping",
          instanceId: instance.id,
          instanceName: instance.name,
          baseUrl: instance.baseUrl,
          projectShortNames: getEffectiveProjectCodes(
            store,
            instance.id,
            mapping.projectShortNames,
          ),
        };
      }
    }
  }

  return null;
}

// Prefers an exact project-code mapping, then the only instance-wide mapping.
export function resolveBbProjectForIssue(
  instanceId: string,
  issueId: string,
  store: YouTrackStore,
): string | null {
  const prefix = getIssueProjectPrefix(issueId).toUpperCase();
  const mappings = store.listProjectMappings().filter((m) => m.instanceId === instanceId);
  if (mappings.length === 0) return null;

  const exact = mappings.find((m) =>
    m.projectShortNames.some((code) => code.toUpperCase() === prefix),
  );
  if (exact) return exact.bbProjectId;

  const wildcards = mappings.filter((m) => m.projectShortNames.length === 0);
  return wildcards.length === 1 ? wildcards[0]!.bbProjectId : null;
}

export function formatMentionContext(detail: YouTrackIssueDetail): string {
  const lines: string[] = [];
  lines.push(`YouTrack issue ${detail.id}: ${detail.summary}`);
  lines.push(`Instance: ${detail.instanceName} (${detail.instanceId})`);
  lines.push(`URL: ${detail.url}`);

  const metaParts: string[] = [];
  if (detail.state) metaParts.push(`State: ${detail.state}`);
  if (detail.type) metaParts.push(`Type: ${detail.type}`);
  if (detail.priority) metaParts.push(`Priority: ${detail.priority}`);
  if (detail.assignee) metaParts.push(`Assignee: ${detail.assignee}`);
  if (detail.tags.length > 0) metaParts.push(`Tags: ${detail.tags.join(", ")}`);
  if (metaParts.length > 0) {
    lines.push(metaParts.join(" | "));
  }

  const trimmedDescription = detail.description.trim();
  if (trimmedDescription) {
    lines.push("");
    lines.push("Description:");
    if (trimmedDescription.length > MAX_MENTION_DESCRIPTION_CHARS) {
      lines.push(
        `${trimmedDescription.slice(0, MAX_MENTION_DESCRIPTION_CHARS)}\n… [truncated]`,
      );
    } else {
      lines.push(trimmedDescription);
    }
  }

  if (detail.links.length > 0) {
    lines.push("");
    lines.push("Related issues:");
    for (const link of detail.links.slice(0, 20)) {
      const done = link.resolved ? " [resolved]" : "";
      lines.push(`- ${link.linkType}: ${link.issueId} ${link.summary}${done} (${link.url})`);
    }
  }

  return lines.join("\n");
}

export const YOUTRACK_MENTION_PROVIDER_ID = "youtrack";

export function encodeMentionItemId(instanceId: string, issueId: string): string {
  return makeIssueKey(instanceId, issueId);
}

export function decodeMentionItemId(
  itemId: string,
): { instanceId: string; issueId: string } | null {
  const sep = itemId.indexOf("::");
  if (sep <= 0) return null;
  const instanceId = itemId.slice(0, sep);
  const issueId = normalizeIssueId(itemId.slice(sep + 2));
  if (!INSTANCE_ID_REGEX.test(instanceId) || !issueId) return null;
  return { instanceId, issueId };
}

// BB encodes plugin mention wire IDs as "<providerId>:<itemId>" (single colon before "::").
export function encodeWireMentionItemId(
  instanceId: string,
  issueId: string,
  providerId = YOUTRACK_MENTION_PROVIDER_ID,
): string {
  return `${providerId}:${encodeMentionItemId(instanceId, issueId)}`;
}

export function decodeWireMentionItemId(
  rawItemId: string,
  expectedProviderId = YOUTRACK_MENTION_PROVIDER_ID,
): { instanceId: string; issueId: string } | null {
  const providerPrefix = rawItemId.match(/^([a-zA-Z0-9_-]+):([^:].*)$/);
  if (providerPrefix) {
    if (providerPrefix[1] !== expectedProviderId) return null;
    return decodeMentionItemId(providerPrefix[2]!);
  }
  return decodeMentionItemId(rawItemId);
}

export function buildAttachmentProxyUrl(
  instanceId: string,
  rawPathOrUrl: string,
  pluginId = "youtrack",
): string {
  const params = new URLSearchParams({
    instanceId,
    path: rawPathOrUrl,
  });
  return `/api/v1/plugins/${encodeURIComponent(pluginId)}/http/attachment?${params.toString()}`;
}

export class AttachmentTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AttachmentTargetError";
  }
}

// Confines attachment fetches to the configured instance origin and base path to block SSRF.
export function validateAttachmentTarget(rawPathOrUrl: string, instanceBaseUrl: string): URL {
  const trimmed = rawPathOrUrl.trim();
  if (!trimmed) {
    throw new AttachmentTargetError("Attachment path is empty.");
  }
  if (trimmed.startsWith("//")) {
    throw new AttachmentTargetError("Protocol-relative attachment URLs are not allowed.");
  }

  const base = new URL(instanceBaseUrl);
  const basePath = base.pathname.replace(/\/+$/, "");

  let resolved: URL;
  if (trimmed.startsWith("/")) {
    const fullPath =
      basePath && !trimmed.startsWith(`${basePath}/`) ? `${basePath}${trimmed}` : trimmed;
    resolved = new URL(`${base.origin}${fullPath}`);
  } else if (/^https?:\/\//i.test(trimmed)) {
    try {
      resolved = new URL(trimmed);
    } catch {
      throw new AttachmentTargetError("Attachment URL is invalid.");
    }
  } else {
    throw new AttachmentTargetError(
      "Attachment path must be a relative path starting with / or an instance URL.",
    );
  }

  if (resolved.origin !== base.origin) {
    throw new AttachmentTargetError(
      "Attachment URL origin does not match the configured YouTrack instance.",
    );
  }
  if (resolved.username || resolved.password) {
    throw new AttachmentTargetError("Attachment URL must not contain credentials.");
  }
  if (basePath && !resolved.pathname.startsWith(`${basePath}/`)) {
    throw new AttachmentTargetError(
      "Attachment URL escapes the configured YouTrack instance path.",
    );
  }

  return resolved;
}

// Rewrites YouTrack attachment links to the local proxy so tokens never reach the browser.
export function rewriteMarkdownAttachments(
  markdown: string,
  instanceId: string,
  instanceBaseUrl: string,
  attachments: readonly Pick<YouTrackAttachment, "name" | "url">[],
  pluginId = "youtrack",
): string {
  if (!markdown) return "";
  const attachmentByName = new Map<string, string>();
  for (const att of attachments) {
    attachmentByName.set(att.name, att.url);
    attachmentByName.set(encodeURIComponent(att.name), att.url);
  }

  const baseOrigin = (() => {
    try {
      return new URL(instanceBaseUrl).origin;
    } catch {
      return "";
    }
  })();

  return markdown.replace(
    /(!?\[[^\]]*\]\()([^)\s]+)([^)]*\))/g,
    (full, prefix: string, rawTarget: string, suffix: string) => {
      const byName = attachmentByName.get(rawTarget);
      if (byName) {
        return `${prefix}${buildAttachmentProxyUrl(instanceId, byName, pluginId)}${suffix}`;
      }
      if (rawTarget.startsWith("/api/files/") || rawTarget.startsWith("/_persistent/")) {
        return `${prefix}${buildAttachmentProxyUrl(instanceId, rawTarget, pluginId)}${suffix}`;
      }
      if (baseOrigin && rawTarget.startsWith(baseOrigin)) {
        try {
          const parsed = new URL(rawTarget);
          if (
            parsed.pathname.includes("/api/files/") ||
            parsed.pathname.includes("/_persistent/")
          ) {
            return `${prefix}${buildAttachmentProxyUrl(instanceId, rawTarget, pluginId)}${suffix}`;
          }
        } catch {
          return full;
        }
      }
      return full;
    },
  );
}

import {
  MemoryMetadataCache,
  YouTrackClient,
  allComments,
  isYouTrackError,
  type FetchFn,
} from "ts-youtrack";
import type {
  YouTrackAttachment,
  YouTrackComment,
  YouTrackCustomField,
  YouTrackIssueDetail,
  YouTrackIssueLink,
  YouTrackIssueSummary,
  YouTrackProject,
  YouTrackUser,
} from "./types";
import {
  buildAttachmentProxyUrl,
  buildIssueUrl,
  rewriteMarkdownAttachments,
  validateAttachmentTarget,
} from "./resolver";

export interface YouTrackConnectionConfig {
  instanceId: string;
  instanceName: string;
  baseUrl: string;
  token: string;
  pluginId?: string;
}

export interface SearchIssuesOptions {
  query: string;
  top?: number;
  skip?: number;
  signal?: AbortSignal;
}

export interface FetchedAttachment {
  body: Uint8Array;
  contentType: string;
  filename: string | null;
}

export interface YouTrackGateway {
  me(config: YouTrackConnectionConfig, signal?: AbortSignal): Promise<YouTrackUser>;
  listProjects(
    config: YouTrackConnectionConfig,
    signal?: AbortSignal,
  ): Promise<YouTrackProject[]>;
  searchIssues(
    config: YouTrackConnectionConfig,
    options: SearchIssuesOptions,
  ): Promise<YouTrackIssueSummary[]>;
  getIssue(
    config: YouTrackConnectionConfig,
    issueId: string,
    signal?: AbortSignal,
  ): Promise<YouTrackIssueDetail | null>;
  fetchAttachment(
    config: YouTrackConnectionConfig,
    rawPathOrUrl: string,
    signal?: AbortSignal,
  ): Promise<FetchedAttachment>;
}

const SUMMARY_FIELDS =
  "idReadable,summary,resolved,created,updated,project(id,shortName,name),customFields";

const DETAIL_FIELDS = [
  SUMMARY_FIELDS,
  "description",
  "reporter(name,fullName,login)",
  "tags(name)",
  "links(issues(idReadable,summary,resolved))",
  "attachments(id,name,mimeType,size,url)",
].join(",");

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = Date.parse(raw);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function isResolvedValue(raw: unknown): boolean {
  if (typeof raw === "number") return raw > 0;
  if (typeof raw === "string") return raw.trim().length > 0;
  return Boolean(raw);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function formatProjectedFieldValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    const parts = value
      .map((item) => formatProjectedFieldValue(item))
      .filter((item): item is string => item !== null);
    return parts.length > 0 ? parts.join(", ") : null;
  }
  const obj = asRecord(value);
  if (!obj) return null;
  for (const key of ["fullName", "name", "login", "presentation", "text"]) {
    const candidate = obj[key];
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  return null;
}

function extractCustomFields(raw: unknown): YouTrackCustomField[] {
  const fields: YouTrackCustomField[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const obj = asRecord(item);
      if (!obj || typeof obj.name !== "string") continue;
      fields.push({
        name: obj.name,
        value: formatProjectedFieldValue(obj.value),
        color: null,
      });
    }
    return fields;
  }

  const map = asRecord(raw);
  if (!map) return fields;
  for (const [name, value] of Object.entries(map)) {
    fields.push({
      name,
      value: formatProjectedFieldValue(value),
      color: null,
    });
  }
  return fields;
}

function findField(
  fields: readonly YouTrackCustomField[],
  candidates: readonly string[],
): string | null {
  for (const candidate of candidates) {
    const lower = candidate.toLowerCase();
    const match = fields.find((f) => f.name.toLowerCase() === lower);
    if (match && match.value) return match.value;
  }
  return null;
}

function readPersonName(raw: unknown): string | null {
  const obj = asRecord(raw);
  if (!obj) return typeof raw === "string" && raw.trim() ? raw.trim() : null;
  for (const key of ["fullName", "name", "login"]) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

export function mapProjectedIssueSummary(
  doc: Record<string, unknown>,
  config: Pick<YouTrackConnectionConfig, "instanceId" | "instanceName" | "baseUrl">,
): YouTrackIssueSummary {
  const id =
    (typeof doc.idReadable === "string" && doc.idReadable) ||
    (typeof doc.id === "string" && doc.id) ||
    "";
  const fields = extractCustomFields(doc.customFields);
  const project = asRecord(doc.project);
  const projectShortName =
    (typeof project?.shortName === "string" && project.shortName) ||
    (id.includes("-") ? id.slice(0, id.lastIndexOf("-")) : "");

  return {
    instanceId: config.instanceId,
    instanceName: config.instanceName,
    id,
    summary: typeof doc.summary === "string" ? doc.summary : "",
    projectShortName,
    // Include Russian default custom-field names for localized YouTrack servers.
    state: findField(fields, ["State", "Stage", "Status", "Состояние"]),
    type: findField(fields, ["Type", "Тип"]),
    priority: findField(fields, ["Priority", "Приоритет"]),
    assignee: findField(fields, ["Assignee", "Исполнитель"]),
    resolved: isResolvedValue(doc.resolved),
    updatedAt: parseTimestampMs(doc.updated),
    createdAt: parseTimestampMs(doc.created),
    url: buildIssueUrl(config.baseUrl, id),
  };
}

export function mapProjectedIssueDetail(
  doc: Record<string, unknown>,
  config: Pick<YouTrackConnectionConfig, "instanceId" | "instanceName" | "baseUrl" | "pluginId">,
): YouTrackIssueDetail {
  const summary = mapProjectedIssueSummary(doc, config);
  const customFields = extractCustomFields(doc.customFields);

  const rawAttachments = Array.isArray(doc.attachments) ? doc.attachments : [];
  const attachments: YouTrackAttachment[] = [];
  for (const rawAtt of rawAttachments) {
    const att = asRecord(rawAtt);
    if (!att) continue;
    const id = typeof att.id === "string" ? att.id : "";
    const name = typeof att.name === "string" ? att.name : "";
    const url = typeof att.url === "string" ? att.url : "";
    if (!id || !name || !url) continue;
    attachments.push({
      id,
      name,
      mimeType: typeof att.mimeType === "string" ? att.mimeType : null,
      size: typeof att.size === "number" ? att.size : null,
      url,
      proxyUrl: buildAttachmentProxyUrl(config.instanceId, url, config.pluginId),
    });
  }

  const links: YouTrackIssueLink[] = [];
  const linksBlock = asRecord(doc.links);
  if (linksBlock) {
    for (const [phrase, rawTargets] of Object.entries(linksBlock)) {
      if (!Array.isArray(rawTargets)) continue;
      for (const rawTarget of rawTargets) {
        const target = asRecord(rawTarget);
        const targetId = typeof target?.idReadable === "string" ? target.idReadable : "";
        if (!targetId) continue;
        links.push({
          direction: "BOTH",
          linkType: phrase,
          issueId: targetId,
          summary: typeof target?.summary === "string" ? target.summary : "",
          resolved: isResolvedValue(target?.resolved),
          url: buildIssueUrl(config.baseUrl, targetId),
        });
      }
    }
  }

  const rawComments = Array.isArray(doc.comments) ? doc.comments : [];
  const comments: YouTrackComment[] = [];
  for (const rawComment of rawComments) {
    const comment = asRecord(rawComment);
    if (!comment || typeof comment.text !== "string") continue;
    comments.push({
      id: typeof comment.id === "string" ? comment.id : "",
      author: readPersonName(comment.author) ?? "Unknown",
      text: rewriteMarkdownAttachments(
        comment.text,
        config.instanceId,
        config.baseUrl,
        attachments,
        config.pluginId,
      ),
      createdAt: parseTimestampMs(comment.created),
      updatedAt: parseTimestampMs(comment.updated),
    });
  }

  const rawTags = Array.isArray(doc.tags) ? doc.tags : [];
  const tags = rawTags
    .map((item) => {
      if (typeof item === "string") return item;
      const obj = asRecord(item);
      return typeof obj?.name === "string" ? obj.name : null;
    })
    .filter((name): name is string => Boolean(name));

  const description = typeof doc.description === "string" ? doc.description : "";
  const renderedDescription = rewriteMarkdownAttachments(
    description,
    config.instanceId,
    config.baseUrl,
    attachments,
    config.pluginId,
  );

  return {
    ...summary,
    description,
    renderedDescription,
    reporter: readPersonName(doc.reporter),
    tags,
    customFields,
    links,
    comments,
    attachments,
  };
}

export interface CreateTsYouTrackGatewayOptions {
  fetch?: FetchFn;
  timeoutMs?: number;
}

export function createTsYouTrackGateway(
  options?: CreateTsYouTrackGatewayOptions,
): YouTrackGateway {
  const clientCache = new Map<string, { key: string; client: YouTrackClient }>();

  function getClient(config: YouTrackConnectionConfig): YouTrackClient {
    const key = `${config.baseUrl}\0${config.token}`;
    const existing = clientCache.get(config.instanceId);
    if (existing && existing.key === key) {
      return existing.client;
    }
    const client = new YouTrackClient({
      address: config.baseUrl,
      token: config.token,
      cache: new MemoryMetadataCache(),
      ...(options?.fetch ? { fetch: options.fetch } : {}),
      ...(options?.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    });
    clientCache.set(config.instanceId, { key, client });
    return client;
  }

  return {
    async me(config, signal) {
      const client = getClient(config);
      const user = await client.users.me({ signal });
      return {
        id: user.id,
        login: user.login,
        name: user.fullName || user.login || "Unknown",
        email: user.email || null,
      };
    },

    async listProjects(config, signal) {
      const client = getClient(config);
      const page = await client.projects.list({
        fields: "id,shortName,name,archived",
        page: { limit: 500, skip: 0 },
        signal,
      });
      return page.items
        .map((item): YouTrackProject | null => {
          const id = typeof item.id === "string" ? item.id : "";
          const shortName = typeof item.shortName === "string" ? item.shortName : "";
          if (!id || !shortName) return null;
          return {
            id,
            shortName,
            name: typeof item.name === "string" && item.name ? item.name : shortName,
            archived: Boolean(item.archived),
          };
        })
        .filter((p): p is YouTrackProject => p !== null)
        .sort((a, b) => a.shortName.localeCompare(b.shortName));
    },

    async searchIssues(config, searchOptions) {
      const client = getClient(config);
      const page = await client.issues.list(searchOptions.query, {
        fields: SUMMARY_FIELDS,
        page: {
          limit: searchOptions.top ?? 40,
          skip: searchOptions.skip ?? 0,
        },
        signal: searchOptions.signal,
      });
      return page.items
        .map((item) => mapProjectedIssueSummary(item, config))
        .filter((item) => item.id.length > 0);
    },

    async getIssue(config, issueId, signal) {
      const client = getClient(config);
      try {
        const doc = await client.issues.show(issueId, {
          fields: DETAIL_FIELDS,
          comments: allComments(),
          signal,
        });
        return mapProjectedIssueDetail(doc, config);
      } catch (cause) {
        if (isYouTrackError(cause, "not_found")) {
          return null;
        }
        throw cause;
      }
    },

    async fetchAttachment(config, rawPathOrUrl, signal) {
      const targetUrl = validateAttachmentTarget(rawPathOrUrl, config.baseUrl);
      const client = getClient(config);
      // Relative path starting with "/" instructs ts-youtrack to attach Bearer auth
      // while resolving strictly against this instance's configured address.
      const relativeTarget = `${targetUrl.pathname}${targetUrl.search}`;
      const downloaded = await client.attachments.download(
        { url: relativeTarget },
        { signal },
      );
      return {
        body: downloaded.data,
        contentType: downloaded.contentType ?? "application/octet-stream",
        filename: downloaded.name ?? null,
      };
    },
  };
}

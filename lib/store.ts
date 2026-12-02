import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { DEFAULT_SUMMARY_PROMPT, DEFAULT_SUMMARY_REASONING_LEVEL } from "./summary";
import type {
  IssueAiSummary,
  ProjectMapping,
  SavedFilter,
  SummarySettings,
  ThreadBinding,
  ThreadIssueLink,
  YouTrackInstanceView,
  YouTrackIssueDetail,
  YouTrackIssueSummary,
  YouTrackProject,
} from "./types";

export const MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS instances (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0,
    current_user_login TEXT,
    current_user_name TEXT,
    last_checked_at INTEGER,
    last_error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS instance_projects (
    instance_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    short_name TEXT NOT NULL,
    name TEXT NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0,
    synced_at INTEGER NOT NULL,
    PRIMARY KEY (instance_id, project_id),
    FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_instance_projects_short_name
    ON instance_projects (instance_id, short_name)`,
  `CREATE TABLE IF NOT EXISTS project_mappings (
    bb_project_id TEXT PRIMARY KEY,
    instance_id TEXT NOT NULL,
    project_short_names_json TEXT NOT NULL DEFAULT '[]',
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS thread_bindings (
    thread_id TEXT PRIMARY KEY,
    instance_id TEXT NOT NULL,
    project_short_names_json TEXT NOT NULL DEFAULT '[]',
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS thread_issues (
    thread_id TEXT NOT NULL,
    instance_id TEXT NOT NULL,
    issue_id TEXT NOT NULL,
    is_primary INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'manual',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (thread_id, instance_id, issue_id),
    FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_thread_issues_thread
    ON thread_issues (thread_id, is_primary DESC, created_at ASC)`,
  `CREATE INDEX IF NOT EXISTS idx_thread_issues_issue
    ON thread_issues (instance_id, issue_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS issue_cache (
    instance_id TEXT NOT NULL,
    issue_id TEXT NOT NULL,
    summary TEXT NOT NULL,
    state TEXT,
    type TEXT,
    priority TEXT,
    assignee TEXT,
    resolved INTEGER NOT NULL DEFAULT 0,
    url TEXT NOT NULL,
    detail_json TEXT,
    fetched_at INTEGER NOT NULL,
    PRIMARY KEY (instance_id, issue_id),
    FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS saved_filters (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    query TEXT NOT NULL,
    instance_id TEXT,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS issue_summaries (
    instance_id TEXT NOT NULL,
    issue_id TEXT NOT NULL,
    issue_updated_at INTEGER,
    provider_id TEXT NOT NULL,
    model TEXT NOT NULL,
    prompt_hash TEXT NOT NULL,
    summary TEXT NOT NULL,
    generated_at INTEGER NOT NULL,
    PRIMARY KEY (instance_id, issue_id),
    FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS summary_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL DEFAULT 0,
    provider_id TEXT,
    model TEXT,
    reasoning_level TEXT NOT NULL DEFAULT 'low',
    prompt TEXT,
    updated_at INTEGER NOT NULL
  )`,
];

export interface StoredInstanceRow {
  id: string;
  name: string;
  baseUrl: string;
  isDefault: boolean;
  currentUserLogin: string | null;
  currentUserName: string | null;
  lastCheckedAt: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CachedIssueRow {
  instanceId: string;
  issueId: string;
  summary: string;
  state: string | null;
  type: string | null;
  priority: string | null;
  assignee: string | null;
  resolved: boolean;
  url: string;
  detail: YouTrackIssueDetail | null;
  fetchedAt: number;
}

function parseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  } catch {
    return [];
  }
}

function makeIssueUrl(baseUrl: string, issueId: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/issue/${encodeURIComponent(issueId)}`;
}

export class YouTrackStore {
  private readonly db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
    this.db.pragma("foreign_keys = ON");
  }

  listInstances(): StoredInstanceRow[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, base_url, is_default, current_user_login, current_user_name,
                last_checked_at, last_error, created_at, updated_at
         FROM instances
         ORDER BY is_default DESC, name COLLATE NOCASE ASC`,
      )
      .all() as Array<{
      id: string;
      name: string;
      base_url: string;
      is_default: number;
      current_user_login: string | null;
      current_user_name: string | null;
      last_checked_at: number | null;
      last_error: string | null;
      created_at: number;
      updated_at: number;
    }>;

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      baseUrl: row.base_url,
      isDefault: row.is_default === 1,
      currentUserLogin: row.current_user_login,
      currentUserName: row.current_user_name,
      lastCheckedAt: row.last_checked_at,
      lastError: row.last_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  getInstance(id: string): StoredInstanceRow | null {
    const row = this.db
      .prepare(
        `SELECT id, name, base_url, is_default, current_user_login, current_user_name,
                last_checked_at, last_error, created_at, updated_at
         FROM instances
         WHERE id = ?`,
      )
      .get(id) as
      | {
          id: string;
          name: string;
          base_url: string;
          is_default: number;
          current_user_login: string | null;
          current_user_name: string | null;
          last_checked_at: number | null;
          last_error: string | null;
          created_at: number;
          updated_at: number;
        }
      | undefined;

    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      baseUrl: row.base_url,
      isDefault: row.is_default === 1,
      currentUserLogin: row.current_user_login,
      currentUserName: row.current_user_name,
      lastCheckedAt: row.last_checked_at,
      lastError: row.last_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  upsertInstance(input: {
    id: string;
    name: string;
    baseUrl: string;
    isDefault: boolean;
    now?: number;
  }): StoredInstanceRow {
    const now = input.now ?? Date.now();
    const tx = this.db.transaction(() => {
      if (input.isDefault) {
        this.db.prepare("UPDATE instances SET is_default = 0 WHERE id != ?").run(input.id);
      }
      const existing = this.getInstance(input.id);
      if (existing) {
        this.db
          .prepare(
            `UPDATE instances
             SET name = ?, base_url = ?, is_default = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(input.name, input.baseUrl, input.isDefault ? 1 : 0, now, input.id);
      } else {
        const anyDefault = this.db
          .prepare("SELECT 1 FROM instances WHERE is_default = 1 LIMIT 1")
          .get();
        const effectiveDefault = input.isDefault || !anyDefault;
        this.db
          .prepare(
            `INSERT INTO instances (id, name, base_url, is_default, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(input.id, input.name, input.baseUrl, effectiveDefault ? 1 : 0, now, now);
      }
    });
    tx();
    return this.getInstance(input.id)!;
  }

  deleteInstance(id: string): boolean {
    const tx = this.db.transaction(() => {
      const existing = this.getInstance(id);
      if (!existing) return false;
      this.db.prepare("DELETE FROM instances WHERE id = ?").run(id);
      if (existing.isDefault) {
        const first = this.db
          .prepare("SELECT id FROM instances ORDER BY created_at ASC LIMIT 1")
          .get() as { id: string } | undefined;
        if (first) {
          this.db.prepare("UPDATE instances SET is_default = 1 WHERE id = ?").run(first.id);
        }
      }
      return true;
    });
    return tx();
  }

  recordConnectionCheck(
    instanceId: string,
    result:
      | { ok: true; login: string; name: string; checkedAt?: number }
      | { ok: false; error: string; checkedAt?: number },
  ): void {
    const checkedAt = result.checkedAt ?? Date.now();
    if (result.ok) {
      this.db
        .prepare(
          `UPDATE instances
           SET current_user_login = ?, current_user_name = ?, last_checked_at = ?, last_error = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .run(result.login, result.name, checkedAt, checkedAt, instanceId);
    } else {
      this.db
        .prepare(
          `UPDATE instances
           SET last_checked_at = ?, last_error = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(checkedAt, result.error, checkedAt, instanceId);
    }
  }

  replaceInstanceProjects(
    instanceId: string,
    projects: readonly YouTrackProject[],
    syncedAt = Date.now(),
  ): void {
    const tx = this.db.transaction(() => {
      this.db.prepare("DELETE FROM instance_projects WHERE instance_id = ?").run(instanceId);
      const insert = this.db.prepare(
        `INSERT INTO instance_projects (instance_id, project_id, short_name, name, archived, synced_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const project of projects) {
        insert.run(
          instanceId,
          project.id,
          project.shortName,
          project.name,
          project.archived ? 1 : 0,
          syncedAt,
        );
      }
    });
    tx();
  }

  listInstanceProjects(instanceId: string): YouTrackProject[] {
    const rows = this.db
      .prepare(
        `SELECT project_id, short_name, name, archived
         FROM instance_projects
         WHERE instance_id = ?
         ORDER BY archived ASC, short_name COLLATE NOCASE ASC`,
      )
      .all(instanceId) as Array<{
      project_id: string;
      short_name: string;
      name: string;
      archived: number;
    }>;
    return rows.map((row) => ({
      id: row.project_id,
      shortName: row.short_name,
      name: row.name,
      archived: row.archived === 1,
    }));
  }

  listInstanceViews(hasTokenFn: (instanceId: string) => boolean): YouTrackInstanceView[] {
    return this.listInstances().map((inst) => ({
      id: inst.id,
      name: inst.name,
      baseUrl: inst.baseUrl,
      isDefault: inst.isDefault,
      hasToken: hasTokenFn(inst.id),
      currentUserLogin: inst.currentUserLogin,
      currentUserName: inst.currentUserName,
      lastCheckedAt: inst.lastCheckedAt,
      lastError: inst.lastError,
      projects: this.listInstanceProjects(inst.id),
    }));
  }

  // --- Project mappings ---

  listProjectMappings(): ProjectMapping[] {
    const rows = this.db
      .prepare(
        `SELECT bb_project_id, instance_id, project_short_names_json, updated_at
         FROM project_mappings
         ORDER BY bb_project_id ASC`,
      )
      .all() as Array<{
      bb_project_id: string;
      instance_id: string;
      project_short_names_json: string;
      updated_at: number;
    }>;
    return rows.map((row) => ({
      bbProjectId: row.bb_project_id,
      instanceId: row.instance_id,
      projectShortNames: parseStringArray(row.project_short_names_json),
      updatedAt: row.updated_at,
    }));
  }

  getProjectMapping(bbProjectId: string): ProjectMapping | null {
    const row = this.db
      .prepare(
        `SELECT bb_project_id, instance_id, project_short_names_json, updated_at
         FROM project_mappings
         WHERE bb_project_id = ?`,
      )
      .get(bbProjectId) as
      | {
          bb_project_id: string;
          instance_id: string;
          project_short_names_json: string;
          updated_at: number;
        }
      | undefined;
    if (!row) return null;
    return {
      bbProjectId: row.bb_project_id,
      instanceId: row.instance_id,
      projectShortNames: parseStringArray(row.project_short_names_json),
      updatedAt: row.updated_at,
    };
  }

  setProjectMapping(
    bbProjectId: string,
    instanceId: string | null,
    projectShortNames: readonly string[],
    now = Date.now(),
  ): ProjectMapping | null {
    if (instanceId === null) {
      this.db.prepare("DELETE FROM project_mappings WHERE bb_project_id = ?").run(bbProjectId);
      return null;
    }
    const deduped = Array.from(
      new Set(projectShortNames.map((code) => code.trim()).filter(Boolean)),
    );
    this.db
      .prepare(
        `INSERT INTO project_mappings (bb_project_id, instance_id, project_short_names_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(bb_project_id) DO UPDATE SET
           instance_id = excluded.instance_id,
           project_short_names_json = excluded.project_short_names_json,
           updated_at = excluded.updated_at`,
      )
      .run(bbProjectId, instanceId, JSON.stringify(deduped), now);
    return this.getProjectMapping(bbProjectId);
  }

  // --- Thread bindings ---

  getThreadBinding(threadId: string): ThreadBinding | null {
    const row = this.db
      .prepare(
        `SELECT thread_id, instance_id, project_short_names_json, updated_at
         FROM thread_bindings
         WHERE thread_id = ?`,
      )
      .get(threadId) as
      | {
          thread_id: string;
          instance_id: string;
          project_short_names_json: string;
          updated_at: number;
        }
      | undefined;
    if (!row) return null;
    return {
      threadId: row.thread_id,
      instanceId: row.instance_id,
      projectShortNames: parseStringArray(row.project_short_names_json),
      updatedAt: row.updated_at,
    };
  }

  setThreadBinding(
    threadId: string,
    instanceId: string | null,
    projectShortNames: readonly string[],
    now = Date.now(),
  ): ThreadBinding | null {
    if (instanceId === null) {
      this.db.prepare("DELETE FROM thread_bindings WHERE thread_id = ?").run(threadId);
      return null;
    }
    const deduped = Array.from(
      new Set(projectShortNames.map((code) => code.trim()).filter(Boolean)),
    );
    this.db
      .prepare(
        `INSERT INTO thread_bindings (thread_id, instance_id, project_short_names_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           instance_id = excluded.instance_id,
           project_short_names_json = excluded.project_short_names_json,
           updated_at = excluded.updated_at`,
      )
      .run(threadId, instanceId, JSON.stringify(deduped), now);
    return this.getThreadBinding(threadId);
  }

  // --- Thread <-> Issue M:N links ---

  attachIssue(input: {
    threadId: string;
    instanceId: string;
    issueId: string;
    makePrimary?: boolean;
    source?: string;
    now?: number;
  }): { created: boolean; link: ThreadIssueLink } {
    const now = input.now ?? Date.now();
    const source = input.source ?? "manual";
    let created = false;

    const tx = this.db.transaction(() => {
      const existing = this.db
        .prepare(
          `SELECT is_primary FROM thread_issues
           WHERE thread_id = ? AND instance_id = ? AND issue_id = ?`,
        )
        .get(input.threadId, input.instanceId, input.issueId) as
        | { is_primary: number }
        | undefined;

      const hasPrimary = this.db
        .prepare(
          `SELECT 1 FROM thread_issues WHERE thread_id = ? AND is_primary = 1 LIMIT 1`,
        )
        .get(input.threadId);

      const shouldBePrimary = Boolean(input.makePrimary) || !hasPrimary;

      if (shouldBePrimary) {
        this.db
          .prepare("UPDATE thread_issues SET is_primary = 0 WHERE thread_id = ?")
          .run(input.threadId);
      }

      if (existing) {
        if (shouldBePrimary) {
          this.db
            .prepare(
              `UPDATE thread_issues SET is_primary = 1
               WHERE thread_id = ? AND instance_id = ? AND issue_id = ?`,
            )
            .run(input.threadId, input.instanceId, input.issueId);
        }
      } else {
        created = true;
        this.db
          .prepare(
            `INSERT INTO thread_issues (thread_id, instance_id, issue_id, is_primary, source, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            input.threadId,
            input.instanceId,
            input.issueId,
            shouldBePrimary ? 1 : 0,
            source,
            now,
          );
      }
    });

    tx();

    const links = this.listThreadIssues(input.threadId);
    const link = links.find(
      (item) => item.instanceId === input.instanceId && item.issueId === input.issueId,
    )!;
    return { created, link };
  }

  detachIssue(input: {
    threadId: string;
    instanceId: string;
    issueId: string;
  }): boolean {
    const tx = this.db.transaction(() => {
      const existing = this.db
        .prepare(
          `SELECT is_primary FROM thread_issues
           WHERE thread_id = ? AND instance_id = ? AND issue_id = ?`,
        )
        .get(input.threadId, input.instanceId, input.issueId) as
        | { is_primary: number }
        | undefined;
      if (!existing) return false;

      this.db
        .prepare(
          `DELETE FROM thread_issues
           WHERE thread_id = ? AND instance_id = ? AND issue_id = ?`,
        )
        .run(input.threadId, input.instanceId, input.issueId);

      if (existing.is_primary === 1) {
        const next = this.db
          .prepare(
            `SELECT instance_id, issue_id FROM thread_issues
             WHERE thread_id = ?
             ORDER BY created_at ASC LIMIT 1`,
          )
          .get(input.threadId) as { instance_id: string; issue_id: string } | undefined;
        if (next) {
          this.db
            .prepare(
              `UPDATE thread_issues SET is_primary = 1
               WHERE thread_id = ? AND instance_id = ? AND issue_id = ?`,
            )
            .run(input.threadId, next.instance_id, next.issue_id);
        }
      }
      return true;
    });
    return tx();
  }

  setPrimaryIssue(input: {
    threadId: string;
    instanceId: string;
    issueId: string;
  }): boolean {
    const tx = this.db.transaction(() => {
      const existing = this.db
        .prepare(
          `SELECT 1 FROM thread_issues
           WHERE thread_id = ? AND instance_id = ? AND issue_id = ?`,
        )
        .get(input.threadId, input.instanceId, input.issueId);
      if (!existing) return false;

      this.db
        .prepare("UPDATE thread_issues SET is_primary = 0 WHERE thread_id = ?")
        .run(input.threadId);
      this.db
        .prepare(
          `UPDATE thread_issues SET is_primary = 1
           WHERE thread_id = ? AND instance_id = ? AND issue_id = ?`,
        )
        .run(input.threadId, input.instanceId, input.issueId);
      return true;
    });
    return tx();
  }

  listThreadIssues(threadId: string): ThreadIssueLink[] {
    const rows = this.db
      .prepare(
        `SELECT ti.thread_id, ti.instance_id, ti.issue_id, ti.is_primary, ti.source, ti.created_at,
                i.name AS instance_name, i.base_url,
                c.summary, c.state, c.assignee, c.resolved, c.url
         FROM thread_issues ti
         JOIN instances i ON i.id = ti.instance_id
         LEFT JOIN issue_cache c ON c.instance_id = ti.instance_id AND c.issue_id = ti.issue_id
         WHERE ti.thread_id = ?
         ORDER BY ti.is_primary DESC, ti.created_at ASC`,
      )
      .all(threadId) as Array<{
      thread_id: string;
      instance_id: string;
      issue_id: string;
      is_primary: number;
      source: string;
      created_at: number;
      instance_name: string;
      base_url: string;
      summary: string | null;
      state: string | null;
      assignee: string | null;
      resolved: number | null;
      url: string | null;
    }>;

    return rows.map((row) => ({
      threadId: row.thread_id,
      instanceId: row.instance_id,
      instanceName: row.instance_name,
      baseUrl: row.base_url,
      issueId: row.issue_id,
      isPrimary: row.is_primary === 1,
      source: row.source,
      createdAt: row.created_at,
      summary: row.summary,
      state: row.state,
      assignee: row.assignee,
      resolved: row.resolved === null ? null : row.resolved === 1,
      url: row.url ?? makeIssueUrl(row.base_url, row.issue_id),
    }));
  }

  listPrimaryIssuesForThreads(
    threadIds: readonly string[],
  ): Record<string, ThreadIssueLink | null> {
    const result: Record<string, ThreadIssueLink | null> = {};
    for (const id of threadIds) {
      result[id] = null;
    }
    if (threadIds.length === 0) return result;

    const placeholders = threadIds.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT ti.thread_id, ti.instance_id, ti.issue_id, ti.is_primary, ti.source, ti.created_at,
                i.name AS instance_name, i.base_url,
                c.summary, c.state, c.assignee, c.resolved, c.url
         FROM thread_issues ti
         JOIN instances i ON i.id = ti.instance_id
         LEFT JOIN issue_cache c ON c.instance_id = ti.instance_id AND c.issue_id = ti.issue_id
         WHERE ti.thread_id IN (${placeholders})
         ORDER BY ti.is_primary DESC, ti.created_at ASC`,
      )
      .all(...threadIds) as Array<{
      thread_id: string;
      instance_id: string;
      issue_id: string;
      is_primary: number;
      source: string;
      created_at: number;
      instance_name: string;
      base_url: string;
      summary: string | null;
      state: string | null;
      assignee: string | null;
      resolved: number | null;
      url: string | null;
    }>;

    for (const row of rows) {
      if (result[row.thread_id] !== null) continue;
      result[row.thread_id] = {
        threadId: row.thread_id,
        instanceId: row.instance_id,
        instanceName: row.instance_name,
        baseUrl: row.base_url,
        issueId: row.issue_id,
        isPrimary: row.is_primary === 1,
        source: row.source,
        createdAt: row.created_at,
        summary: row.summary,
        state: row.state,
        assignee: row.assignee,
        resolved: row.resolved === null ? null : row.resolved === 1,
        url: row.url ?? makeIssueUrl(row.base_url, row.issue_id),
      };
    }

    return result;
  }

  listIssueThreadLinks(
    instanceId: string,
    issueId: string,
  ): Array<{ threadId: string; isPrimary: boolean; source: string; createdAt: number }> {
    const rows = this.db
      .prepare(
        `SELECT thread_id, is_primary, source, created_at
         FROM thread_issues
         WHERE instance_id = ? AND issue_id = ?
         ORDER BY created_at DESC`,
      )
      .all(instanceId, issueId) as Array<{
      thread_id: string;
      is_primary: number;
      source: string;
      created_at: number;
    }>;
    return rows.map((row) => ({
      threadId: row.thread_id,
      isPrimary: row.is_primary === 1,
      source: row.source,
      createdAt: row.created_at,
    }));
  }

  deleteThreadState(threadId: string): void {
    const tx = this.db.transaction(() => {
      this.db.prepare("DELETE FROM thread_issues WHERE thread_id = ?").run(threadId);
      this.db.prepare("DELETE FROM thread_bindings WHERE thread_id = ?").run(threadId);
    });
    tx();
  }

  // --- Issue cache ---

  upsertIssueSummary(issue: YouTrackIssueSummary, fetchedAt = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO issue_cache (
           instance_id, issue_id, summary, state, type, priority, assignee, resolved, url, detail_json, fetched_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
         ON CONFLICT(instance_id, issue_id) DO UPDATE SET
           summary = excluded.summary,
           state = excluded.state,
           type = excluded.type,
           priority = excluded.priority,
           assignee = excluded.assignee,
           resolved = excluded.resolved,
           url = excluded.url,
           fetched_at = excluded.fetched_at`,
      )
      .run(
        issue.instanceId,
        issue.id,
        issue.summary,
        issue.state,
        issue.type,
        issue.priority,
        issue.assignee,
        issue.resolved ? 1 : 0,
        issue.url,
        fetchedAt,
      );
  }

  upsertIssueDetail(detail: YouTrackIssueDetail, fetchedAt = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO issue_cache (
           instance_id, issue_id, summary, state, type, priority, assignee, resolved, url, detail_json, fetched_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(instance_id, issue_id) DO UPDATE SET
           summary = excluded.summary,
           state = excluded.state,
           type = excluded.type,
           priority = excluded.priority,
           assignee = excluded.assignee,
           resolved = excluded.resolved,
           url = excluded.url,
           detail_json = excluded.detail_json,
           fetched_at = excluded.fetched_at`,
      )
      .run(
        detail.instanceId,
        detail.id,
        detail.summary,
        detail.state,
        detail.type,
        detail.priority,
        detail.assignee,
        detail.resolved ? 1 : 0,
        detail.url,
        JSON.stringify(detail),
        fetchedAt,
      );
  }

  getCachedIssue(instanceId: string, issueId: string): CachedIssueRow | null {
    const row = this.db
      .prepare(
        `SELECT instance_id, issue_id, summary, state, type, priority, assignee, resolved, url, detail_json, fetched_at
         FROM issue_cache
         WHERE instance_id = ? AND issue_id = ?`,
      )
      .get(instanceId, issueId) as
      | {
          instance_id: string;
          issue_id: string;
          summary: string;
          state: string | null;
          type: string | null;
          priority: string | null;
          assignee: string | null;
          resolved: number;
          url: string;
          detail_json: string | null;
          fetched_at: number;
        }
      | undefined;
    if (!row) return null;

    let detail: YouTrackIssueDetail | null = null;
    if (row.detail_json) {
      try {
        detail = JSON.parse(row.detail_json) as YouTrackIssueDetail;
      } catch {
        detail = null;
      }
    }

    return {
      instanceId: row.instance_id,
      issueId: row.issue_id,
      summary: row.summary,
      state: row.state,
      type: row.type,
      priority: row.priority,
      assignee: row.assignee,
      resolved: row.resolved === 1,
      url: row.url,
      detail,
      fetchedAt: row.fetched_at,
    };
  }

  searchCachedIssues(
    instanceIds: readonly string[],
    query: string,
    limit = 20,
  ): YouTrackIssueSummary[] {
    if (instanceIds.length === 0) return [];
    const trimmed = query.trim().toLowerCase();
    const placeholders = instanceIds.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT c.instance_id, i.name AS instance_name, c.issue_id, c.summary, c.state,
                c.type, c.priority, c.assignee, c.resolved, c.url, c.fetched_at
         FROM issue_cache c
         JOIN instances i ON i.id = c.instance_id
         WHERE c.instance_id IN (${placeholders})
         ORDER BY c.fetched_at DESC
         LIMIT 200`,
      )
      .all(...instanceIds) as Array<{
      instance_id: string;
      instance_name: string;
      issue_id: string;
      summary: string;
      state: string | null;
      type: string | null;
      priority: string | null;
      assignee: string | null;
      resolved: number;
      url: string;
      fetched_at: number;
    }>;

    const filtered = trimmed
      ? rows.filter(
          (row) =>
            row.issue_id.toLowerCase().includes(trimmed) ||
            row.summary.toLowerCase().includes(trimmed),
        )
      : rows;

    return filtered.slice(0, limit).map((row) => ({
      instanceId: row.instance_id,
      instanceName: row.instance_name,
      id: row.issue_id,
      summary: row.summary,
      projectShortName: row.issue_id.includes("-")
        ? row.issue_id.slice(0, row.issue_id.lastIndexOf("-"))
        : "",
      state: row.state,
      type: row.type,
      priority: row.priority,
      assignee: row.assignee,
      resolved: row.resolved === 1,
      updatedAt: row.fetched_at,
      createdAt: null,
      url: row.url,
    }));
  }

  // --- Saved filters ---

  listSavedFilters(): SavedFilter[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, query, instance_id, created_at
         FROM saved_filters
         ORDER BY created_at ASC, name COLLATE NOCASE ASC`,
      )
      .all() as Array<{
      id: string;
      name: string;
      query: string;
      instance_id: string | null;
      created_at: number;
    }>;
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      query: row.query,
      instanceId: row.instance_id,
      createdAt: row.created_at,
    }));
  }

  getSavedFilter(id: string): SavedFilter | null {
    const row = this.db
      .prepare(
        `SELECT id, name, query, instance_id, created_at
         FROM saved_filters
         WHERE id = ?`,
      )
      .get(id) as
      | {
          id: string;
          name: string;
          query: string;
          instance_id: string | null;
          created_at: number;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      query: row.query,
      instanceId: row.instance_id,
      createdAt: row.created_at,
    };
  }

  saveFilter(input: {
    id?: string;
    name: string;
    query: string;
    instanceId: string | null;
    now?: number;
  }): SavedFilter {
    const id = input.id?.trim() || `flt_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const now = input.now ?? Date.now();
    this.db
      .prepare(
        `INSERT INTO saved_filters (id, name, query, instance_id, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           query = excluded.query,
           instance_id = excluded.instance_id`,
      )
      .run(id, input.name.trim(), input.query.trim(), input.instanceId, now);
    return this.getSavedFilter(id)!;
  }

  deleteSavedFilter(id: string): boolean {
    const res = this.db.prepare("DELETE FROM saved_filters WHERE id = ?").run(id);
    return res.changes > 0;
  }

  // --- AI Summary settings & cache ---

  getSummarySettings(): SummarySettings {
    const row = this.db
      .prepare(
        `SELECT enabled, provider_id, model, reasoning_level, prompt
         FROM summary_settings
         WHERE id = 1`,
      )
      .get() as
      | {
          enabled: number;
          provider_id: string | null;
          model: string | null;
          reasoning_level: string;
          prompt: string | null;
        }
      | undefined;

    if (!row) {
      return {
        enabled: false,
        providerId: null,
        model: null,
        reasoningLevel: DEFAULT_SUMMARY_REASONING_LEVEL,
        prompt: null,
        defaultPrompt: DEFAULT_SUMMARY_PROMPT,
      };
    }

    return {
      enabled: row.enabled === 1,
      providerId: row.provider_id,
      model: row.model,
      reasoningLevel: row.reasoning_level || DEFAULT_SUMMARY_REASONING_LEVEL,
      prompt: row.prompt,
      defaultPrompt: DEFAULT_SUMMARY_PROMPT,
    };
  }

  setSummarySettings(
    patch: {
      enabled?: boolean;
      providerId?: string | null;
      model?: string | null;
      reasoningLevel?: string;
      prompt?: string | null;
    },
    now = Date.now(),
  ): SummarySettings {
    const current = this.getSummarySettings();
    const nextProviderId =
      patch.providerId !== undefined ? patch.providerId?.trim() || null : current.providerId;
    const nextModel =
      patch.model !== undefined ? patch.model?.trim() || null : current.model;
    const nextReasoningLevel =
      patch.reasoningLevel !== undefined
        ? patch.reasoningLevel.trim() || DEFAULT_SUMMARY_REASONING_LEVEL
        : current.reasoningLevel;
    const nextPrompt =
      patch.prompt !== undefined
        ? patch.prompt && patch.prompt.trim().length > 0
          ? patch.prompt.trim()
          : null
        : current.prompt;
    const nextEnabled =
      patch.enabled !== undefined
        ? patch.enabled
        : current.enabled;

    this.db
      .prepare(
        `INSERT INTO summary_settings (id, enabled, provider_id, model, reasoning_level, prompt, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           enabled = excluded.enabled,
           provider_id = excluded.provider_id,
           model = excluded.model,
           reasoning_level = excluded.reasoning_level,
           prompt = excluded.prompt,
           updated_at = excluded.updated_at`,
      )
      .run(
        nextEnabled ? 1 : 0,
        nextProviderId,
        nextModel,
        nextReasoningLevel,
        nextPrompt,
        now,
      );

    return this.getSummarySettings();
  }

  getIssueSummary(instanceId: string, issueId: string): IssueAiSummary | null {
    const row = this.db
      .prepare(
        `SELECT instance_id, issue_id, issue_updated_at, provider_id, model, prompt_hash, summary, generated_at
         FROM issue_summaries
         WHERE instance_id = ? AND issue_id = ?`,
      )
      .get(instanceId, issueId) as
      | {
          instance_id: string;
          issue_id: string;
          issue_updated_at: number | null;
          provider_id: string;
          model: string;
          prompt_hash: string;
          summary: string;
          generated_at: number;
        }
      | undefined;
    if (!row) return null;
    return {
      instanceId: row.instance_id,
      issueId: row.issue_id,
      issueUpdatedAt: row.issue_updated_at,
      providerId: row.provider_id,
      model: row.model,
      promptHash: row.prompt_hash,
      summary: row.summary,
      generatedAt: row.generated_at,
    };
  }

  getIssueSummariesBatch(
    items: ReadonlyArray<{ instanceId: string; issueId: string }>,
  ): Map<string, IssueAiSummary> {
    const map = new Map<string, IssueAiSummary>();
    if (items.length === 0) return map;

    const stmt = this.db.prepare(
      `SELECT instance_id, issue_id, issue_updated_at, provider_id, model, prompt_hash, summary, generated_at
       FROM issue_summaries
       WHERE instance_id = ? AND issue_id = ?`,
    );

    for (const item of items) {
      const key = `${item.instanceId}::${item.issueId}`;
      if (map.has(key)) continue;
      const row = stmt.get(item.instanceId, item.issueId) as
        | {
            instance_id: string;
            issue_id: string;
            issue_updated_at: number | null;
            provider_id: string;
            model: string;
            prompt_hash: string;
            summary: string;
            generated_at: number;
          }
        | undefined;
      if (row) {
        map.set(key, {
          instanceId: row.instance_id,
          issueId: row.issue_id,
          issueUpdatedAt: row.issue_updated_at,
          providerId: row.provider_id,
          model: row.model,
          promptHash: row.prompt_hash,
          summary: row.summary,
          generatedAt: row.generated_at,
        });
      }
    }

    return map;
  }

  upsertIssueSummaryCache(entry: IssueAiSummary): IssueAiSummary {
    this.db
      .prepare(
        `INSERT INTO issue_summaries (
           instance_id, issue_id, issue_updated_at, provider_id, model, prompt_hash, summary, generated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(instance_id, issue_id) DO UPDATE SET
           issue_updated_at = excluded.issue_updated_at,
           provider_id = excluded.provider_id,
           model = excluded.model,
           prompt_hash = excluded.prompt_hash,
           summary = excluded.summary,
           generated_at = excluded.generated_at`,
      )
      .run(
        entry.instanceId,
        entry.issueId,
        entry.issueUpdatedAt,
        entry.providerId,
        entry.model,
        entry.promptHash,
        entry.summary,
        entry.generatedAt,
      );
    return this.getIssueSummary(entry.instanceId, entry.issueId)!;
  }

  deleteIssueSummary(instanceId: string, issueId: string): boolean {
    const res = this.db
      .prepare("DELETE FROM issue_summaries WHERE instance_id = ? AND issue_id = ?")
      .run(instanceId, issueId);
    return res.changes > 0;
  }

  countLinks(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM thread_issues")
      .get() as { count: number };
    return row.count;
  }
}

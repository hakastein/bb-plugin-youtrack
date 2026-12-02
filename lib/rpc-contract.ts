import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  bbProjectSummarySchema,
  linkedThreadSummarySchema,
  projectMappingSchema,
  resolvedThreadScopeSchema,
  savedFilterSchema,
  startThreadSettingsSchema,
  summarySettingsSchema,
  threadBindingSchema,
  threadIssueLinkSchema,
  youTrackInstanceViewSchema,
  youTrackIssueDetailSchema,
  youTrackIssueSummarySchema,
} from "./types";

export const STATE_CHANGED_CHANNEL = "state-changed";

export const issuePreviewSchema = z.object({
  found: z.boolean(),
  instanceId: z.string(),
  instanceName: z.string(),
  issueId: z.string(),
  summary: z.string().nullable(),
  state: z.string().nullable(),
  type: z.string().nullable(),
  priority: z.string().nullable(),
  assignee: z.string().nullable(),
  resolved: z.boolean().nullable(),
  url: z.string(),
  aiSummary: z.string().nullable().optional(),
  descriptionExcerpt: z.string().nullable().optional(),
  summaryEnabled: z.boolean().optional(),
  summaryPending: z.boolean().optional(),
});
export type IssuePreview = z.infer<typeof issuePreviewSchema>;

export const issueSummaryResultSchema = z.object({
  summary: z.string().nullable(),
  cached: z.boolean(),
  stale: z.boolean(),
  enabled: z.boolean(),
  configured: z.boolean(),
  generatedAt: z.number().nullable(),
  providerId: z.string().nullable(),
  model: z.string().nullable(),
  error: z.string().nullable(),
});
export type IssueSummaryResult = z.infer<typeof issueSummaryResultSchema>;

export const rpcContract = defineRpcContract({
  state_get: {
    input: z.null(),
    output: z.object({
      instances: z.array(youTrackInstanceViewSchema),
      projects: z.array(bbProjectSummarySchema),
      mappings: z.array(projectMappingSchema),
      savedFilters: z.array(savedFilterSchema),
      summarySettings: summarySettingsSchema,
      startThreadSettings: startThreadSettingsSchema,
    }),
    tags: () => ["state"],
  },

  start_thread_settings_set: {
    input: z
      .object({
        promptTemplate: z.string().nullable(),
      })
      .strict(),
    output: z.object({
      settings: startThreadSettingsSchema,
    }),
  },

  summary_settings_get: {
    input: z.null(),
    output: summarySettingsSchema,
    tags: () => ["state", "summary-settings"],
  },

  summary_settings_set: {
    input: z
      .object({
        enabled: z.boolean().optional(),
        providerId: z.string().min(1).nullable().optional(),
        model: z.string().min(1).nullable().optional(),
        reasoningLevel: z.string().min(1).optional(),
        prompt: z.string().nullable().optional(),
      })
      .strict(),
    output: z.object({
      settings: summarySettingsSchema,
    }),
  },

  issue_summary_get: {
    input: z
      .object({
        instanceId: z.string().min(1),
        issueId: z.string().min(1),
        refresh: z.boolean().optional(),
        generate: z.boolean().optional(),
      })
      .strict(),
    output: issueSummaryResultSchema,
    tags: ({ instanceId, issueId }) => [`summary:${instanceId}:${issueId}`],
  },

  instance_save: {
    input: z
      .object({
        id: z.string().min(1).optional(),
        name: z.string().min(1),
        baseUrl: z.string().min(1),
        token: z.string().optional(),
        isDefault: z.boolean().optional(),
        mapUnmappedProjects: z.boolean().optional(),
        testConnection: z.boolean().optional(),
      })
      .strict(),
    output: z.object({
      instance: youTrackInstanceViewSchema,
      tested: z.boolean(),
      error: z.string().nullable(),
      mappedProjectsCount: z.number().int().nonnegative(),
    }),
  },

  instance_delete: {
    input: z.object({ instanceId: z.string().min(1) }).strict(),
    output: z.object({ deleted: z.boolean() }),
  },

  instance_test: {
    input: z.object({ instanceId: z.string().min(1) }).strict(),
    output: z.object({
      ok: z.boolean(),
      instance: youTrackInstanceViewSchema,
      error: z.string().nullable(),
    }),
  },

  project_mapping_set: {
    input: z
      .object({
        bbProjectId: z.string().min(1),
        instanceId: z.string().min(1).nullable(),
        projectShortNames: z.array(z.string()).optional(),
      })
      .strict(),
    output: z.object({
      mapping: projectMappingSchema.nullable(),
    }),
  },

  project_mapping_bulk_assign: {
    input: z
      .object({
        instanceId: z.string().min(1),
        onlyUnmapped: z.boolean().optional(),
        excludeProjectIds: z.array(z.string().min(1)).optional(),
      })
      .strict(),
    output: z.object({
      instanceId: z.string(),
      assigned: z.array(z.string()),
      skipped: z.array(z.string()),
    }),
  },

  filter_save: {
    input: z
      .object({
        id: z.string().min(1).optional(),
        name: z.string().min(1),
        query: z.string(),
        instanceId: z.string().min(1).nullable().optional(),
      })
      .strict(),
    output: z.object({
      filter: savedFilterSchema,
    }),
  },

  filter_delete: {
    input: z.object({ id: z.string().min(1) }).strict(),
    output: z.object({ deleted: z.boolean() }),
  },

  thread_scope_get: {
    input: z
      .object({
        threadId: z.string().min(1),
        projectId: z.string().nullable().optional(),
      })
      .strict(),
    output: z.object({
      scope: resolvedThreadScopeSchema.nullable(),
      binding: threadBindingSchema.nullable(),
      issues: z.array(threadIssueLinkSchema),
    }),
    tags: ({ threadId }) => ["state", `thread:${threadId}`],
  },

  thread_binding_set: {
    input: z
      .object({
        threadId: z.string().min(1),
        instanceId: z.string().min(1).nullable(),
        projectShortNames: z.array(z.string()).optional(),
      })
      .strict(),
    output: z.object({
      binding: threadBindingSchema.nullable(),
      scope: resolvedThreadScopeSchema.nullable(),
    }),
  },

  thread_issue_attach: {
    input: z
      .object({
        threadId: z.string().min(1),
        instanceId: z.string().min(1).optional(),
        issueRef: z.string().min(1),
        makePrimary: z.boolean().optional(),
        source: z.string().optional(),
      })
      .strict(),
    output: z.object({
      created: z.boolean(),
      link: threadIssueLinkSchema,
      issues: z.array(threadIssueLinkSchema),
    }),
  },

  thread_issue_detach: {
    input: z
      .object({
        threadId: z.string().min(1),
        instanceId: z.string().min(1),
        issueId: z.string().min(1),
      })
      .strict(),
    output: z.object({
      removed: z.boolean(),
      issues: z.array(threadIssueLinkSchema),
    }),
  },

  thread_issue_set_primary: {
    input: z
      .object({
        threadId: z.string().min(1),
        instanceId: z.string().min(1),
        issueId: z.string().min(1),
      })
      .strict(),
    output: z.object({
      updated: z.boolean(),
      issues: z.array(threadIssueLinkSchema),
    }),
  },

  threads_primary_issues: {
    input: z
      .object({
        keys: z.array(z.string()),
      })
      .strict(),
    output: z.record(z.string(), threadIssueLinkSchema.nullable()),
    keyTags: (key) => [`thread:${key}`],
  },

  issues_search: {
    input: z
      .object({
        instanceId: z.string().min(1).nullable().optional(),
        query: z.string().default(""),
        top: z.number().int().min(1).max(100).optional(),
        skip: z.number().int().min(0).max(1000).optional(),
      })
      .strict(),
    output: z.object({
      issues: z.array(youTrackIssueSummarySchema),
      errors: z.array(
        z.object({
          instanceId: z.string(),
          instanceName: z.string(),
          error: z.string(),
        }),
      ),
    }),
  },

  issue_get: {
    input: z
      .object({
        instanceId: z.string().min(1),
        issueId: z.string().min(1),
        refresh: z.boolean().optional(),
      })
      .strict(),
    output: z.object({
      issue: youTrackIssueDetailSchema.nullable(),
      linkedThreads: z.array(linkedThreadSummarySchema),
      suggestedBbProjectId: z.string().nullable(),
      error: z.string().nullable(),
    }),
    tags: ({ instanceId, issueId }) => [`issue:${instanceId}:${issueId}`],
  },

  issue_preview: {
    input: z
      .object({
        instanceId: z.string().min(1),
        issueId: z.string().min(1),
      })
      .strict(),
    output: issuePreviewSchema,
    tags: ({ instanceId, issueId }) => [
      `issue:${instanceId}:${issueId}`,
      `summary:${instanceId}:${issueId}`,
    ],
  },

  issues_prefetch: {
    input: z
      .object({
        instanceId: z.string().min(1),
        issueIds: z.array(z.string().min(1)).max(25),
      })
      .strict(),
    output: z.object({
      queued: z.number().int().nonnegative(),
    }),
  },
});

export type PluginState = z.infer<typeof rpcContract.state_get.output>;
export type ThreadScopeResult = z.infer<typeof rpcContract.thread_scope_get.output>;
export type IssueGetResult = z.infer<typeof rpcContract.issue_get.output>;
export type IssuesSearchResult = z.infer<typeof rpcContract.issues_search.output>;

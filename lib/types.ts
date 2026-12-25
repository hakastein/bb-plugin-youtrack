import { z } from "zod";

export const INSTANCE_ID_REGEX = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const ISSUE_ID_REGEX = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
export const PROJECT_SHORT_NAME_REGEX = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

export const youTrackUserSchema = z.object({
  id: z.string(),
  login: z.string(),
  name: z.string(),
  email: z.string().nullable(),
});
export type YouTrackUser = z.infer<typeof youTrackUserSchema>;

export const youTrackProjectSchema = z.object({
  id: z.string(),
  shortName: z.string(),
  name: z.string(),
  archived: z.boolean(),
});
export type YouTrackProject = z.infer<typeof youTrackProjectSchema>;

export const youTrackCustomFieldSchema = z.object({
  name: z.string(),
  value: z.string().nullable(),
  color: z.string().nullable(),
});
export type YouTrackCustomField = z.infer<typeof youTrackCustomFieldSchema>;

export const youTrackIssueLinkSchema = z.object({
  direction: z.enum(["OUTWARD", "INWARD", "BOTH"]),
  linkType: z.string(),
  issueId: z.string(),
  summary: z.string(),
  resolved: z.boolean(),
  url: z.string(),
});
export type YouTrackIssueLink = z.infer<typeof youTrackIssueLinkSchema>;

export const youTrackCommentSchema = z.object({
  id: z.string(),
  author: z.string(),
  text: z.string(),
  createdAt: z.number().nullable(),
  updatedAt: z.number().nullable(),
});
export type YouTrackComment = z.infer<typeof youTrackCommentSchema>;

export const youTrackAttachmentSchema = z.object({
  id: z.string(),
  name: z.string(),
  mimeType: z.string().nullable(),
  size: z.number().nullable(),
  url: z.string(),
  proxyUrl: z.string(),
});
export type YouTrackAttachment = z.infer<typeof youTrackAttachmentSchema>;

export const youTrackIssueSummarySchema = z.object({
  instanceId: z.string(),
  instanceName: z.string(),
  id: z.string(),
  summary: z.string(),
  projectShortName: z.string(),
  state: z.string().nullable(),
  type: z.string().nullable(),
  priority: z.string().nullable(),
  assignee: z.string().nullable(),
  resolved: z.boolean(),
  updatedAt: z.number().nullable(),
  createdAt: z.number().nullable(),
  url: z.string(),
  aiSummary: z.string().nullable().optional(),
});
export type YouTrackIssueSummary = z.infer<typeof youTrackIssueSummarySchema>;

export const youTrackIssueDetailSchema = youTrackIssueSummarySchema.extend({
  description: z.string(),
  renderedDescription: z.string(),
  reporter: z.string().nullable(),
  tags: z.array(z.string()),
  customFields: z.array(youTrackCustomFieldSchema),
  links: z.array(youTrackIssueLinkSchema),
  comments: z.array(youTrackCommentSchema),
  attachments: z.array(youTrackAttachmentSchema),
});
export type YouTrackIssueDetail = z.infer<typeof youTrackIssueDetailSchema>;

export const youTrackInstanceViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  baseUrl: z.string(),
  isDefault: z.boolean(),
  hasToken: z.boolean(),
  currentUserLogin: z.string().nullable(),
  currentUserName: z.string().nullable(),
  lastCheckedAt: z.number().nullable(),
  lastError: z.string().nullable(),
  projects: z.array(youTrackProjectSchema),
});
export type YouTrackInstanceView = z.infer<typeof youTrackInstanceViewSchema>;

export const projectMappingSchema = z.object({
  bbProjectId: z.string(),
  instanceId: z.string(),
  projectShortNames: z.array(z.string()),
  updatedAt: z.number(),
});
export type ProjectMapping = z.infer<typeof projectMappingSchema>;

export const threadBindingSchema = z.object({
  threadId: z.string(),
  instanceId: z.string(),
  projectShortNames: z.array(z.string()),
  updatedAt: z.number(),
});
export type ThreadBinding = z.infer<typeof threadBindingSchema>;

export const threadIssueLinkSchema = z.object({
  threadId: z.string(),
  instanceId: z.string(),
  instanceName: z.string(),
  baseUrl: z.string(),
  issueId: z.string(),
  isPrimary: z.boolean(),
  source: z.string(),
  createdAt: z.number(),
  summary: z.string().nullable(),
  state: z.string().nullable(),
  assignee: z.string().nullable(),
  resolved: z.boolean().nullable(),
  url: z.string(),
});
export type ThreadIssueLink = z.infer<typeof threadIssueLinkSchema>;

export const resolvedThreadScopeSchema = z.object({
  source: z.enum(["thread-binding", "attached-issue", "project-mapping"]),
  instanceId: z.string(),
  instanceName: z.string(),
  baseUrl: z.string(),
  projectShortNames: z.array(z.string()),
});
export type ResolvedThreadScope = z.infer<typeof resolvedThreadScopeSchema>;

export const bbProjectSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string().nullable(),
});
export type BbProjectSummary = z.infer<typeof bbProjectSummarySchema>;

export const linkedThreadSummarySchema = z.object({
  threadId: z.string(),
  title: z.string(),
  projectId: z.string().nullable(),
  status: z.string(),
  isPrimary: z.boolean(),
  createdAt: z.number(),
});
export type LinkedThreadSummary = z.infer<typeof linkedThreadSummarySchema>;

export const savedFilterSchema = z.object({
  id: z.string(),
  name: z.string(),
  query: z.string(),
  instanceId: z.string().nullable(),
  createdAt: z.number(),
});
export type SavedFilter = z.infer<typeof savedFilterSchema>;

export const summarySettingsSchema = z.object({
  enabled: z.boolean(),
  providerId: z.string().nullable(),
  model: z.string().nullable(),
  reasoningLevel: z.string(),
  prompt: z.string().nullable(),
  defaultPrompt: z.string(),
});
export type SummarySettings = z.infer<typeof summarySettingsSchema>;

export const startThreadSettingsSchema = z.object({
  promptTemplate: z.string().nullable(),
  defaultPromptTemplate: z.string(),
});
export type StartThreadSettings = z.infer<typeof startThreadSettingsSchema>;

export const issueAiSummarySchema = z.object({
  instanceId: z.string(),
  issueId: z.string(),
  issueUpdatedAt: z.number().nullable(),
  providerId: z.string(),
  model: z.string(),
  promptHash: z.string(),
  summary: z.string(),
  generatedAt: z.number(),
});
export type IssueAiSummary = z.infer<typeof issueAiSummarySchema>;

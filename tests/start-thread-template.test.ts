import { describe, expect, it } from "vitest";
import {
  DEFAULT_START_THREAD_TEMPLATE,
  SAMPLE_START_THREAD_ISSUE,
  getEffectiveStartThreadTemplate,
  renderStartThreadPrompt,
} from "../lib/start-thread-template";

describe("start-thread prompt template", () => {
  it("defaults to just the issue URL", () => {
    expect(DEFAULT_START_THREAD_TEMPLATE).toBe("{{url}}");
    expect(getEffectiveStartThreadTemplate(null)).toBe("{{url}}");
    expect(getEffectiveStartThreadTemplate("   ")).toBe("{{url}}");
    expect(renderStartThreadPrompt(SAMPLE_START_THREAD_ISSUE)).toBe(
      "https://yt.example.com/issue/DEV-123",
    );
  });

  it("renders built-in issue placeholders and custom fields case-insensitively", () => {
    const template = [
      "Work on {{id}}: {{summary}}",
      "URL: {{url}}",
      "Project: {{project}} ({{instance}} / {{instanceId}})",
      "Meta: {{state}} | {{type}} | {{priority}} | {{assignee}} | {{reporter}}",
      "Sprint: {{field:sprint}}",
      "Tags: {{tags}}",
      "",
      "{{description}}",
      "",
      "{{links}}",
      "",
      "AI: {{aiSummary}}",
    ].join("\n");

    const rendered = renderStartThreadPrompt(SAMPLE_START_THREAD_ISSUE, template);
    expect(rendered).toContain("Work on DEV-123: Fix OAuth callback redirect");
    expect(rendered).toContain("URL: https://yt.example.com/issue/DEV-123");
    expect(rendered).toContain("Project: DEV (Work YouTrack / work)");
    expect(rendered).toContain("Meta: In Progress | Bug | Major | Alice | Bob");
    expect(rendered).toContain("Sprint: 2026-W48");
    expect(rendered).toContain("Tags: auth, backend");
    expect(rendered).toContain("Callback drops the state query parameter after login.");
    expect(rendered).toContain("- subtask of: DEV-100 Auth overhaul");
    expect(rendered).toContain("AI: OAuth callback loses the state query parameter after login.");
  });

  it("substitutes empty string for missing fields, preserves unknown tokens, and collapses excess blank lines", () => {
    const sparse = {
      ...SAMPLE_START_THREAD_ISSUE,
      assignee: null,
      description: "",
      aiSummary: null,
      customFields: [],
    };
    const template = "{{url}}\n\n{{description}}\n\n\nAssignee: {{assignee}}\nSprint: {{field:Sprint}}\nKeep: {{unknown_token}}";
    const rendered = renderStartThreadPrompt(sparse, template);
    expect(rendered).toBe(
      "https://yt.example.com/issue/DEV-123\n\nAssignee:\nSprint:\nKeep: {{unknown_token}}",
    );
  });
});

import { describe, expect, it } from "vitest";
import type { NewThreadRequest } from "@get-bb/plugin-sdk/app";
import {
  DEFAULT_START_THREAD_TEMPLATE,
  SAMPLE_START_THREAD_ISSUE,
  attachStartThreadIssueMentions,
  getEffectiveStartThreadTemplate,
  renderStartThreadDraft,
  renderStartThreadPrompt,
} from "../lib/start-thread-template";

describe("start-thread prompt template", () => {
  it("defaults to Implement {{mention}}", () => {
    expect(DEFAULT_START_THREAD_TEMPLATE).toBe("Implement {{mention}}");
    expect(getEffectiveStartThreadTemplate(null)).toBe("Implement {{mention}}");
    expect(getEffectiveStartThreadTemplate("   ")).toBe("Implement {{mention}}");
    expect(renderStartThreadPrompt(SAMPLE_START_THREAD_ISSUE)).toBe("Implement @DEV-123");
    expect(renderStartThreadDraft(SAMPLE_START_THREAD_ISSUE)).toBe("Implement @DEV-123 ");
    expect(renderStartThreadDraft(SAMPLE_START_THREAD_ISSUE, "{{mention}}: {{summary}}")).toBe(
      "@DEV-123: Fix OAuth callback redirect",
    );
  });

  it("renders built-in issue placeholders and custom fields case-insensitively", () => {
    const template = [
      "Work on {{mention}} ({{id}}): {{summary}}",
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
    expect(rendered).toContain("Work on @DEV-123 (DEV-123): Fix OAuth callback redirect");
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

  it("attaches live BB plugin mention resources to matching @ISSUE-ID spans without overlapping existing mentions", () => {
    const input: NewThreadRequest["input"] = [
      {
        type: "text",
        text: "Implement @DEV-123 (skip user@DEV-123 and @DEV-1234, keep @dev-123)",
        mentions: [],
      },
      {
        type: "image",
        url: "https://example.com/shot.png",
      },
    ];

    const enriched = attachStartThreadIssueMentions(input, SAMPLE_START_THREAD_ISSUE, "youtrack");
    expect(enriched[1]).toEqual(input[1]);

    const textBlock = enriched[0]!;
    expect(textBlock.type).toBe("text");
    if (textBlock.type === "text") {
      expect(textBlock.mentions).toEqual([
        {
          start: 10,
          end: 18,
          resource: {
            kind: "plugin",
            pluginId: "youtrack",
            itemId: "youtrack:work::DEV-123",
            label: "DEV-123",
            icon: "youtrack/youtrack",
          },
        },
        {
          start: 58,
          end: 66,
          resource: {
            kind: "plugin",
            pluginId: "youtrack",
            itemId: "youtrack:work::DEV-123",
            label: "DEV-123",
            icon: "youtrack/youtrack",
          },
        },
      ]);
    }

    // Calling again preserves existing mentions without duplicating overlapping spans.
    const twice = attachStartThreadIssueMentions(enriched, SAMPLE_START_THREAD_ISSUE, "youtrack");
    expect(twice).toEqual(enriched);
  });
});

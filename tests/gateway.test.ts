import { describe, expect, it } from "vitest";
import { createTsYouTrackGateway, type YouTrackConnectionConfig } from "../lib/gateway";

const CONFIG: YouTrackConnectionConfig = {
  instanceId: "work",
  instanceName: "Work YouTrack",
  baseUrl: "https://yt.macrodigital.ru",
  token: "perm:test-token",
};

describe("createTsYouTrackGateway (backed by ts-youtrack YouTrackClient)", () => {
  it("reads me(), projects.list(), issues.list(), issues.show() with comments/links/attachments, and downloads attachments with Bearer auth", async () => {
    const seenAuth: string[] = [];
    const seenUrls: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seenUrls.push(url);
      const headers = new Headers(init?.headers);
      const auth = headers.get("authorization");
      if (auth) seenAuth.push(auth);

      if (url.includes("/api/users/me")) {
        return new Response(
          JSON.stringify({
            id: "1-1",
            login: "hakastein",
            fullName: "Hakastein",
            email: "h@example.com",
            banned: false,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.includes("/api/admin/projects")) {
        return new Response(
          JSON.stringify([
            { id: "0-1", shortName: "DEV", name: "Development", archived: false },
            { id: "0-2", shortName: "OPS", name: "Operations", archived: true },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.includes("/api/issues/DEV-123")) {
        return new Response(
          JSON.stringify({
            id: "2-123",
            idReadable: "DEV-123",
            summary: "Integrate ts-youtrack",
            description: "Look at ![shot](shot.png)",
            resolved: null,
            created: 1700000000000,
            updated: 1700000100000,
            project: { id: "0-1", shortName: "DEV", name: "Development" },
            reporter: { login: "lead", fullName: "Tech Lead", name: "Tech Lead" },
            tags: [{ name: "bb" }],
            customFields: [
              {
                $type: "StateIssueCustomField",
                name: "State",
                value: { $type: "StateBundleElement", name: "In Progress" },
                projectCustomField: {
                  id: "cf-1",
                  ordinal: 0,
                  field: {
                    name: "State",
                    localizedName: null,
                    fieldType: { valueType: "state", isMultiValue: false },
                  },
                },
              },
              {
                $type: "SingleUserIssueCustomField",
                name: "Assignee",
                value: { $type: "User", login: "hakastein", fullName: "Hakastein" },
                projectCustomField: {
                  id: "cf-2",
                  ordinal: 1,
                  field: {
                    name: "Assignee",
                    localizedName: null,
                    fieldType: { valueType: "user", isMultiValue: false },
                  },
                },
              },
            ],
            links: [
              {
                direction: "INWARD",
                linkType: {
                  sourceToTarget: "parent for",
                  targetToSource: "subtask of",
                },
                issues: [
                  { idReadable: "DEV-100", summary: "Parent Epic", resolved: null },
                ],
              },
            ],
            comments: [
              {
                id: "4-1",
                author: { login: "hakastein" },
                created: 1700000050000,
                text: "Wired ![shot](shot.png)",
                deleted: false,
              },
            ],
            attachments: [
              {
                id: "8-1",
                name: "shot.png",
                mimeType: "image/png",
                size: 4,
                url: "/api/files/8-1?sign=abc",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.includes("/api/issues/DEV-404")) {
        return new Response(
          JSON.stringify({ error: "Not Found", error_description: "Entity not found" }),
          { status: 404, headers: { "content-type": "application/json" } },
        );
      }

      if (url.includes("/api/issues?")) {
        return new Response(
          JSON.stringify([
            {
              idReadable: "DEV-123",
              summary: "Integrate ts-youtrack",
              resolved: null,
              created: 1700000000000,
              updated: 1700000100000,
              project: { id: "0-1", shortName: "DEV", name: "Development" },
              customFields: [
                {
                  $type: "StateIssueCustomField",
                  name: "State",
                  value: { $type: "StateBundleElement", name: "In Progress" },
                  projectCustomField: {
                    id: "cf-1",
                    ordinal: 0,
                    field: {
                      name: "State",
                      localizedName: null,
                      fieldType: { valueType: "state", isMultiValue: false },
                    },
                  },
                },
              ],
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.includes("/api/files/8-1")) {
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { "content-type": "image/png", "content-length": "4" },
        });
      }

      return new Response("Not Found", { status: 404 });
    };

    const gateway = createTsYouTrackGateway({ fetch: mockFetch });

    const me = await gateway.me(CONFIG);
    expect(me).toEqual({
      id: "1-1",
      login: "hakastein",
      name: "Hakastein",
      email: "h@example.com",
    });

    const projects = await gateway.listProjects(CONFIG);
    expect(projects.map((p) => `${p.shortName}:${p.archived}`)).toEqual([
      "DEV:false",
      "OPS:true",
    ]);

    const searched = await gateway.searchIssues(CONFIG, { query: "project: DEV", top: 10 });
    expect(searched).toHaveLength(1);
    expect(searched[0]).toMatchObject({
      id: "DEV-123",
      summary: "Integrate ts-youtrack",
      state: "In Progress",
      resolved: false,
    });

    const detail = await gateway.getIssue(CONFIG, "DEV-123");
    expect(detail).not.toBeNull();
    expect(detail!.state).toBe("In Progress");
    expect(detail!.assignee).toBe("hakastein");
    expect(detail!.links).toMatchObject([
      { linkType: "subtask of", issueId: "DEV-100", summary: "Parent Epic" },
    ]);
    expect(detail!.comments).toHaveLength(1);
    expect(detail!.comments[0]!.text).toContain(
      "/api/v1/plugins/youtrack/http/attachment?instanceId=work",
    );
    expect(detail!.renderedDescription).toContain(
      "/api/v1/plugins/youtrack/http/attachment?instanceId=work",
    );

    const missing = await gateway.getIssue(CONFIG, "DEV-404");
    expect(missing).toBeNull();

    const att = await gateway.fetchAttachment(
      CONFIG,
      "https://yt.macrodigital.ru/api/files/8-1?sign=abc",
    );
    expect(att.contentType).toBe("image/png");
    expect(Array.from(att.body)).toEqual([137, 80, 78, 71]);
    expect(seenAuth.every((a) => a === "Bearer perm:test-token")).toBe(true);
    expect(seenUrls.some((u) => u === "https://yt.macrodigital.ru/api/files/8-1?sign=abc")).toBe(
      true,
    );
  });
});

// @vitest-environment jsdom
import { fireEvent } from "@testing-library/react";
import {
  loadPluginApp,
  mountPluginContentScripts,
  renderSlot,
} from "@get-bb/plugin-sdk/testing/app";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AutolinkBridge,
  buildIssueCodeRegex,
  mountYouTrackAutolink,
  parseTrackerIssueHref,
} from "../lib/autolink";
import { rpcContract, type PluginState } from "../lib/rpc-contract";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function makePluginState(overrides?: Partial<PluginState>): PluginState {
  return {
    instances: [
      {
        id: "work",
        name: "Work",
        baseUrl: "https://youtrack.example.com",
        isDefault: true,
        hasToken: true,
        currentUserLogin: "alice",
        currentUserName: "Alice",
        lastCheckedAt: 1000,
        lastError: null,
        projects: [{ id: "p1", shortName: "DEV", name: "Dev", archived: false }],
      },
    ],
    projects: [],
    mappings: [],
    savedFilters: [
      {
        id: "flt_1",
        name: "My bugs",
        query: "Assignee: me Type: Bug #Unresolved",
        instanceId: "work",
        createdAt: 1000,
      },
    ],
    summarySettings: {
      enabled: true,
      providerId: "codex",
      model: "gpt-6.2-sol",
      reasoningLevel: "low",
      prompt: null,
      defaultPrompt: "Default prompt",
    },
    startThreadSettings: {
      promptTemplate: null,
      defaultPromptTemplate: "Implement {{mention}}",
    },
    ...overrides,
  };
}

describe("YouTrack DOM autolinkifier", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    document.documentElement.lang = "";
    vi.useRealTimers();
  });

  it("renders real anchors, linkifies inline code, skips pre/links/inputs, and leaves modifier/middle clicks to the browser", async () => {
    const bridge = new AutolinkBridge();
    const openedInPanel = vi.fn(() => true);
    const fetchedPreview = vi.fn(async () => ({
      found: true,
      instanceId: "work",
      instanceName: "Work",
      issueId: "DEV-123",
      summary: "Fix build",
      state: "In Progress",
      type: "Bug",
      priority: "Normal",
      assignee: "Alex",
      resolved: false,
      url: "https://youtrack.example.com/issue/DEV-123",
      aiSummary: "Short summary of the build issue.",
      summaryEnabled: true,
    }));

    bridge.registerPanelOpener("thr_1", openedInPanel);
    bridge.setPreviewFetcher(fetchedPreview);
    bridge.setActiveScope({
      threadId: "thr_1",
      instanceId: "work",
      baseUrl: "https://youtrack.example.com",
      projectShortNames: ["DEV"],
    });

    const container = document.createElement("div");
    container.innerHTML = `
      <p id="msg">Fix DEV-123 with UTF-8 over HTTP-2 and ignore OPS-9.</p>
      <code id="inline-code">DEV-123</code>
      <pre><code>DEV-456</code></pre>
      <a id="existing-link" href="https://example.com">DEV-789</a>
      <div contenteditable="true">DEV-999</div>
    `;
    document.body.appendChild(container);

    const controller = new AbortController();
    const dispose = mountYouTrackAutolink({
      bridge,
      root: container,
      signal: controller.signal,
    });

    const links = container.querySelectorAll<HTMLAnchorElement>("[data-bb-youtrack-link]");
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.tagName).toBe("A");
      expect(link.textContent).toBe("DEV-123");
      expect(link.href).toBe("https://youtrack.example.com/issue/DEV-123");
      expect(link.target).toBe("_blank");
      expect(link.rel).toBe("noopener noreferrer");
    }
    expect(container.querySelector("#inline-code [data-bb-youtrack-link]")).not.toBeNull();
    expect(container.querySelector("pre [data-bb-youtrack-link]")).toBeNull();
    expect(container.querySelector("#existing-link [data-bb-youtrack-link]")).toBeNull();
    expect(
      container.querySelector("[contenteditable]")?.querySelector("[data-bb-youtrack-link]"),
    ).toBeNull();

    // Plain click -> prevents default navigation and opens in thread side panel
    const plainClick = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    links[0]!.dispatchEvent(plainClick);
    expect(plainClick.defaultPrevented).toBe(true);
    expect(openedInPanel).toHaveBeenCalledTimes(1);
    expect(openedInPanel).toHaveBeenCalledWith("work", "DEV-123");

    // Hover -> renders tooltip with preview data
    vi.useFakeTimers();
    links[0]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(document.querySelector("[data-bb-youtrack-tooltip]")).not.toBeNull();
    await vi.advanceTimersByTimeAsync(150);
    expect(fetchedPreview).toHaveBeenCalledWith("work", "DEV-123");
    expect(document.querySelector("[data-bb-youtrack-tooltip]")?.textContent).toContain(
      "DEV-123: Fix build",
    );
    expect(document.querySelector("[data-bb-youtrack-tooltip]")?.textContent).toContain(
      "Short summary of the build issue.",
    );

    // Ctrl+click -> hides tooltip and leaves native anchor navigation unprevented
    const ctrlClick = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      ctrlKey: true,
    });
    links[0]!.dispatchEvent(ctrlClick);
    expect(ctrlClick.defaultPrevented).toBe(false);
    expect(openedInPanel).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-bb-youtrack-tooltip]")).toBeNull();

    // Middle-click (auxclick button=1) -> hides tooltip and leaves native browser tab open unprevented
    links[1]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(document.querySelector("[data-bb-youtrack-tooltip]")).not.toBeNull();
    const middleAuxClick = new MouseEvent("auxclick", {
      bubbles: true,
      cancelable: true,
      button: 1,
    });
    links[1]!.dispatchEvent(middleAuxClick);
    expect(middleAuxClick.defaultPrevented).toBe(false);
    expect(openedInPanel).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-bb-youtrack-tooltip]")).toBeNull();

    // Plain Enter opens side panel; Ctrl+Enter stays browser-owned
    const plainEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    links[1]!.dispatchEvent(plainEnter);
    expect(plainEnter.defaultPrevented).toBe(true);
    expect(openedInPanel).toHaveBeenCalledTimes(2);

    const ctrlEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    links[1]!.dispatchEvent(ctrlEnter);
    expect(ctrlEnter.defaultPrevented).toBe(false);
    expect(openedInPanel).toHaveBeenCalledTimes(2);

    // Switching to an unbound thread unwraps all anchors back into plain text
    bridge.setActiveScope(null);
    expect(container.querySelectorAll("[data-bb-youtrack-link]")).toHaveLength(0);
    expect(container.querySelector("#msg")?.textContent).toBe(
      "Fix DEV-123 with UTF-8 over HTTP-2 and ignore OPS-9.",
    );
    expect(container.querySelector("#inline-code")?.textContent).toBe("DEV-123");

    // Re-enable and then dispose: verifies complete teardown
    bridge.setActiveScope({
      threadId: "thr_1",
      instanceId: "work",
      baseUrl: "https://youtrack.example.com",
      projectShortNames: ["DEV"],
    });
    expect(container.querySelectorAll("[data-bb-youtrack-link]")).toHaveLength(2);

    dispose();
    expect(container.querySelectorAll("[data-bb-youtrack-link]")).toHaveLength(0);
    expect(document.querySelector("[data-bb-youtrack-tooltip]")).toBeNull();
  });

  it("adopts existing anchors to tracker issues, overrides host link handlers, and restores them on unwrap", () => {
    const bridge = new AutolinkBridge();
    const openedInPanel = vi.fn(() => true);
    bridge.registerPanelOpener("thr_1", openedInPanel);
    const prefetched = vi.fn();
    bridge.setIssuePrefetcher(prefetched);
    bridge.setActiveScope({
      threadId: "thr_1",
      instanceId: "work",
      baseUrl: "https://youtrack.example.com",
      projectShortNames: ["DEV"],
    });

    const container = document.createElement("div");
    container.innerHTML = `
      <p id="host"><a id="tracker" class="md-link" href="https://youtrack.example.com/issue/DEV-55/fix-thing" target="_blank">the task</a></p>
      <a id="foreign-project" href="https://youtrack.example.com/issue/ops-7">ops</a>
      <a id="other-host" href="https://example.com/issue/DEV-56">DEV-56</a>
      <a id="board" href="https://youtrack.example.com/agiles/1-2">board</a>
      <pre><a id="in-pre" href="https://youtrack.example.com/issue/DEV-57">DEV-57</a></pre>
    `;
    document.body.appendChild(container);
    const hostHandler = vi.fn((event: Event) => event.preventDefault());
    container.querySelector("#host")!.addEventListener("click", hostHandler);

    vi.useFakeTimers();
    const dispose = mountYouTrackAutolink({
      bridge,
      root: container,
      signal: new AbortController().signal,
    });

    const tracker = container.querySelector<HTMLAnchorElement>("#tracker")!;
    expect(tracker.getAttribute("data-bb-youtrack-link")).toBe("DEV-55");
    expect(tracker.getAttribute("data-bb-youtrack-instance")).toBe("work");
    expect(tracker.classList.contains("bb-yt-autolink")).toBe(true);
    expect(tracker.href).toBe("https://youtrack.example.com/issue/DEV-55/fix-thing");
    expect(tracker.textContent).toBe("the task");
    expect(
      container.querySelector("#foreign-project")?.getAttribute("data-bb-youtrack-link"),
    ).toBe("OPS-7");
    expect(container.querySelector("#other-host")?.hasAttribute("data-bb-youtrack-link")).toBe(
      false,
    );
    expect(container.querySelector("#board")?.hasAttribute("data-bb-youtrack-link")).toBe(false);
    expect(container.querySelector("#in-pre")?.hasAttribute("data-bb-youtrack-link")).toBe(false);

    vi.advanceTimersByTime(250);
    expect(prefetched).toHaveBeenCalledWith("work", ["DEV-55", "OPS-7"]);

    const plainClick = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    tracker.dispatchEvent(plainClick);
    expect(plainClick.defaultPrevented).toBe(true);
    expect(hostHandler).not.toHaveBeenCalled();
    expect(openedInPanel).toHaveBeenCalledWith("work", "DEV-55");

    bridge.setActiveScope(null);
    expect(tracker.outerHTML).toBe(
      '<a id="tracker" class="md-link" href="https://youtrack.example.com/issue/DEV-55/fix-thing" target="_blank">the task</a>',
    );
    expect(container.querySelectorAll("[data-bb-youtrack-link]")).toHaveLength(0);

    dispose();
  });

  it("parses tracker issue hrefs only under the instance base path", () => {
    const base = "https://yt.example.com/youtrack/";
    expect(parseTrackerIssueHref("https://yt.example.com/youtrack/issue/DEV-1", base)).toBe(
      "DEV-1",
    );
    expect(
      parseTrackerIssueHref("http://yt.example.com/youtrack/issue/DEV-1/slug?tab=1#c", base),
    ).toBe("DEV-1");
    expect(parseTrackerIssueHref("https://yt.example.com/issue/DEV-1", base)).toBeNull();
    expect(parseTrackerIssueHref("https://yt.example.com/youtrack/issue/DEV-1/a/b", base)).toBeNull();
    expect(parseTrackerIssueHref("not a url", base)).toBeNull();
  });

  it("skips sidebar/navigation regions and scopes scanning to <main> when present", () => {
    const bridge = new AutolinkBridge();
    bridge.setActiveScope({
      threadId: "thr_1",
      instanceId: "work",
      baseUrl: "https://youtrack.example.com",
      projectShortNames: ["DEV"],
    });

    const container = document.createElement("div");
    container.innerHTML = `
      <aside><div class="thread-title">DEV-101 in aside</div></aside>
      <nav><span>DEV-102 in nav</span></nav>
      <div role="navigation"><span>DEV-103 in role=navigation</span></div>
      <div data-sidebar="sidebar"><span>DEV-104 in data-sidebar=sidebar</span></div>
      <div data-slot="sidebar"><span>DEV-105 in data-slot=sidebar</span></div>
      <div class="outside-main">DEV-106 outside main</div>
      <main data-sidebar="inset">
        <p id="in-main">Mention DEV-200 inside main.</p>
        <nav><span>DEV-201 in nested nav</span></nav>
      </main>
    `;
    document.body.appendChild(container);

    const controller = new AbortController();
    const dispose = mountYouTrackAutolink({
      bridge,
      root: container,
      signal: controller.signal,
    });

    const links = Array.from(container.querySelectorAll<HTMLElement>("[data-bb-youtrack-link]"));
    expect(links.map((el) => el.textContent)).toEqual(["DEV-200"]);
    expect(container.querySelector("aside [data-bb-youtrack-link]")).toBeNull();
    expect(container.querySelector("nav [data-bb-youtrack-link]")).toBeNull();
    expect(container.querySelector("[role='navigation'] [data-bb-youtrack-link]")).toBeNull();
    expect(container.querySelector("[data-sidebar='sidebar'] [data-bb-youtrack-link]")).toBeNull();
    expect(container.querySelector("[data-slot='sidebar'] [data-bb-youtrack-link]")).toBeNull();
    expect(container.querySelector(".outside-main [data-bb-youtrack-link]")).toBeNull();

    dispose();

    // Also verify fallback mode (no <main>) still skips <aside> and <nav>
    const noMain = document.createElement("div");
    noMain.innerHTML = `
      <aside>DEV-301</aside>
      <nav>DEV-302</nav>
      <p>DEV-303</p>
    `;
    document.body.appendChild(noMain);
    const disposeFallback = mountYouTrackAutolink({
      bridge,
      root: noMain,
      signal: new AbortController().signal,
    });
    expect(
      Array.from(noMain.querySelectorAll<HTMLElement>("[data-bb-youtrack-link]")).map(
        (el) => el.textContent,
      ),
    ).toEqual(["DEV-303"]);
    disposeFallback();
  });

  it("skips surfaces rendered by plugins, including their portaled overlays", () => {
    const bridge = new AutolinkBridge();
    bridge.setActiveScope({
      threadId: "thr_1",
      instanceId: "work",
      baseUrl: "https://youtrack.example.com",
      projectShortNames: ["DEV"],
    });

    const container = document.createElement("div");
    container.innerHTML = `
      <main>
        <p>Branch DEV-1 in chat text.</p>
        <div data-bb-plugin-root data-bb-plugin="gitlab-mr-status" class="contents">
          <span>GitLab <code>DEV-2-v2</code></span>
        </div>
        <div data-bb-portaled-overlay><span>DEV-3 in a plugin popover</span></div>
      </main>
    `;
    document.body.appendChild(container);

    const dispose = mountYouTrackAutolink({
      bridge,
      root: container,
      signal: new AbortController().signal,
    });

    expect(
      Array.from(container.querySelectorAll<HTMLElement>("[data-bb-youtrack-link]")).map(
        (el) => el.textContent,
      ),
    ).toEqual(["DEV-1"]);
    dispose();
  });

  it("builds strict regex returning null for empty project code lists", () => {
    expect(buildIssueCodeRegex([])).toBeNull();
    const re = buildIssueCodeRegex(["DEV", "DEVOPS"]);
    expect(re).not.toBeNull();
    expect("DEVOPS-12 DEV-3 UTF-8 fooDEV-4".match(re!)).toEqual(["DEVOPS-12", "DEV-3"]);
  });

  it("prefetches autolinked issues ahead of hover and live-updates tooltip from excerpt+loader to AI summary", async () => {
    vi.useFakeTimers();
    const bridge = new AutolinkBridge();
    const prefetched: Array<{ instanceId: string; issueIds: string[] }> = [];
    let summaryReady = false;

    bridge.setIssuePrefetcher((instanceId, issueIds) => {
      prefetched.push({ instanceId, issueIds });
    });
    bridge.setPreviewFetcher(async (_instanceId, issueId) => ({
      found: true,
      instanceId: "work",
      instanceName: "Work",
      issueId,
      summary: "Investigate login",
      state: "Open",
      type: "Bug",
      priority: "Major",
      assignee: "Alice",
      resolved: false,
      url: `https://youtrack.example.com/issue/${issueId}`,
      aiSummary: summaryReady ? "AI summary ready now." : null,
      descriptionExcerpt: "Login fails after password reset.",
      summaryEnabled: true,
      summaryPending: !summaryReady,
    }));
    bridge.setActiveScope({
      threadId: "thr_1",
      instanceId: "work",
      baseUrl: "https://youtrack.example.com",
      projectShortNames: ["DEV"],
    });

    const container = document.createElement("div");
    container.innerHTML = `<p>See DEV-10 and DEV-20 and DEV-10 again.</p>`;
    document.body.appendChild(container);

    const dispose = mountYouTrackAutolink({
      bridge,
      root: container,
      signal: new AbortController().signal,
    });

    await vi.advanceTimersByTimeAsync(250);
    expect(prefetched).toEqual([{ instanceId: "work", issueIds: ["DEV-10", "DEV-20"] }]);

    const link = container.querySelector<HTMLElement>("[data-bb-youtrack-link='DEV-10']")!;
    link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(150);

    const tooltip = document.querySelector("[data-bb-youtrack-tooltip]");
    expect(tooltip?.textContent).toContain("Login fails after password reset.");
    expect(tooltip?.querySelector("[data-bb-youtrack-summary-loading]")).not.toBeNull();

    // Server finishes generating AI summary -> open tooltip updates in place
    summaryReady = true;
    bridge.notifyPreviewInvalidated();
    await vi.advanceTimersByTimeAsync(20);

    expect(tooltip?.textContent).toContain("AI summary ready now.");
    expect(tooltip?.querySelector("[data-bb-youtrack-summary-loading]")).toBeNull();

    dispose();
  });
});

describe("bb-plugin-youtrack frontend app registration", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    document.documentElement.lang = "";
  });

  it("loads plugin app, mounts content script cleanly, and renders navPanel and directive", async () => {
    const app = await loadPluginApp(() => import("../app"));
    expect(app.navPanels.map((p) => p.id)).toEqual(["youtrack"]);
    expect(app.navPanels[0]?.icon).toBe("youtrack/youtrack");
    expect(app.settingsSections.map((s) => s.id)).toEqual(["youtrack-settings"]);
    expect(app.contentScripts.map((c) => c.id)).toEqual(["youtrack-autolink"]);
    expect(app.messageDirectives.map((d) => d.id)).toEqual(["youtrack"]);

    const scripts = await mountPluginContentScripts(app, {
      pluginId: "youtrack",
      generation: 1,
    });
    await scripts.lifecycle.dispose();

    const searchQueries: string[] = [];
    const navSlot = renderSlot(
      app.navPanels[0]!,
      { subPath: "" },
      {
        experimental_rpcContract: rpcContract,
        rpc: {
          state_get: () => makePluginState(),
          issues_search: (input: unknown) => {
            const { query } = input as { query: string };
            searchQueries.push(query);
            return {
              issues: [
                {
                  instanceId: "work",
                  instanceName: "Work",
                  id: "DEV-123",
                  summary: "Build YouTrack plugin",
                  projectShortName: "DEV",
                  state: "In Progress",
                  type: "Feature",
                  priority: "Normal",
                  assignee: "Alice",
                  resolved: false,
                  updatedAt: 2000,
                  createdAt: 1000,
                  url: "https://youtrack.example.com/issue/DEV-123",
                  aiSummary: "Cached summary in issue list.",
                },
              ],
              errors: [],
            };
          },
        },
      },
    );

    expect(await navSlot.findByText("DEV-123")).toBeTruthy();
    expect(await navSlot.findByText("Build YouTrack plugin")).toBeTruthy();
    expect(await navSlot.findByText("Cached summary in issue list.")).toBeTruthy();
    expect(await navSlot.findByText("My bugs")).toBeTruthy();
    expect(searchQueries[0]).toBe("Assignee: me #Unresolved");
    navSlot.lifecycle.unmount();

    const directiveSlot = renderSlot(
      app.messageDirectives[0]!,
      {
        attributes: { id: "DEV-123", instance: "work" },
        source: '::youtrack{id="DEV-123" instance="work"}',
        message: { id: "m1", threadId: "thr_1", turnId: null, projectId: null },
        openWorkspaceFile: null,
      },
      {
        experimental_rpcContract: rpcContract,
        rpc: {
          issue_preview: () => ({
            found: true,
            instanceId: "work",
            instanceName: "Work",
            issueId: "DEV-123",
            summary: "Build YouTrack plugin",
            state: "In Progress",
            type: "Feature",
            priority: "Normal",
            assignee: "Alice",
            resolved: false,
            url: "https://youtrack.example.com/issue/DEV-123",
            aiSummary: "Summary inside directive card.",
            summaryEnabled: true,
          }),
        },
      },
    );

    expect(await directiveSlot.findByText("Build YouTrack plugin")).toBeTruthy();
    expect(await directiveSlot.findByText("Summary inside directive card.")).toBeTruthy();
    directiveSlot.lifecycle.unmount();
  });

  it("does not re-run issues_search when state invalidation refreshes state_get with the same instances", async () => {
    const app = await loadPluginApp(() => import("../app"));
    let stateCalls = 0;
    let searchCalls = 0;

    const navSlot = renderSlot(
      app.navPanels[0]!,
      { subPath: "" },
      {
        experimental_rpcContract: rpcContract,
        rpc: {
          state_get: () => {
            stateCalls += 1;
            return makePluginState();
          },
          issues_search: () => {
            searchCalls += 1;
            return {
              issues: [
                {
                  instanceId: "work",
                  instanceName: "Work",
                  id: "DEV-123",
                  summary: "Build YouTrack plugin",
                  projectShortName: "DEV",
                  state: "In Progress",
                  type: "Feature",
                  priority: "Normal",
                  assignee: "Alice",
                  resolved: false,
                  updatedAt: 2000,
                  createdAt: 1000,
                  url: "https://youtrack.example.com/issue/DEV-123",
                },
              ],
              errors: [],
            };
          },
        },
      },
    );

    expect(await navSlot.findByText("DEV-123")).toBeTruthy();
    expect(stateCalls).toBe(1);
    expect(searchCalls).toBe(1);

    await navSlot.behavior.experimental_invalidateRpc(["state"]);

    expect(stateCalls).toBe(2);
    expect(searchCalls).toBe(1);
    navSlot.lifecycle.unmount();
  });

  it("preserves unsaved prompt and mapping drafts across state invalidations and localizes Russian UI", async () => {
    document.documentElement.lang = "ru";
    const app = await loadPluginApp(() => import("../app"));
    let stateCalls = 0;

    const settingsSlot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        experimental_rpcContract: rpcContract,
        rpc: {
          state_get: () => {
            stateCalls += 1;
            return makePluginState({
              projects: [{ id: "proj_1", name: "Alpha", path: "/repo/alpha" }],
              mappings: [],
              summarySettings: {
                enabled: false,
                providerId: null,
                model: null,
                reasoningLevel: "low",
                prompt: stateCalls === 1 ? "Initial prompt" : "Server updated prompt",
                defaultPrompt: "Default prompt",
              },
            });
          },
        },
      },
    );

    expect(await settingsSlot.findByText("Инстансы YouTrack (1)")).toBeTruthy();
    expect(settingsSlot.getByText("Привязки проектов BB (1)")).toBeTruthy();
    expect(settingsSlot.getByText("Шаблон старта треда")).toBeTruthy();
    expect(settingsSlot.getByText("ИИ-резюме задач")).toBeTruthy();

    const instanceSelect = settingsSlot.getByLabelText(
      "Инстанс YouTrack для Alpha",
    ) as HTMLSelectElement;
    const codesInput = settingsSlot.getByLabelText(
      "Коды проектов YouTrack для Alpha",
    ) as HTMLInputElement;
    const templateTextarea = settingsSlot.getByLabelText(
      "Шаблон промпта старта треда",
    ) as HTMLTextAreaElement;
    const promptTextarea = settingsSlot.getByLabelText(
      "Промпт для ИИ-резюме",
    ) as HTMLTextAreaElement;

    fireEvent.change(instanceSelect, { target: { value: "work" } });
    fireEvent.change(codesInput, { target: { value: "DEV, OPS" } });
    fireEvent.change(templateTextarea, { target: { value: "{{url}}\n{{summary}}" } });
    fireEvent.change(promptTextarea, { target: { value: "Unsaved local prompt" } });

    expect(instanceSelect.value).toBe("work");
    expect(codesInput.value).toBe("DEV, OPS");
    expect(templateTextarea.value).toBe("{{url}}\n{{summary}}");
    expect(promptTextarea.value).toBe("Unsaved local prompt");

    await settingsSlot.behavior.experimental_invalidateRpc(["state"]);

    expect(stateCalls).toBe(2);
    expect(instanceSelect.value).toBe("work");
    expect(codesInput.value).toBe("DEV, OPS");
    expect(templateTextarea.value).toBe("{{url}}\n{{summary}}");
    expect(promptTextarea.value).toBe("Unsaved local prompt");

    settingsSlot.lifecycle.unmount();
  });
});

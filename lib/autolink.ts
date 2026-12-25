import type { IssuePreview } from "./rpc-contract";

declare const __BB_PLUGIN_ID__: string | undefined;

export interface ActiveAutolinkScope {
  threadId: string;
  instanceId: string;
  baseUrl: string;
  projectShortNames: readonly string[];
}

export interface AutolinkTooltipLabels {
  loading: string;
  hint: string;
  generatingSummary?: string;
}

type PanelOpener = (instanceId: string, issueId: string) => boolean;
type PreviewFetcher = (instanceId: string, issueId: string) => Promise<IssuePreview>;
type IssuePrefetcher = (instanceId: string, issueIds: string[]) => void;
type FallbackNavigator = (instanceId: string, issueId: string) => void;
type ScopeListener = (scope: ActiveAutolinkScope | null) => void;
type PreviewInvalidationListener = () => void;

const HOVER_DELAY_MS = 120;
const PREFETCH_DEBOUNCE_MS = 200;
const PREFETCH_BATCH_LIMIT = 20;
const SUMMARY_POLL_INTERVAL_MS = 2_500;
const PREVIEW_CACHE_TTL_MS = 60_000;
const PENDING_SUMMARY_CACHE_TTL_MS = 4_000;
const TOOLTIP_MARGIN_PX = 8;
const TOOLTIP_OFFSET_PX = 6;
const TOOLTIP_MAX_WIDTH_PX = 360;

const DEFAULT_TOOLTIP_LABELS: Required<AutolinkTooltipLabels> = {
  loading: "Loading…",
  hint: "Click to open · Cmd/Ctrl+Click for YouTrack",
  generatingSummary: "Generating summary…",
};

const SKIP_SELECTOR = [
  "a",
  "aside",
  "nav",
  "[role='navigation']",
  "[data-sidebar='sidebar']",
  "[data-sidebar='panel']",
  "[data-sidebar='content']",
  "[data-sidebar='menu']",
  "[data-sidebar='footer']",
  "[data-sidebar-thread-shortcut-target]",
  "[data-slot='sidebar']",
  "pre",
  "textarea",
  "input",
  "select",
  "button",
  "script",
  "style",
  "svg",
  "noscript",
  "[contenteditable]",
  "[role='textbox']",
  ".ProseMirror",
  "[data-bb-plugin-root]",
  "[data-bb-portaled-overlay]",
  "[data-bb-youtrack-link]",
  "[data-bb-youtrack-tooltip]",
  "[data-bb-youtrack-ignore]",
].join(",");

function resolveIconMaskUrl(): string {
  const pluginId =
    typeof __BB_PLUGIN_ID__ === "string" && __BB_PLUGIN_ID__.trim()
      ? __BB_PLUGIN_ID__.trim()
      : "youtrack";
  return `url("/api/v1/plugins/${encodeURIComponent(pluginId)}/assets/icons/youtrack.svg")`;
}

export function escapeRegex(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Matches only active project prefixes (longest first) so tokens like UTF-8 are ignored.
export function buildIssueCodeRegex(projectShortNames: readonly string[]): RegExp | null {
  const unique = Array.from(
    new Set(projectShortNames.map((s) => s.trim()).filter(Boolean)),
  ).sort((a, b) => b.length - a.length);
  if (unique.length === 0) return null;
  const alternation = unique.map(escapeRegex).join("|");
  return new RegExp(`(?<![A-Za-z0-9_])((?:${alternation})-\\d+)(?![A-Za-z0-9_])`, "g");
}

// Accepts <baseUrl>/issue/KEY with an optional trailing slug segment.
export function parseTrackerIssueHref(href: string, baseUrl: string): string | null {
  let url: URL;
  let base: URL;
  try {
    url = new URL(href);
    base = new URL(baseUrl);
  } catch {
    return null;
  }
  if (url.host !== base.host) return null;
  const match = url.pathname.match(/^(.*)\/issue\/([A-Za-z][A-Za-z0-9_]*-\d+)(?:\/[^/]*)?\/?$/);
  if (!match || match[1] !== base.pathname.replace(/\/+$/, "")) return null;
  return match[2]!.toUpperCase();
}

export class AutolinkBridge {
  private activeScope: ActiveAutolinkScope | null = null;
  private readonly scopeListeners = new Set<ScopeListener>();
  private readonly previewInvalidationListeners = new Set<PreviewInvalidationListener>();
  private readonly panelOpeners = new Map<string, PanelOpener>();
  private previewFetcher: PreviewFetcher | null = null;
  private issuePrefetcher: IssuePrefetcher | null = null;
  private fallbackNavigator: FallbackNavigator | null = null;

  getActiveScope(): ActiveAutolinkScope | null {
    return this.activeScope;
  }

  setActiveScope(scope: ActiveAutolinkScope | null): void {
    const prev = this.activeScope;
    const same =
      prev?.threadId === scope?.threadId &&
      prev?.instanceId === scope?.instanceId &&
      prev?.baseUrl === scope?.baseUrl &&
      (prev?.projectShortNames.join(",") ?? "") ===
        (scope?.projectShortNames.join(",") ?? "");
    this.activeScope = scope;
    if (!same) {
      for (const listener of this.scopeListeners) {
        listener(scope);
      }
    }
  }

  subscribeScope(listener: ScopeListener): () => void {
    this.scopeListeners.add(listener);
    return () => {
      this.scopeListeners.delete(listener);
    };
  }

  registerPanelOpener(threadId: string, opener: PanelOpener): () => void {
    this.panelOpeners.set(threadId, opener);
    return () => {
      if (this.panelOpeners.get(threadId) === opener) {
        this.panelOpeners.delete(threadId);
      }
    };
  }

  setPreviewFetcher(fetcher: PreviewFetcher | null): void {
    this.previewFetcher = fetcher;
  }

  setIssuePrefetcher(prefetcher: IssuePrefetcher | null): void {
    this.issuePrefetcher = prefetcher;
  }

  prefetchIssues(instanceId: string, issueIds: string[]): void {
    if (!this.issuePrefetcher || issueIds.length === 0) return;
    this.issuePrefetcher(instanceId, issueIds);
  }

  subscribePreviewInvalidation(listener: PreviewInvalidationListener): () => void {
    this.previewInvalidationListeners.add(listener);
    return () => {
      this.previewInvalidationListeners.delete(listener);
    };
  }

  notifyPreviewInvalidated(): void {
    for (const listener of this.previewInvalidationListeners) {
      listener();
    }
  }
  setFallbackNavigator(nav: FallbackNavigator | null): void {
    this.fallbackNavigator = nav;
  }

  async fetchPreview(instanceId: string, issueId: string): Promise<IssuePreview | null> {
    if (!this.previewFetcher) return null;
    try {
      return await this.previewFetcher(instanceId, issueId);
    } catch {
      return null;
    }
  }

  openIssue(instanceId: string, issueId: string, threadId: string | null): void {
    if (threadId) {
      const opener = this.panelOpeners.get(threadId);
      if (opener && opener(instanceId, issueId)) {
        return;
      }
    }
    this.fallbackNavigator?.(instanceId, issueId);
  }
}

export const autolinkBridge = new AutolinkBridge();

function shouldSkipElement(el: Element | null): boolean {
  if (!el) return true;
  return el.closest(SKIP_SELECTOR) !== null;
}

function resolveScanRoots(root: HTMLElement): HTMLElement[] {
  const mains = Array.from(root.querySelectorAll<HTMLElement>("main, [role='main']")).filter(
    (el) => !shouldSkipElement(el),
  );
  if (mains.length === 0) {
    return [root];
  }
  // Drop nested main containers so each subtree is walked once.
  return mains.filter(
    (candidate) => !mains.some((other) => other !== candidate && other.contains(candidate)),
  );
}

function markAutolink(link: HTMLElement, issueId: string, scope: ActiveAutolinkScope): void {
  link.classList.add("bb-yt-autolink");
  link.setAttribute("data-bb-youtrack-link", issueId);
  link.setAttribute("data-bb-youtrack-instance", scope.instanceId);
  link.setAttribute("data-bb-youtrack-thread", scope.threadId);
}

function releaseAdoptedLink(link: HTMLElement): void {
  link.classList.remove("bb-yt-autolink");
  if (link.classList.length === 0) link.removeAttribute("class");
  link.removeAttribute("data-bb-youtrack-link");
  link.removeAttribute("data-bb-youtrack-instance");
  link.removeAttribute("data-bb-youtrack-thread");
  link.removeAttribute("data-bb-youtrack-adopted");
}

export function unwrapAutolinks(root: ParentNode): void {
  const links = root.querySelectorAll<HTMLElement>("[data-bb-youtrack-link]");
  const parents = new Set<Node>();
  for (const link of links) {
    if (link.hasAttribute("data-bb-youtrack-adopted")) {
      releaseAdoptedLink(link);
      continue;
    }
    const parent = link.parentNode;
    if (!parent) continue;
    const doc = link.ownerDocument ?? document;
    parent.replaceChild(doc.createTextNode(link.textContent ?? ""), link);
    parents.add(parent);
  }
  for (const parent of parents) {
    parent.normalize();
  }
}

export function linkifySubtree(
  root: Node,
  scope: ActiveAutolinkScope,
  regex: RegExp,
  collectedIds?: Set<string>,
): number {
  const doc = root.ownerDocument ?? (root instanceof Document ? root : document);
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const candidates: Text[] = [];

  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const value = textNode.nodeValue;
    if (value && value.includes("-") && !shouldSkipElement(textNode.parentElement)) {
      regex.lastIndex = 0;
      if (regex.test(value)) {
        candidates.push(textNode);
      }
    }
    current = walker.nextNode();
  }

  let linkedCount = 0;
  const baseUrl = scope.baseUrl.replace(/\/+$/, "");
  const hasSafeHttpUrl = /^https?:\/\//i.test(baseUrl);

  for (const textNode of candidates) {
    const parent = textNode.parentNode;
    const text = textNode.nodeValue;
    if (!parent || !text) continue;
    if (shouldSkipElement(textNode.parentElement)) continue;

    regex.lastIndex = 0;
    const frag = doc.createDocumentFragment();
    let lastIndex = 0;
    let matched = false;

    for (const match of text.matchAll(regex)) {
      const issueId = match[1];
      const index = match.index;
      if (!issueId || index === undefined) continue;
      matched = true;

      if (index > lastIndex) {
        frag.appendChild(doc.createTextNode(text.slice(lastIndex, index)));
      }

      const link = doc.createElement("a");
      link.textContent = issueId;
      if (hasSafeHttpUrl) {
        link.href = `${baseUrl}/issue/${encodeURIComponent(issueId)}`;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      }
      markAutolink(link, issueId, scope);
      frag.appendChild(link);

      lastIndex = index + issueId.length;
      linkedCount += 1;
      collectedIds?.add(issueId);
    }

    if (matched) {
      if (lastIndex < text.length) {
        frag.appendChild(doc.createTextNode(text.slice(lastIndex)));
      }
      parent.replaceChild(frag, textNode);
    }
  }

  return linkedCount;
}

// Takes over existing anchors that already point at an issue on the active instance.
export function adoptTrackerLinks(
  root: ParentNode,
  scope: ActiveAutolinkScope,
  collectedIds?: Set<string>,
): number {
  let adoptedCount = 0;
  for (const anchor of root.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    if (anchor.hasAttribute("data-bb-youtrack-link")) continue;
    if (shouldSkipElement(anchor.parentElement)) continue;
    const issueId = parseTrackerIssueHref(anchor.href, scope.baseUrl);
    if (!issueId) continue;
    markAutolink(anchor, issueId, scope);
    anchor.setAttribute("data-bb-youtrack-adopted", "");
    adoptedCount += 1;
    collectedIds?.add(issueId);
  }
  return adoptedCount;
}

interface TooltipController {
  showFor(target: HTMLElement): void;
  hideIfTarget(target: HTMLElement): void;
  hide(): void;
  dispose(): void;
}

function isSummaryPending(preview: IssuePreview | null): boolean {
  if (!preview || preview.aiSummary) return false;
  return Boolean(preview.summaryPending || preview.summaryEnabled);
}

function createTooltipController(
  doc: Document,
  bridge: AutolinkBridge,
  getLabels: () => AutolinkTooltipLabels,
): TooltipController {
  const previewCache = new Map<string, { preview: IssuePreview; expiresAt: number }>();
  let disposed = false;
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let tooltipEl: HTMLDivElement | null = null;
  let activeTarget: HTMLElement | null = null;
  let activeKey: { instanceId: string; issueId: string } | null = null;
  let activePreview: IssuePreview | null = null;

  function clearTimers(): void {
    if (hoverTimer !== null) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function hide(): void {
    clearTimers();
    activeTarget = null;
    activeKey = null;
    activePreview = null;
    if (tooltipEl) {
      tooltipEl.remove();
      tooltipEl = null;
    }
  }

  function render(target: HTMLElement, preview: IssuePreview | null, issueId: string): void {
    if (disposed || activeTarget !== target || !target.isConnected) return;
    activePreview = preview;
    if (!tooltipEl) {
      tooltipEl = doc.createElement("div");
      tooltipEl.className = "bb-yt-tooltip";
      tooltipEl.setAttribute("data-bb-youtrack-tooltip", "");
      tooltipEl.setAttribute("role", "tooltip");
      doc.body.appendChild(tooltipEl);
    }

    tooltipEl.textContent = "";
    const labels = getLabels();

    const titleLine = doc.createElement("div");
    titleLine.style.fontWeight = "600";
    titleLine.textContent = preview?.summary
      ? `${issueId}: ${preview.summary}`
      : issueId;
    tooltipEl.appendChild(titleLine);

    const metaParts: string[] = [];
    if (preview?.state) metaParts.push(preview.state);
    if (preview?.assignee) metaParts.push(preview.assignee);
    if (preview?.instanceName) metaParts.push(preview.instanceName);

    const metaLine = doc.createElement("div");
    metaLine.style.opacity = "0.8";
    metaLine.style.marginTop = "2px";
    if (metaParts.length > 0) {
      metaLine.textContent = metaParts.join(" · ");
    } else {
      metaLine.textContent = preview === null ? labels.loading : labels.hint;
    }
    tooltipEl.appendChild(metaLine);

    const bodyText = preview?.aiSummary || preview?.descriptionExcerpt || null;
    if (bodyText) {
      const summaryEl = doc.createElement("div");
      summaryEl.className = "bb-yt-tooltip-summary";
      summaryEl.textContent = bodyText;
      tooltipEl.appendChild(summaryEl);
    }

    if (isSummaryPending(preview)) {
      const statusEl = doc.createElement("div");
      statusEl.className = "bb-yt-tooltip-status";
      statusEl.setAttribute("data-bb-youtrack-summary-loading", "");
      const dot = doc.createElement("span");
      dot.className = "bb-yt-tooltip-dot";
      const text = doc.createElement("span");
      text.textContent = labels.generatingSummary ?? DEFAULT_TOOLTIP_LABELS.generatingSummary;
      statusEl.appendChild(dot);
      statusEl.appendChild(text);
      tooltipEl.appendChild(statusEl);
    }

    const rect = target.getBoundingClientRect();
    const viewportWidth = doc.defaultView?.innerWidth || 1024;
    const top = Math.max(TOOLTIP_MARGIN_PX, rect.bottom + TOOLTIP_OFFSET_PX);
    const left = Math.max(
      TOOLTIP_MARGIN_PX,
      Math.min(rect.left, viewportWidth - TOOLTIP_MAX_WIDTH_PX),
    );
    tooltipEl.style.top = `${top}px`;
    tooltipEl.style.left = `${left}px`;
  }

  function schedulePendingPoll(target: HTMLElement, instanceId: string, issueId: string): void {
    if (pollTimer !== null || disposed || activeTarget !== target) return;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      if (disposed || activeTarget !== target) return;
      void fetchAndRender(target, instanceId, issueId);
    }, SUMMARY_POLL_INTERVAL_MS);
  }

  async function fetchAndRender(
    target: HTMLElement,
    instanceId: string,
    issueId: string,
  ): Promise<void> {
    const cacheKey = `${instanceId}::${issueId}`;
    const preview = await bridge.fetchPreview(instanceId, issueId);
    if (!preview || disposed) return;
    const pending = isSummaryPending(preview);
    const ttlMs = pending ? PENDING_SUMMARY_CACHE_TTL_MS : PREVIEW_CACHE_TTL_MS;
    previewCache.set(cacheKey, { preview, expiresAt: Date.now() + ttlMs });
    if (activeTarget === target) {
      render(target, preview, issueId);
      if (pending) {
        schedulePendingPoll(target, instanceId, issueId);
      }
    }
  }

  function showFor(target: HTMLElement): void {
    if (disposed || activeTarget === target) return;

    const issueId = target.getAttribute("data-bb-youtrack-link");
    const instanceId = target.getAttribute("data-bb-youtrack-instance");
    if (!issueId || !instanceId) return;

    activeTarget = target;
    activeKey = { instanceId, issueId };
    clearTimers();

    const cacheKey = `${instanceId}::${issueId}`;
    const cached = previewCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      render(target, cached.preview, issueId);
      if (isSummaryPending(cached.preview)) {
        schedulePendingPoll(target, instanceId, issueId);
      }
      return;
    }

    render(target, cached?.preview ?? null, issueId);
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      void fetchAndRender(target, instanceId, issueId);
    }, HOVER_DELAY_MS);
  }

  const unsubscribeInvalidation = bridge.subscribePreviewInvalidation(() => {
    if (disposed) return;
    previewCache.clear();
    if (!activeTarget || !activeKey || !activeTarget.isConnected) return;
    if (activePreview && !isSummaryPending(activePreview)) return;
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    void fetchAndRender(activeTarget, activeKey.instanceId, activeKey.issueId);
  });

  function hideIfTarget(target: HTMLElement): void {
    if (target !== activeTarget) return;
    hide();
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    unsubscribeInvalidation();
    hide();
    previewCache.clear();
  }

  return { showFor, hideIfTarget, hide, dispose };
}

export interface MountAutolinkOptions {
  bridge?: AutolinkBridge;
  root?: HTMLElement;
  signal: AbortSignal;
  getLabels?: () => AutolinkTooltipLabels;
}

export function mountYouTrackAutolink(options: MountAutolinkOptions): () => void {
  const bridge = options.bridge ?? autolinkBridge;
  const root = options.root ?? document.body;
  const doc = root.ownerDocument ?? document;
  const getLabels = options.getLabels ?? (() => DEFAULT_TOOLTIP_LABELS);
  const { signal } = options;

  root.style.setProperty("--bb-yt-icon-mask", resolveIconMaskUrl());

  const tooltip = createTooltipController(doc, bridge, getLabels);
  const prefetchedKeys = new Set<string>();
  const pendingPrefetch = new Map<string, Set<string>>();
  let disposed = false;
  let rafId: number | null = null;
  let prefetchTimer: ReturnType<typeof setTimeout> | null = null;
  let lastScopeKey = "";

  function flushPrefetch(): void {
    prefetchTimer = null;
    if (disposed || pendingPrefetch.size === 0) return;
    for (const [instanceId, ids] of pendingPrefetch.entries()) {
      const batch = Array.from(ids).slice(0, PREFETCH_BATCH_LIMIT);
      if (batch.length > 0) {
        bridge.prefetchIssues(instanceId, batch);
      }
    }
    pendingPrefetch.clear();
  }

  function queuePrefetch(instanceId: string, issueIds: ReadonlySet<string>): void {
    let added = false;
    for (const issueId of issueIds) {
      const key = `${instanceId}::${issueId}`;
      if (prefetchedKeys.has(key)) continue;
      prefetchedKeys.add(key);
      let bucket = pendingPrefetch.get(instanceId);
      if (!bucket) {
        bucket = new Set();
        pendingPrefetch.set(instanceId, bucket);
      }
      bucket.add(issueId);
      added = true;
    }
    if (!added || prefetchTimer !== null) return;
    prefetchTimer = setTimeout(flushPrefetch, PREFETCH_DEBOUNCE_MS);
  }

  function rescan(): void {
    if (disposed) return;
    const scope = bridge.getActiveScope();
    const nextKey = scope
      ? `${scope.threadId}|${scope.instanceId}|${scope.baseUrl}|${scope.projectShortNames.join(",")}`
      : "";

    if (nextKey !== lastScopeKey) {
      tooltip.hide();
      unwrapAutolinks(root);
      lastScopeKey = nextKey;
    }

    if (!scope || scope.projectShortNames.length === 0) {
      return;
    }

    const regex = buildIssueCodeRegex(scope.projectShortNames);
    if (!regex) return;
    const foundIds = new Set<string>();
    for (const scanRoot of resolveScanRoots(root)) {
      adoptTrackerLinks(scanRoot, scope, foundIds);
      linkifySubtree(scanRoot, scope, regex, foundIds);
    }
    if (foundIds.size > 0) {
      queuePrefetch(scope.instanceId, foundIds);
    }
  }

  function scheduleRescan(): void {
    if (disposed || rafId !== null) return;
    if (typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(() => {
        rafId = null;
        rescan();
      });
    } else {
      rescan();
    }
  }

  function findLinkTarget(raw: EventTarget | null): HTMLElement | null {
    if (!(raw instanceof Element)) return null;
    return raw.closest<HTMLElement>("[data-bb-youtrack-link]");
  }

  function handleActivate(target: HTMLElement): void {
    const issueId = target.getAttribute("data-bb-youtrack-link");
    const instanceId = target.getAttribute("data-bb-youtrack-instance");
    const threadId = target.getAttribute("data-bb-youtrack-thread");
    if (!issueId || !instanceId) return;

    tooltip.hide();
    bridge.openIssue(instanceId, issueId, threadId);
  }

  const onClick = (event: MouseEvent) => {
    const target = findLinkTarget(event.target);
    if (!target) return;
    tooltip.hide();
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    handleActivate(target);
  };

  const onAuxClick = (event: MouseEvent) => {
    if (event.button !== 1) return;
    const target = findLinkTarget(event.target);
    if (!target) return;
    tooltip.hide();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (
      event.key !== "Enter" ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    const target = findLinkTarget(event.target);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    handleActivate(target);
  };

  const onPointerOver = (event: Event) => {
    const target = findLinkTarget(event.target);
    if (!target) return;
    tooltip.showFor(target);
  };

  const onPointerOut = (event: Event) => {
    const target = findLinkTarget(event.target);
    if (!target) return;
    tooltip.hideIfTarget(target);
  };

  const observer = new MutationObserver(() => {
    scheduleRescan();
  });
  observer.observe(root, { childList: true, subtree: true, characterData: true });

  // Capture phase: adopted anchors may carry the host's own click handlers deeper in the tree.
  root.addEventListener("click", onClick, true);
  root.addEventListener("auxclick", onAuxClick);
  root.addEventListener("keydown", onKeyDown, true);
  root.addEventListener("mouseover", onPointerOver);
  root.addEventListener("focusin", onPointerOver);
  root.addEventListener("mouseout", onPointerOut);
  root.addEventListener("focusout", onPointerOut);

  const unsubscribeScope = bridge.subscribeScope(() => {
    rescan();
  });

  rescan();

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (prefetchTimer !== null) {
      clearTimeout(prefetchTimer);
      prefetchTimer = null;
    }
    pendingPrefetch.clear();
    prefetchedKeys.clear();
    tooltip.dispose();
    observer.disconnect();
    unsubscribeScope();
    root.removeEventListener("click", onClick, true);
    root.removeEventListener("auxclick", onAuxClick);
    root.removeEventListener("keydown", onKeyDown, true);
    root.removeEventListener("mouseover", onPointerOver);
    root.removeEventListener("focusin", onPointerOver);
    root.removeEventListener("mouseout", onPointerOut);
    root.removeEventListener("focusout", onPointerOut);
    root.style.removeProperty("--bb-yt-icon-mask");
    unwrapAutolinks(root);
  };

  signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}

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
}

type PanelOpener = (instanceId: string, issueId: string) => boolean;
type PreviewFetcher = (instanceId: string, issueId: string) => Promise<IssuePreview>;
type ExternalOpener = (url: string) => boolean;
type FallbackNavigator = (instanceId: string, issueId: string) => void;
type ScopeListener = (scope: ActiveAutolinkScope | null) => void;

const HOVER_DELAY_MS = 120;
const PREVIEW_CACHE_TTL_MS = 60_000;
const PENDING_SUMMARY_CACHE_TTL_MS = 4_000;
const TOOLTIP_MARGIN_PX = 8;
const TOOLTIP_OFFSET_PX = 6;
const TOOLTIP_MAX_WIDTH_PX = 360;

const DEFAULT_TOOLTIP_LABELS: AutolinkTooltipLabels = {
  loading: "Loading…",
  hint: "Click to open · Cmd/Ctrl+Click for YouTrack",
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
  "code",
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

export class AutolinkBridge {
  private activeScope: ActiveAutolinkScope | null = null;
  private readonly scopeListeners = new Set<ScopeListener>();
  private readonly panelOpeners = new Map<string, PanelOpener>();
  private previewFetcher: PreviewFetcher | null = null;
  private externalOpener: ExternalOpener | null = null;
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

  setExternalOpener(opener: ExternalOpener | null): void {
    this.externalOpener = opener;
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

  openExternal(url: string): void {
    if (this.externalOpener && this.externalOpener(url)) {
      return;
    }
    if (typeof window !== "undefined") {
      window.open(url, "_blank", "noopener,noreferrer");
    }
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

export function unwrapAutolinks(root: ParentNode): void {
  const spans = root.querySelectorAll<HTMLElement>("[data-bb-youtrack-link]");
  const parents = new Set<Node>();
  for (const span of spans) {
    const parent = span.parentNode;
    if (!parent) continue;
    const doc = span.ownerDocument ?? document;
    parent.replaceChild(doc.createTextNode(span.textContent ?? ""), span);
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

      const span = doc.createElement("span");
      span.className = "bb-yt-autolink";
      span.textContent = issueId;
      span.setAttribute("role", "button");
      span.setAttribute("tabindex", "0");
      span.setAttribute("data-bb-youtrack-link", issueId);
      span.setAttribute("data-bb-youtrack-instance", scope.instanceId);
      span.setAttribute("data-bb-youtrack-thread", scope.threadId);
      span.setAttribute(
        "data-bb-youtrack-url",
        `${baseUrl}/issue/${encodeURIComponent(issueId)}`,
      );
      frag.appendChild(span);

      lastIndex = index + issueId.length;
      linkedCount += 1;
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

interface TooltipController {
  showFor(target: HTMLElement): void;
  hideIfTarget(target: HTMLElement): void;
  hide(): void;
  dispose(): void;
}

function createTooltipController(
  doc: Document,
  bridge: AutolinkBridge,
  getLabels: () => AutolinkTooltipLabels,
): TooltipController {
  const previewCache = new Map<string, { preview: IssuePreview; expiresAt: number }>();
  let disposed = false;
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;
  let tooltipEl: HTMLDivElement | null = null;
  let activeTarget: HTMLElement | null = null;

  function clearHoverTimer(): void {
    if (hoverTimer !== null) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
  }

  function hide(): void {
    clearHoverTimer();
    activeTarget = null;
    if (tooltipEl) {
      tooltipEl.remove();
      tooltipEl = null;
    }
  }

  function render(target: HTMLElement, preview: IssuePreview | null, issueId: string): void {
    if (disposed || activeTarget !== target || !target.isConnected) return;
    if (!tooltipEl) {
      tooltipEl = doc.createElement("div");
      tooltipEl.className = "bb-yt-tooltip";
      tooltipEl.setAttribute("data-bb-youtrack-tooltip", "");
      tooltipEl.setAttribute("role", "tooltip");
      doc.body.appendChild(tooltipEl);
    }

    tooltipEl.textContent = "";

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
      const labels = getLabels();
      metaLine.textContent = preview === null ? labels.loading : labels.hint;
    }
    tooltipEl.appendChild(metaLine);

    if (preview?.aiSummary) {
      const summaryEl = doc.createElement("div");
      summaryEl.className = "bb-yt-tooltip-summary";
      summaryEl.textContent = preview.aiSummary;
      tooltipEl.appendChild(summaryEl);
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

  function showFor(target: HTMLElement): void {
    if (disposed || activeTarget === target) return;

    const issueId = target.getAttribute("data-bb-youtrack-link");
    const instanceId = target.getAttribute("data-bb-youtrack-instance");
    if (!issueId || !instanceId) return;

    activeTarget = target;
    clearHoverTimer();

    const cacheKey = `${instanceId}::${issueId}`;
    const cached = previewCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      render(target, cached.preview, issueId);
      return;
    }

    render(target, cached?.preview ?? null, issueId);
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      void bridge.fetchPreview(instanceId, issueId).then((preview) => {
        if (!preview || disposed) return;
        const ttlMs =
          !preview.aiSummary && preview.summaryEnabled
            ? PENDING_SUMMARY_CACHE_TTL_MS
            : PREVIEW_CACHE_TTL_MS;
        previewCache.set(cacheKey, { preview, expiresAt: Date.now() + ttlMs });
        if (activeTarget === target) {
          render(target, preview, issueId);
        }
      });
    }, HOVER_DELAY_MS);
  }

  function hideIfTarget(target: HTMLElement): void {
    if (target !== activeTarget) return;
    hide();
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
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
  let disposed = false;
  let rafId: number | null = null;
  let lastScopeKey = "";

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
    for (const scanRoot of resolveScanRoots(root)) {
      linkifySubtree(scanRoot, scope, regex);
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

  function handleActivate(target: HTMLElement, openExternal: boolean): void {
    const issueId = target.getAttribute("data-bb-youtrack-link");
    const instanceId = target.getAttribute("data-bb-youtrack-instance");
    const threadId = target.getAttribute("data-bb-youtrack-thread");
    const url = target.getAttribute("data-bb-youtrack-url");
    if (!issueId || !instanceId) return;

    tooltip.hide();
    if (openExternal && url) {
      bridge.openExternal(url);
      return;
    }
    bridge.openIssue(instanceId, issueId, threadId);
  }

  const onClick = (event: MouseEvent) => {
    const target = findLinkTarget(event.target);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    handleActivate(target, event.metaKey || event.ctrlKey || event.button === 1);
  };

  const onAuxClick = (event: MouseEvent) => {
    if (event.button !== 1) return;
    const target = findLinkTarget(event.target);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    handleActivate(target, true);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = findLinkTarget(event.target);
    if (!target) return;
    event.preventDefault();
    handleActivate(target, event.metaKey || event.ctrlKey);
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

  root.addEventListener("click", onClick);
  root.addEventListener("auxclick", onAuxClick);
  root.addEventListener("keydown", onKeyDown);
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
    tooltip.dispose();
    observer.disconnect();
    unsubscribeScope();
    root.removeEventListener("click", onClick);
    root.removeEventListener("auxclick", onAuxClick);
    root.removeEventListener("keydown", onKeyDown);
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

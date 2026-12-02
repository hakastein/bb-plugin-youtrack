import type { IssuePreview } from "./rpc-contract";

export interface ActiveAutolinkScope {
  threadId: string;
  instanceId: string;
  baseUrl: string;
  projectShortNames: readonly string[];
}

type PanelOpener = (instanceId: string, issueId: string) => boolean;
type PreviewFetcher = (instanceId: string, issueId: string) => Promise<IssuePreview>;
type ExternalOpener = (url: string) => boolean;
type FallbackNavigator = (instanceId: string, issueId: string) => void;
type ScopeListener = (scope: ActiveAutolinkScope | null) => void;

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

export function escapeRegex(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Builds a strict RegExp matching ONLY real project shortNames of the active
 * YouTrack instance (e.g. `DEV-123`). Returns null when no project codes exist
 * so unrelated tokens like `UTF-8` or `HTTP-2` are never matched.
 */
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
  private readonly pickerOpeners = new Map<string, () => void>();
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

  registerPickerOpener(threadId: string, opener: () => void): () => void {
    this.pickerOpeners.set(threadId, opener);
    return () => {
      if (this.pickerOpeners.get(threadId) === opener) {
        this.pickerOpeners.delete(threadId);
      }
    };
  }

  openThreadPicker(threadId: string): boolean {
    const opener = this.pickerOpeners.get(threadId);
    if (!opener) return false;
    opener();
    return true;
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
    parent.replaceChild(document.createTextNode(span.textContent ?? ""), span);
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

export interface MountAutolinkOptions {
  bridge?: AutolinkBridge;
  root?: HTMLElement;
  signal: AbortSignal;
}

/**
 * Mounts the DOM autolinkifier and hover tooltip. Guarantees complete cleanup
 * on dispose/abort (disconnects MutationObserver, removes tooltip and listeners,
 * and unwraps every created span back to plain text).
 */
export function mountYouTrackAutolink(options: MountAutolinkOptions): () => void {
  const bridge = options.bridge ?? autolinkBridge;
  const root = options.root ?? document.body;
  const doc = root.ownerDocument ?? document;
  const { signal } = options;

  root.style.setProperty(
    "--bb-yt-icon-mask",
    'url("/api/v1/plugins/youtrack/assets/icons/youtrack.svg")',
  );

  const previewCache = new Map<string, { preview: IssuePreview; expiresAt: number }>();
  let disposed = false;
  let rafId: number | null = null;
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;
  let tooltipEl: HTMLDivElement | null = null;
  let activeHoverTarget: HTMLElement | null = null;
  let lastScopeKey = "";

  function hideTooltip(): void {
    if (hoverTimer !== null) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    activeHoverTarget = null;
    if (tooltipEl) {
      tooltipEl.remove();
      tooltipEl = null;
    }
  }

  function renderTooltip(target: HTMLElement, preview: IssuePreview | null, issueId: string): void {
    if (disposed || activeHoverTarget !== target || !target.isConnected) return;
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
    metaLine.textContent =
      metaParts.length > 0
        ? metaParts.join(" · ")
        : preview === null
          ? "Loading…"
          : "Click to open in panel · Cmd/Ctrl+Click for YouTrack";
    tooltipEl.appendChild(metaLine);

    if (preview?.aiSummary) {
      const summaryEl = doc.createElement("div");
      summaryEl.className = "bb-yt-tooltip-summary";
      summaryEl.textContent = preview.aiSummary;
      tooltipEl.appendChild(summaryEl);
    }

    const rect = target.getBoundingClientRect();
    const top = Math.max(8, rect.bottom + 6);
    const left = Math.max(8, Math.min(rect.left, (window.innerWidth || 1024) - 360));
    tooltipEl.style.top = `${top}px`;
    tooltipEl.style.left = `${left}px`;
  }

  function rescan(): void {
    if (disposed) return;
    const scope = bridge.getActiveScope();
    const nextKey = scope
      ? `${scope.threadId}|${scope.instanceId}|${scope.baseUrl}|${scope.projectShortNames.join(",")}`
      : "";

    if (nextKey !== lastScopeKey) {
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

    hideTooltip();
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
    if (activeHoverTarget === target) return;

    const issueId = target.getAttribute("data-bb-youtrack-link");
    const instanceId = target.getAttribute("data-bb-youtrack-instance");
    if (!issueId || !instanceId) return;

    activeHoverTarget = target;
    const cacheKey = `${instanceId}::${issueId}`;
    const cached = previewCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      renderTooltip(target, cached.preview, issueId);
      return;
    }

    renderTooltip(target, cached?.preview ?? null, issueId);
    if (hoverTimer !== null) clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      void bridge.fetchPreview(instanceId, issueId).then((preview) => {
        if (!preview || disposed) return;
        const ttlMs = !preview.aiSummary && preview.summaryEnabled ? 4_000 : 60_000;
        previewCache.set(cacheKey, { preview, expiresAt: Date.now() + ttlMs });
        if (activeHoverTarget === target) {
          renderTooltip(target, preview, issueId);
        }
      });
    }, 120);
  };

  const onPointerOut = (event: Event) => {
    const target = findLinkTarget(event.target);
    if (!target || target !== activeHoverTarget) return;
    hideTooltip();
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
    hideTooltip();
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
    previewCache.clear();
  };

  signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}

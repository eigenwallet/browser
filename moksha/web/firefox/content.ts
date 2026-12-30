(() => {
  const network = "__MOKSHA_NETWORK__";
  const marker = `moksha-content-${network}`;
  const scope = globalThis as unknown as Record<string, unknown>;
  if (scope[marker]) return;
  scope[marker] = true;

  const root = document.documentElement;
  root?.setAttribute("data-eigenwallet-extension", "__MOKSHA_VERSION__");
  root?.setAttribute("data-eigenwallet-extension-network", network);

  const SELECTOR = `eigenwallet-swap[v="1"][network="${network}"]`;
  const INITIAL_HEIGHT = 480;
  const MIN_HEIGHT = 120;
  const MAX_HEIGHT = 4_000;
  const READY_DEADLINE_MS = 30_000;
  const MOUNT_DELAYS_MS = [0, 1_000, 2_000, 4_000];
  const STABLE_MS = 20_000;
  const CLOSE_WINDOW_MS = 5 * 60_000;
  const REGISTRATION_WAIT_LIMIT_MS = 120_000;
  const GAVE_UP = "Eigenwallet did not show its swap widget here.";
  const WIDGET_URL = browser.runtime.getURL("widget.html");

  type State =
    | "registering"
    | "waiting"
    | "loading"
    | "live"
    | "lost"
    | "stopped";

  interface Mount {
    readonly tag: Element;
    readonly root: ShadowRoot;
    readonly maker: string | null;
    readonly amount: string | null;
    readonly background: string | null;
    readonly theme: string | null;
    state: State;
    nonce: string | null;
    frame: HTMLIFrameElement | null;
    host: HTMLDivElement | null;
    session: string | null;
    attempts: number;
    closes: number[];
    waited: number;
    timer: ReturnType<typeof setTimeout> | undefined;
    generation: number;
  }

  const upgraded = new WeakSet<Element>();
  const mounts = new WeakMap<Element, Mount>();
  const placed = new Set<Mount>();
  const owned = new Map<string, Mount>();

  const HOST_STYLE = ":host{display:block}";

  function show(mount: Mount, node: Node): void {
    const style = document.createElement("style");
    style.textContent = HOST_STYLE;
    mount.root.replaceChildren(style, node);
  }

  function showFrame(mount: Mount, frame: Node): void {
    const host = document.createElement("div");
    const inner = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = HOST_STYLE;
    inner.replaceChildren(style, frame);
    retire(mount);
    mount.host = host;
    show(mount, host);
  }

  function release(mount: Mount): void {
    clearTimeout(mount.timer);
    mount.timer = undefined;
    mount.generation += 1;
    if (mount.nonce !== null) owned.delete(mount.nonce);
    mount.nonce = null;
  }

  function retire(mount: Mount): void {
    mount.host?.remove();
    mount.host = null;
  }

  function intact(mount: Mount): boolean {
    return mount.host !== null && mount.host.parentNode === mount.root;
  }

  function stop(mount: Mount, reason: unknown): void {
    release(mount);
    retire(mount);
    mount.state = "stopped";
    mount.frame = null;
    show(mount, document.createElement("slot"));
    console.warn(GAVE_UP, reason);
  }

  function widgetFrame(mount: Mount, nonce: string): HTMLIFrameElement {
    const frame = document.createElement("iframe");
    frame.src = `${WIDGET_URL}#${nonce}`;
    frame.title = "Eigenwallet swap";
    frame.style.cssText = `display:block;width:100%;height:${INITIAL_HEIGHT}px;border:0;color-scheme:light`;
    let loads = 0;
    frame.addEventListener("load", () => {
      loads += 1;
      if (loads > 1 && mount.nonce === nonce)
        remount(mount, "The page loaded the swap widget again.");
    });
    return frame;
  }

  function mountFrame(mount: Mount): void {
    release(mount);
    mount.state = "registering";
    const generation = mount.generation;
    const current = () => generation === mount.generation;
    browser.runtime
      .sendMessage({
        type: "moksha-widget-register",
        network,
        maker: mount.maker,
        ...(mount.amount !== null ? { amount: mount.amount } : {}),
        ...(mount.background !== null ? { background: mount.background } : {}),
        ...(mount.theme !== null ? { theme: mount.theme } : {}),
      })
      .then((reply) => {
        if (!current()) return;
        const { session, nonce, wait } = (reply ?? {}) as Record<
          string,
          unknown
        >;
        if (typeof session !== "string")
          throw new Error("The extension did not register this swap widget");
        if (typeof wait === "number") {
          mount.waited += wait;
          if (mount.waited > REGISTRATION_WAIT_LIMIT_MS)
            throw new Error(
              "The tab has no free registration for the swap widget",
            );
          mount.state = "waiting";
          mount.timer = setTimeout(() => mountFrame(mount), wait);
          return;
        }
        if (typeof nonce !== "string")
          throw new Error("The extension did not register this swap widget");
        const frame = widgetFrame(mount, nonce);
        mount.state = "loading";
        mount.attempts += 1;
        mount.waited = 0;
        mount.session = session;
        mount.nonce = nonce;
        mount.frame = frame;
        owned.set(nonce, mount);
        showFrame(mount, frame);
        mount.timer = setTimeout(() => overdue(mount), READY_DEADLINE_MS);
      })
      .catch((error: unknown) => {
        if (current()) stop(mount, error);
      });
  }

  function restart(mount: Mount): void {
    mount.attempts = 0;
    mount.closes = [];
    mount.waited = 0;
    mountFrame(mount);
  }

  function remount(mount: Mount, reason: string): void {
    release(mount);
    const delay = MOUNT_DELAYS_MS[mount.attempts];
    if (delay === undefined) {
      stop(mount, reason);
      return;
    }
    mount.state = "waiting";
    mount.timer = setTimeout(() => mountFrame(mount), delay);
  }

  function reopen(mount: Mount): void {
    const now = Date.now();
    const recent = mount.closes.filter((at) => now - at < CLOSE_WINDOW_MS);
    mount.attempts = Math.max(mount.attempts, recent.length);
    mount.closes = [...recent, now];
    remount(mount, "The swap widget lost its connection.");
  }

  function overdue(mount: Mount): void {
    mount.timer = undefined;
    remount(mount, "The swap widget did not connect in time.");
  }

  function inheritedRoot(tag: Element): ShadowRoot | null {
    const root = shadowRootOf(tag);
    if (root === null || root.mode !== "closed") return null;
    const host = root.querySelector("div");
    const inner = host === null ? null : shadowRootOf(host);
    const address = inner?.querySelector("iframe")?.getAttribute("src");
    if (/^(chrome|moz)-extension:\/\/[^/]+\/widget\.html#/.test(address ?? ""))
      return root;
    const [style, slot, extra] = root.children;
    if (style?.tagName !== "STYLE" || style.textContent !== HOST_STYLE || extra)
      return null;
    if (slot && (slot.tagName !== "SLOT" || slot.hasAttribute("name")))
      return null;
    return root;
  }

  function shadowRootOf(tag: Element): ShadowRoot | null {
    const dom = (
      globalThis as {
        chrome?: {
          dom?: { openOrClosedShadowRoot?: (element: Element) => ShadowRoot | null };
        };
      }
    ).chrome?.dom;
    if (dom?.openOrClosedShadowRoot !== undefined)
      return dom.openOrClosedShadowRoot(tag);
    return tag.openOrClosedShadowRoot;
  }

  function attachRoot(tag: Element): ShadowRoot | null {
    try {
      return tag.attachShadow({ mode: "closed" });
    } catch {
      return null;
    }
  }

  function upgrade(tag: Element): void {
    const root = inheritedRoot(tag) ?? attachRoot(tag);
    if (root === null) return;
    const created: Mount = {
      tag,
      root,
      maker: tag.getAttribute("maker"),
      amount: tag.getAttribute("amount"),
      background: tag.getAttribute("background"),
      theme: tag.getAttribute("theme"),
      state: "registering",
      nonce: null,
      host: null,
      frame: null,
      session: null,
      attempts: 0,
      closes: [],
      waited: 0,
      timer: undefined,
      generation: 0,
    };
    mounts.set(tag, created);
    placed.add(created);
    show(created, document.createElement("slot"));
    mountFrame(created);
  }

  function upgradeNewTags(): void {
    for (const tag of document.querySelectorAll(SELECTOR)) {
      if (upgraded.has(tag)) continue;
      upgraded.add(tag);
      try {
        upgrade(tag);
      } catch (error) {
        console.warn(GAVE_UP, error);
      }
    }
  }

  function detach(mount: Mount): void {
    placed.delete(mount);
    if (mount.state === "stopped") {
      if (!intact(mount)) retire(mount);
      return;
    }
    release(mount);
    if (!intact(mount)) retire(mount);
    mount.state = "lost";
  }

  function reinsert(mount: Mount): void {
    placed.add(mount);
    if (mount.state === "lost")
      remount(mount, "The page put the swap tag back.");
    else if (mount.state === "stopped") restart(mount);
  }

  const tagsIn = (node: Node): Element[] =>
    node instanceof Element
      ? [
          ...(node.matches(SELECTOR) ? [node] : []),
          ...node.querySelectorAll(SELECTOR),
        ]
      : [];

  function pageChanged(records: MutationRecord[]): void {
    for (const mount of placed) if (!mount.tag.isConnected) detach(mount);
    for (const record of records)
      for (const node of record.addedNodes)
        for (const tag of tagsIn(node)) {
          const mount = mounts.get(tag);
          if (mount !== undefined && tag.isConnected) reinsert(mount);
        }
    upgradeNewTags();
  }

  function retry(session: string): void {
    for (const mount of placed) {
      if (
        (mount.state === "live" || mount.state === "loading") &&
        mount.session === session &&
        intact(mount)
      )
        continue;
      restart(mount);
    }
    upgradeNewTags();
  }

  const fromBackground = (sender: ExtensionSender) =>
    sender.id === browser.runtime.id && sender.tab === undefined;

  browser.runtime.onMessage.addListener((message, sender) => {
    if (message === undefined || !fromBackground(sender)) return undefined;
    if (message.type === "moksha-content-present") return Promise.resolve(true);
    if (
      message.type === "moksha-widget-retry" &&
      typeof message.session === "string"
    ) {
      retry(message.session);
      return Promise.resolve(true);
    }
    const target =
      typeof message.widget === "string"
        ? owned.get(message.widget)
        : undefined;
    if (target === undefined) return undefined;
    if (message.type === "moksha-widget-ready") {
      clearTimeout(target.timer);
      target.state = "live";
      target.timer = setTimeout(() => {
        target.timer = undefined;
        target.attempts = 0;
      }, STABLE_MS);
    } else if (
      message.type === "moksha-widget-refused" &&
      typeof message.retry === "boolean"
    ) {
      if (message.retry)
        remount(target, "The extension refused the swap widget's nonce.");
      else stop(target, "The extension refused this swap widget.");
    } else if (
      message.type === "moksha-widget-closed" &&
      typeof message.retry === "boolean"
    ) {
      if (message.retry) reopen(target);
      else {
        release(target);
        target.state = "stopped";
      }
    } else if (
      message.type === "moksha-widget-height" &&
      typeof message.height === "number" &&
      Number.isFinite(message.height) &&
      target.frame !== null
    ) {
      const height = Math.min(
        MAX_HEIGHT,
        Math.max(MIN_HEIGHT, Math.ceil(message.height)),
      );
      target.frame.style.height = `${height}px`;
    }
    return undefined;
  });

  function restore(mount: Mount): void {
    if (mount.state === "live") {
      mount.attempts = 0;
      mount.waited = 0;
    }
    remount(mount, "The page came back from the back-forward cache.");
  }

  window.addEventListener("pageshow", (event) => {
    if (!event.isTrusted || !event.persisted) return;
    for (const mount of placed) {
      if (mount.state === "registering") mountFrame(mount);
      else if (mount.state === "stopped") restart(mount);
      else if (mount.state === "live" || mount.state === "loading") restore(mount);
    }
  });

  new MutationObserver(pageChanged).observe(document, {
    childList: true,
    subtree: true,
  });
  upgradeNewTags();
})();

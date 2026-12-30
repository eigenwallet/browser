// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

const MARKER = "moksha-content-__MOKSHA_NETWORK__";
const MAKER =
  '{"label":"Test maker","address":"/dns4/a.test/tcp/443/wss/p2p/id"}';

const observers: MutationObserver[] = [];
const PageObserver = MutationObserver;
class TrackedObserver extends PageObserver {
  constructor(callback: MutationCallback) {
    super(callback);
    observers.push(this);
  }
}

const windowListeners: [string, EventListenerOrEventListenerObject][] = [];

const pageAttachShadow = Element.prototype.attachShadow;
const roots = new WeakMap<Element, ShadowRoot>();

afterEach(() => {
  vi.useRealTimers();
  for (const observer of observers.splice(0)) observer.disconnect();
  for (const [type, listener] of windowListeners.splice(0))
    window.removeEventListener(type, listener);
  Reflect.deleteProperty(globalThis, MARKER);
  Reflect.deleteProperty(Element.prototype, "openOrClosedShadowRoot");
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

function swapTag(attributes: Record<string, string> = {}) {
  const tag = document.createElement("eigenwallet-swap");
  const all = { v: "1", network: "__MOKSHA_NETWORK__", maker: MAKER };
  for (const [name, value] of Object.entries({ ...all, ...attributes }))
    tag.setAttribute(name, value);
  tag.innerHTML = "<p>Install the extension</p>";
  document.body.append(tag);
  return tag;
}

async function inject(register: (message: object) => Promise<unknown>) {
  let receive!: (message: unknown, sender: unknown) => unknown;
  const runtime = {
    id: "moksha",
    getURL: (path: string) => `moz-extension://wallet/${path}`,
    sendMessage: vi.fn(register),
    onMessage: {
      addListener: vi.fn((fn: typeof receive) => {
        receive = fn;
      }),
    },
  };
  vi.stubGlobal("browser", { runtime });
  vi.stubGlobal("MutationObserver", TrackedObserver);
  const addListener = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject) => {
      windowListeners.push([type, listener]);
      addListener(type, listener);
    },
  );
  vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (
    this: Element,
    init,
  ) {
    const root = pageAttachShadow.call(this, init);
    roots.set(this, root);
    return root;
  });
  Object.defineProperty(Element.prototype, "openOrClosedShadowRoot", {
    configurable: true,
    get(this: Element) {
      return roots.get(this) ?? this.shadowRoot;
    },
  });
  vi.resetModules();
  // @ts-expect-error Packaged directly by Firefox.
  await import("../firefox/content.ts");
  const settled = () =>
    vi.isFakeTimers()
      ? vi.advanceTimersByTimeAsync(0)
      : new Promise((resolve) => setTimeout(resolve));
  await settled();
  const frame = (tag: Element) => {
    const host = roots.get(tag)?.querySelector("div");
    return host ? (roots.get(host)?.querySelector("iframe") ?? null) : null;
  };
  const nonce = (tag: Element) =>
    frame(tag)?.getAttribute("src")?.split("#")[1];
  const fallback = (tag: Element) =>
    roots.get(tag)?.querySelector("slot") !== null && frame(tag) === null;
  const background = { id: "moksha" };
  const height = (message: object, sender: object = background) =>
    receive({ type: "moksha-widget-height", ...message }, sender);
  const retry = (session = ONE, sender: object = background) =>
    receive({ type: "moksha-widget-retry", session }, sender);
  const closed = (widget: unknown, retry: boolean) =>
    receive({ type: "moksha-widget-closed", widget, retry }, background);
  const ready = (widget: unknown, sender: object = background) =>
    receive({ type: "moksha-widget-ready", widget }, sender);
  const refused = (
    widget: unknown,
    retry: boolean,
    sender: object = background,
  ) => receive({ type: "moksha-widget-refused", widget, retry }, sender);
  const load = (tag: Element) => frame(tag)!.dispatchEvent(new Event("load"));
  return {
    runtime,
    receive,
    roots,
    frame,
    nonce,
    fallback,
    height,
    retry,
    closed,
    ready,
    refused,
    load,
    settled,
  };
}

const ONE = "1".repeat(32);
const TWO = "2".repeat(32);

const accept =
  (nonce = "a".repeat(32)) =>
  async () => ({ session: ONE, nonce });

function nonces(session = () => ONE) {
  let issued = 0;
  return async () => ({
    session: session(),
    nonce: (++issued).toString(16).padStart(32, "0"),
  });
}
const nth = (n: number) => n.toString(16).padStart(32, "0");

it("puts the widget frame in a closed shadow root that hides the fallback", async () => {
  const tag = swapTag();
  const { runtime, roots, frame } = await inject(accept("ab".repeat(16)));

  expect(runtime.sendMessage).toHaveBeenCalledOnce();
  expect(runtime.sendMessage).toHaveBeenCalledWith({
    type: "moksha-widget-register",
    network: "__MOKSHA_NETWORK__",
    maker: MAKER,
  });
  expect(tag.shadowRoot).toBeNull();
  expect(document.querySelector("iframe")).toBeNull();
  const root = roots.get(tag)!;
  expect(root.mode).toBe("closed");
  expect(root.querySelector("slot")).toBeNull();
  expect(tag.innerHTML).toBe("<p>Install the extension</p>");
  expect(root.querySelectorAll("iframe")).toHaveLength(0);
  const host = root.querySelector("div")!;
  expect(host).not.toBeNull();
  expect(roots.get(host)!.mode).toBe("closed");
  expect(roots.get(host)!.querySelectorAll("iframe")).toHaveLength(1);
  expect(frame(tag)!.getAttribute("src")).toBe(
    `moz-extension://wallet/widget.html#${"ab".repeat(16)}`,
  );
});

it("opens no channel to the page's JavaScript", async () => {
  const post = vi.spyOn(window, "postMessage");
  const listen = vi.spyOn(window, "addEventListener");
  swapTag();
  await inject(accept());

  expect(post).not.toHaveBeenCalled();
  expect(listen.mock.calls.map(([type]) => type)).not.toContain("message");
});

it.each([
  ["another version", { v: "2" }],
  ["another network", { network: "other" }],
])("leaves a tag of %s to its fallback", async (_name, attributes) => {
  const tag = swapTag(attributes);
  const { runtime, roots } = await inject(accept());

  expect(runtime.sendMessage).not.toHaveBeenCalled();
  expect(roots.has(tag)).toBe(false);
});

it.each([
  ["rejects", () => Promise.reject(new Error("Website access is disabled"))],
  ["gives no nonce", async () => ({ session: ONE })],
  ["gives no session", async () => ({ nonce: "a".repeat(32) })],
])(
  "keeps the fallback when the background page %s",
  async (_name, register) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const tag = swapTag();
    const { fallback } = await inject(register);

    expect(fallback(tag)).toBe(true);
    expect(warn).toHaveBeenCalledOnce();
  },
);

it("asks for no nonce for a tag that cannot have the widget's root", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const tag = swapTag();
  tag.attachShadow({ mode: "open" });
  const { runtime } = await inject(accept());

  expect(runtime.sendMessage).not.toHaveBeenCalled();
  expect(tag.shadowRoot!.childNodes).toHaveLength(0);
});

it("takes the shadow root that the content script of an earlier start of the extension left", async () => {
  const tag = swapTag();
  const first = await inject(accept("a".repeat(32)));
  const dead = first.frame(tag)!;
  expect(first.nonce(tag)).toBe("a".repeat(32));

  for (const observer of observers.splice(0)) observer.disconnect();
  Reflect.deleteProperty(globalThis, MARKER);
  dead.setAttribute("src", `chrome-extension://earlier/widget.html#${"a".repeat(32)}`);
  const second = await inject(accept("b".repeat(32)));

  expect(second.runtime.sendMessage).toHaveBeenCalledOnce();
  expect(second.nonce(tag)).toBe("b".repeat(32));
  expect(dead.isConnected).toBe(false);
});

it("takes back a swap tag that was left showing its fallback", async () => {
  const tag = swapTag();
  const root = pageAttachShadow.call(tag, { mode: "closed" });
  roots.set(tag, root);
  const style = document.createElement("style");
  style.textContent = ":host{display:block}";
  root.replaceChildren(style, document.createElement("slot"));

  const taken = await inject(accept("cd".repeat(16)));
  expect(taken.runtime.sendMessage).toHaveBeenCalledOnce();
  expect(taken.nonce(tag)).toBe("cd".repeat(16));
});

it.each([
  [
    "a frame of the site page",
    '<iframe src="https://site.test/widget.html#a"></iframe>',
  ],
  ["no frame", "<slot></slot>"],
])(
  "leaves a closed shadow root with %s, which is not the extension's own",
  async (_name, content) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const tag = swapTag();
    const root = pageAttachShadow.call(tag, { mode: "closed" });
    roots.set(tag, root);
    root.innerHTML = content;
    const { runtime } = await inject(accept());

    expect(runtime.sendMessage).not.toHaveBeenCalled();
    expect(root.innerHTML).toBe(content);
  },
);

it("tries a refused tag again when the background page says the website was enabled", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  let enabled = false;
  const tag = swapTag();
  const { runtime, fallback, nonce, retry, settled } = await inject(
    async () => {
      if (!enabled) throw new Error("Website access is not enabled");
      return { session: ONE, nonce: "c".repeat(32) };
    },
  );
  expect(fallback(tag)).toBe(true);
  document.body.append(document.createElement("p"));
  await settled();
  expect(runtime.sendMessage).toHaveBeenCalledOnce();

  expect(retry(ONE, { id: "moksha", tab: { id: 1 } })).toBeUndefined();
  expect(retry(ONE, { id: "other" })).toBeUndefined();
  await settled();
  expect(runtime.sendMessage).toHaveBeenCalledOnce();

  enabled = true;
  expect(await retry()).toBe(true);
  await settled();
  expect(runtime.sendMessage).toHaveBeenCalledTimes(2);
  expect(nonce(tag)).toBe("c".repeat(32));
});

it("gives every tag a new frame when a new background page can serve them", async () => {
  const first = swapTag();
  const second = swapTag();
  const { runtime, frame, nonce, ready, retry, settled } =
    await inject(nonces());
  ready(nth(1));
  ready(nth(2));
  const old = frame(first);

  await retry(TWO);
  await settled();
  expect(runtime.sendMessage).toHaveBeenCalledTimes(4);
  expect([nonce(first), nonce(second)].sort()).toEqual([nth(3), nth(4)]);
  expect(frame(first)).not.toBe(old);
  expect(old!.isConnected).toBe(false);
});

it("keeps the working and loading frames of the same background page on a retry", async () => {
  vi.useFakeTimers();
  const working = swapTag();
  const loading = swapTag();
  const { runtime, frame, nonce, ready, retry, settled } =
    await inject(nonces());
  ready(nth(1));
  const frames = [frame(working), frame(loading)];

  await retry(ONE);
  await settled();
  expect(runtime.sendMessage).toHaveBeenCalledTimes(2);
  expect([frame(working), frame(loading)]).toEqual(frames);
  await vi.advanceTimersByTimeAsync(30_000 + 1_000);
  expect(nonce(working)).toBe(nth(1));
  expect(nonce(loading)).toBe(nth(3));
});

it.each([
  ["the same background page", ONE],
  ["a new background page", TWO],
])(
  "asks again for a registration on its way when %s sends a retry, and ignores the late answer",
  async (_name, session) => {
    const answers: ((reply: unknown) => void)[] = [];
    const register = () =>
      new Promise((resolve) => {
        answers.push(resolve);
      });
    const tag = swapTag();
    const { runtime, nonce, retry, settled } = await inject(register);
    await retry(session);
    expect(runtime.sendMessage).toHaveBeenCalledTimes(2);
    answers[0]({ session: ONE, nonce: nth(1) });
    await settled();
    expect(nonce(tag)).toBeUndefined();
    answers[1]({ session, nonce: nth(2) });
    await settled();
    expect(nonce(tag)).toBe(nth(2));
  },
);

it("recovers a registration that the background page never answers at the next retry", async () => {
  const tag = swapTag();
  let answered = false;
  const { runtime, nonce, retry, settled } = await inject(() =>
    answered
      ? Promise.resolve({ session: ONE, nonce: nth(2) })
      : new Promise(() => {}),
  );
  answered = true;
  await retry(ONE);
  await settled();
  expect(runtime.sendMessage).toHaveBeenCalledTimes(2);
  expect(nonce(tag)).toBe(nth(2));
});

it("asks again when a registration failed while a new background page started", async () => {
  const failures: ((error: Error) => void)[] = [];
  const tag = swapTag();
  const { runtime, nonce, fallback, retry, settled } = await inject(
    () =>
      new Promise((resolve, reject) => {
        failures.push(reject);
        if (failures.length > 1) resolve({ session: TWO, nonce: nth(2) });
      }),
  );
  await retry(TWO);
  failures[0](new Error("The background page unloaded"));
  await settled();
  expect(runtime.sendMessage).toHaveBeenCalledTimes(2);
  expect(fallback(tag)).toBe(false);
  expect(nonce(tag)).toBe(nth(2));
});

it("waits for a free registration when the tab has too many, and counts no failed mount", async () => {
  vi.useFakeTimers();
  let busy = 6;
  const tag = swapTag();
  const { runtime, nonce, fallback } = await inject(async () =>
    busy-- > 0
      ? { session: ONE, wait: 3_000 }
      : { session: ONE, nonce: nth(1) },
  );
  expect(runtime.sendMessage).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(2_999);
  expect(runtime.sendMessage).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1 + 5 * 3_000);
  expect(runtime.sendMessage).toHaveBeenCalledTimes(7);
  expect(fallback(tag)).toBe(false);
  expect(nonce(tag)).toBe(nth(1));
});

it("waits at most 120 seconds for a free registration, then shows the fallback", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const tag = swapTag();
  const { runtime, fallback } = await inject(async () => ({
    session: ONE,
    wait: 10_000,
  }));
  await vi.advanceTimersByTimeAsync(120_000);
  expect(runtime.sendMessage).toHaveBeenCalledTimes(13);
  expect(fallback(tag)).toBe(true);
  expect(warn).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(runtime.sendMessage).toHaveBeenCalledTimes(13);
});

it("counts a widget that closes soon after it works as a failed mount", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const tag = swapTag();
  const { runtime, nonce, fallback, ready, closed } = await inject(nonces());
  for (const [n, delay] of [
    [1, 1_000],
    [2, 2_000],
    [3, 4_000],
  ]) {
    ready(nth(n));
    await vi.advanceTimersByTimeAsync(19_000);
    closed(nth(n), true);
    await vi.advanceTimersByTimeAsync(delay);
    expect(nonce(tag)).toBe(nth(n + 1));
  }
  ready(nth(4));
  closed(nth(4), true);
  expect(fallback(tag)).toBe(true);
  expect(warn).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(runtime.sendMessage).toHaveBeenCalledTimes(4);
});

it("counts the recent closes of a widget that works longer than 20 s as failed mounts", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const tag = swapTag();
  const { runtime, nonce, fallback, ready, closed } = await inject(nonces());
  for (const [n, delay] of [
    [1, 0],
    [2, 1_000],
    [3, 2_000],
    [4, 4_000],
  ]) {
    ready(nth(n));
    await vi.advanceTimersByTimeAsync(21_000);
    closed(nth(n), true);
    await vi.advanceTimersByTimeAsync(Math.max(0, delay - 1));
    if (delay > 0) {
      expect(nonce(tag)).toBe(nth(n));
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(nonce(tag)).toBe(nth(n + 1));
  }
  ready(nth(5));
  await vi.advanceTimersByTimeAsync(21_000);
  closed(nth(5), true);
  expect(fallback(tag)).toBe(true);
  expect(warn).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(runtime.sendMessage).toHaveBeenCalledTimes(5);
});

it("mounts a working widget at once again when its last close is 5 minutes ago", async () => {
  vi.useFakeTimers();
  const tag = swapTag();
  const { nonce, ready, closed, settled } = await inject(nonces());
  for (const n of [1, 2, 3, 4, 5, 6]) {
    ready(nth(n));
    await vi.advanceTimersByTimeAsync(300_000);
    closed(nth(n), true);
    await settled();
    expect(nonce(tag)).toBe(nth(n + 1));
  }
});

it("mounts again when the background page closed a widget's port and a new frame can work", async () => {
  vi.useFakeTimers();
  const tag = swapTag();
  const { runtime, nonce, frame, fallback, ready, closed, retry, settled } =
    await inject(nonces());
  ready(nth(1));
  await vi.advanceTimersByTimeAsync(20_000);
  closed(nth(1), true);
  await settled();
  expect(nonce(tag)).toBe(nth(2));

  ready(nth(2));
  const closedFrame = frame(tag);
  closed(nth(2), false);
  await settled();
  expect(runtime.sendMessage).toHaveBeenCalledTimes(2);
  expect(frame(tag)).toBe(closedFrame);
  expect(fallback(tag)).toBe(false);
  await retry(ONE);
  await settled();
  expect(nonce(tag)).toBe(nth(3));
});

it("mounts the widgets again when the page comes back from the back-forward cache", async () => {
  vi.useFakeTimers();
  const shown = swapTag();
  const { runtime, nonce, ready, settled } = await inject(nonces());
  ready(nth(1));
  await vi.advanceTimersByTimeAsync(20_000);
  const [, listener] = windowListeners.find(([type]) => type === "pageshow")!;
  const pageshow = (persisted: boolean) =>
    (listener as EventListener)({ isTrusted: true, persisted } as never);
  pageshow(false);
  await settled();
  expect(runtime.sendMessage).toHaveBeenCalledOnce();
  pageshow(true);
  await settled();
  expect(nonce(shown)).toBe(nth(2));
});

it("gives a widget that worked the full number of tries after each back-forward cache restore", async () => {
  vi.useFakeTimers();
  const shown = swapTag();
  const { runtime, nonce, fallback, ready, settled } = await inject(nonces());
  const [, listener] = windowListeners.find(([type]) => type === "pageshow")!;
  const restore = async () => {
    (listener as EventListener)({ isTrusted: true, persisted: true } as never);
    await vi.advanceTimersByTimeAsync(10_000);
  };

  for (let n = 1; n <= 5; n += 1) {
    ready(nth(n));
    await settled();
    expect(runtime.sendMessage).toHaveBeenCalledTimes(n);
    expect(nonce(shown)).toBe(nth(n));
    await restore();
  }
  expect(fallback(shown)).toBe(false);
  expect(nonce(shown)).toBe(nth(6));
});

it("ignores a pageshow event that the page dispatches", async () => {
  vi.useFakeTimers();
  const shown = swapTag();
  const { runtime, nonce, ready } = await inject(nonces());
  ready(nth(1));
  const event = new Event("pageshow");
  Object.defineProperty(event, "persisted", { value: true });
  window.dispatchEvent(event);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(runtime.sendMessage).toHaveBeenCalledOnce();
  expect(nonce(shown)).toBe(nth(1));
});

it("mounts a tag again when the background page refused its nonce, and ignores nonces it does not own", async () => {
  vi.useFakeTimers();
  const tag = swapTag();
  const { runtime, nonce, refused, settled } = await inject(nonces());

  refused("f".repeat(32), true);
  refused(nth(1), true, { id: "moksha", tab: { id: 1 } });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(runtime.sendMessage).toHaveBeenCalledOnce();

  refused(nth(1), true);
  await settled();
  expect(nonce(tag)).toBe(nth(1));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(nonce(tag)).toBe(nth(2));
  refused(nth(1), false);
  expect(nonce(tag)).toBe(nth(2));
});

it("shows the fallback, and asks no more, when the background page says that a new nonce cannot help", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const tag = swapTag();
  const { runtime, fallback, refused, height } = await inject(nonces());

  refused(nth(1), false);
  expect(fallback(tag)).toBe(true);
  expect(warn).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(runtime.sendMessage).toHaveBeenCalledOnce();
  height({ widget: nth(1), height: 700 });
  expect(fallback(tag)).toBe(true);
});

it("mounts a frame again that does not work in time, a few times, then shows the fallback", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const tag = swapTag();
  const { runtime, nonce, fallback } = await inject(nonces());

  await vi.advanceTimersByTimeAsync(29_999);
  expect(nonce(tag)).toBe(nth(1));
  await vi.advanceTimersByTimeAsync(1 + 1_000);
  expect(nonce(tag)).toBe(nth(2));
  await vi.advanceTimersByTimeAsync(30_000 + 2_000);
  expect(nonce(tag)).toBe(nth(3));
  await vi.advanceTimersByTimeAsync(30_000 + 4_000);
  expect(nonce(tag)).toBe(nth(4));
  expect(warn).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(30_000);
  expect(fallback(tag)).toBe(true);
  expect(warn).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(runtime.sendMessage).toHaveBeenCalledTimes(4);
});

it("gives a widget that worked its full number of tries again", async () => {
  vi.useFakeTimers();
  const tag = swapTag();
  const { nonce, fallback, ready, refused, settled } = await inject(nonces());

  refused(nth(1), true);
  await vi.advanceTimersByTimeAsync(1_000);
  refused(nth(2), true);
  await vi.advanceTimersByTimeAsync(2_000);
  ready(nth(3));
  await vi.advanceTimersByTimeAsync(600_000);
  expect(nonce(tag)).toBe(nth(3));

  refused(nth(3), true);
  await settled();
  expect(nonce(tag)).toBe(nth(4));
  refused(nth(4), true);
  await vi.advanceTimersByTimeAsync(1_000);
  refused(nth(5), true);
  await vi.advanceTimersByTimeAsync(2_000);
  refused(nth(6), true);
  await vi.advanceTimersByTimeAsync(4_000);
  expect(nonce(tag)).toBe(nth(7));
  refused(nth(7), true);
  expect(fallback(tag)).toBe(true);
});

it("mounts a tag again when its frame loads a second time", async () => {
  vi.useFakeTimers();
  const tag = swapTag();
  const { nonce, load, ready } = await inject(nonces());

  load(tag);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(nonce(tag)).toBe(nth(1));

  ready(nth(1));

  document.body.append(tag);
  load(tag);
  await vi.advanceTimersByTimeAsync(999);
  expect(nonce(tag)).toBe(nth(1));
  await vi.advanceTimersByTimeAsync(1);
  expect(nonce(tag)).toBe(nth(2));
});

it("leaves a frame alone while its tag is out of the page", async () => {
  vi.useFakeTimers();
  const tag = swapTag();
  const { runtime, nonce } = await inject(nonces());

  tag.remove();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(runtime.sendMessage).toHaveBeenCalledOnce();
  expect(nonce(tag)).toBe(nth(1));
});

it("mounts a tag again whose widget iframe the page took out of it", async () => {
  const tag = swapTag();
  const { runtime, roots, nonce, ready, retry, settled } =
    await inject(nonces());
  ready(nth(1));
  const host = roots.get(tag)!.querySelector("div")!;
  host.remove();

  retry();
  await settled();
  expect(runtime.sendMessage).toHaveBeenCalledTimes(2);
  expect(nonce(tag)).toBe(nth(2));
});

it("takes a moved widget iframe out of the page when it mounts again", async () => {
  const tag = swapTag();
  const { runtime, roots, nonce, ready, retry, settled } =
    await inject(nonces());
  ready(nth(1));
  const host = roots.get(tag)!.querySelector("div")!;
  document.body.append(host);

  retry();
  await settled();
  expect(runtime.sendMessage).toHaveBeenCalledTimes(2);
  expect(nonce(tag)).toBe(nth(2));
  expect(host.isConnected).toBe(false);
});

it("ends a moved widget iframe when the page removes its swap tag", async () => {
  const tag = swapTag();
  const { roots, ready, settled } = await inject(nonces());
  ready(nth(1));
  const host = roots.get(tag)!.querySelector("div")!;
  document.body.append(host);

  tag.remove();
  await settled();
  expect(host.isConnected).toBe(false);
});

it("drops the timers and frames of tags that the page removed", async () => {
  vi.useFakeTimers();
  const waiting = swapTag();
  const loading = swapTag();
  const { runtime, frame, height, refused, settled } = await inject(nonces());
  refused(nth(1), true);
  expect(runtime.sendMessage).toHaveBeenCalledTimes(2);
  const style = frame(loading)!.style;
  const initial = style.height;
  waiting.remove();
  loading.remove();
  await settled();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(runtime.sendMessage).toHaveBeenCalledTimes(2);
  height({ widget: nth(2), height: 700 });
  expect(style.height).toBe(initial);
});

it("mounts a tag that the page puts back, also one that was out during a retry", async () => {
  vi.useFakeTimers();
  const tag = swapTag();
  let session = ONE;
  const { runtime, nonce, ready, retry, settled } = await inject(
    nonces(() => session),
  );
  ready(nth(1));
  await vi.advanceTimersByTimeAsync(20_000);
  tag.remove();
  await settled();
  session = TWO;
  await retry(TWO);
  await settled();
  expect(runtime.sendMessage).toHaveBeenCalledOnce();

  document.body.append(tag);
  await settled();
  await settled();
  expect(runtime.sendMessage).toHaveBeenCalledTimes(2);
  expect(nonce(tag)).toBe(nth(2));
});

it("gives a tag on its fallback a new try when the page puts it in again", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const tag = swapTag();
  const { runtime, nonce, fallback, refused, settled } = await inject(nonces());
  refused(nth(1), false);
  expect(fallback(tag)).toBe(true);

  document.body.prepend(document.createElement("p"));
  document.body.prepend(tag);
  await settled();
  expect(runtime.sendMessage).toHaveBeenCalledTimes(2);
  expect(nonce(tag)).toBe(nth(2));
});

it("upgrades a tag that the page adds later, and each tag once", async () => {
  const { runtime, frame, settled } = await inject(accept());
  expect(runtime.sendMessage).not.toHaveBeenCalled();

  const tag = swapTag();
  await settled();
  expect(frame(tag)).toBeDefined();

  document.body.append(document.createElement("p"));
  await settled();
  expect(runtime.sendMessage).toHaveBeenCalledOnce();
});

it("sets the frame's height only from the background page, within limits", async () => {
  const nonce = "c".repeat(32);
  const tag = swapTag();
  const { frame, height } = await inject(accept(nonce));
  const style = frame(tag)!.style;
  const initial = style.height;

  height({ widget: nonce, height: 700.2 });
  expect(style.height).toBe("701px");
  height({ widget: nonce, height: 1 });
  expect(style.height).toBe("120px");
  height({ widget: nonce, height: 1e9 });
  expect(style.height).toBe("4000px");

  style.height = initial;
  height({ widget: nonce, height: 700 }, { id: "moksha", tab: { id: 1 } });
  height({ widget: nonce, height: 700 }, { id: "other" });
  height({ widget: "d".repeat(32), height: 700 });
  height({ widget: nonce, height: "700" });
  height({ widget: nonce, height: Number.NaN });
  expect(style.height).toBe(initial);
});

it("does nothing when it is injected a second time", async () => {
  swapTag();
  const first = await inject(accept());
  expect(first.runtime.sendMessage).toHaveBeenCalledOnce();

  const second = await inject(accept());
  expect(second.runtime.sendMessage).not.toHaveBeenCalled();
  expect(second.runtime.onMessage.addListener).not.toHaveBeenCalled();
});

it("checks access again when a refused tag returns from the cache", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  let enabled = false;
  const tag = swapTag();
  const { runtime, fallback, nonce, settled } = await inject(async () => {
    if (!enabled) throw new Error("Website access is disabled");
    return { session: ONE, nonce: nth(1) };
  });
  const [, listener] = windowListeners.find(([type]) => type === "pageshow")!;
  const restore = async () => {
    (listener as EventListener)({ isTrusted: true, persisted: true } as never);
    await settled();
  };

  expect(fallback(tag)).toBe(true);
  await restore();
  expect(fallback(tag)).toBe(true);
  expect(runtime.sendMessage).toHaveBeenCalledTimes(2);

  enabled = true;
  await restore();
  expect(runtime.sendMessage).toHaveBeenCalledTimes(3);
  expect(nonce(tag)).toBe(nth(1));
});

it("answers a background presence check without mounting any widgets", async () => {
  const { receive, runtime } = await inject(accept());
  const message = { type: "moksha-content-present" };
  expect(await receive(message, { id: "moksha" })).toBe(true);
  expect(receive(message, { id: "moksha", tab: {} })).toBeUndefined();
  expect(receive(message, { id: "other" })).toBeUndefined();
  expect(runtime.sendMessage).not.toHaveBeenCalled();
});

// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  ExtensionMessage,
  ExtensionPort,
} from "@/shared/lib/extensionApi";
import type { WidgetSnapshot } from "@/state/widgetSnapshot";
import { THEME_HINT_KEY } from "@/app/themeHint";

const NONCE = "0123456789abcdef0123456789abcdef";
const MAKER =
  "/dns4/maker.test/tcp/443/wss/p2p/12D3KooWDtaNYVx22f9ZdqxMMDV9G2irvXocLpcnGTN4y84uQDSP";

const port = vi.hoisted(() => {
  const sent: { type: string; [field: string]: unknown }[] = [];
  const messageListeners: ((message: ExtensionMessage) => void)[] = [];
  const disconnectListeners: (() => void)[] = [];
  return {
    sent,
    messageListeners,
    disconnectListeners,
    connect: (_options: { name: string }) =>
      ({
        name: "moksha-widget",
        postMessage: (message: (typeof sent)[0]) => sent.push(message),
        disconnect: () => {},
        onMessage: { addListener: (fn) => messageListeners.push(fn) },
        onDisconnect: { addListener: (fn) => disconnectListeners.push(fn) },
      }) as ExtensionPort,
  };
});

vi.hoisted(() =>
  vi.stubGlobal("browser", {
    runtime: { connect: port.connect },
    storage: {
      session: {
        get: async () => ({}),
        set: async () => undefined,
        remove: async () => undefined,
      },
    },
  }),
);
vi.mock("@/extension/platform/extensionRole", async (original) => ({
  ...(await original<typeof import("@/extension/platform/extensionRole")>()),
  extensionRole: "widget",
  isWidget: true,
}));

const host = (message: object) => {
  for (const listener of port.messageListeners)
    listener(message as ExtensionMessage);
};
const notice = () =>
  document.querySelector('[data-testid="widget-notice"]')?.textContent;
const commands = () =>
  port.sent.flatMap((message) =>
    message.type === "command"
      ? [(message.command as { cmd: string }).cmd]
      : [],
  );

const READY: WidgetSnapshot = {
  engine: { phase: "ready" },
  captcha: {
    captchaChallenges: [],
    captchaError: null,
    captchaErrorRequest: null,
    captchaRetryFailures: 0,
    captchaRequest: { type: "idle" },
  },
  maker: { quotes: {}, nextRedialAttemptAtMs: {} },
  wallet: {
    wallet: "wallet-token",
    bitcoin: {
      revision: 1,
      max_giveable_sats: 199_000,
      max_giveable_fee_sats: 1_000,
    },
    activeWalletOperation: null,
  },
  engineQueries: { swapDrivers: { type: "idle" } },
  swaps: {
    progress: {},
    drivers: {},
    startFlows: {},
  },
};

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  location.hash = NONCE;
});

afterEach(() => {
  vi.restoreAllMocks();
});

it("installs its port as the engine channel, listens, and shows the form for a ready wallet", async () => {
  await import("@/widget");
  expect(port.sent).toEqual([{ type: "hello", nonce: NONCE }]);

  host({
    type: "ready",
    maker: { address: MAKER },
    theme: "dark",
    captchaUrl: "https://site.test/captcha.html",
  });

  await vi.waitFor(() => expect(port.sent.at(-1)).toEqual({ type: "listen" }), {
    timeout: 20_000,
  });
  await vi.waitFor(() => expect(notice()).toContain("Eigenwallet is starting"));

  host({ type: "event", data: JSON.stringify({ widgetSnapshot: READY }) });
  await vi.waitFor(() => {
    expect(
      document.querySelector('[data-testid="swap-widget"]'),
    ).not.toBeNull();
    expect(notice()).toBeUndefined();
  });
  await vi.waitFor(() => expect(commands()).toContain("subscribe_maker"));
  expect(getComputedStyle(document.documentElement).backgroundColor).toBe(
    "rgb(21, 21, 21)",
  );
  const { store } = await import("@/state/store");
  expect(store.getState().settings.theme).toBe("light");
  expect(localStorage.getItem(THEME_HINT_KEY)).toBeNull();

  for (const listener of port.disconnectListeners) listener();
  await vi.waitFor(() =>
    expect(notice()).toContain("Eigenwallet disconnected"),
  );
}, 30_000);

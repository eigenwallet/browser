import { afterEach, expect, it, vi } from "vitest";
import { isBackgroundPage } from "@/extension/platform/extensionRole";
import type { ExtensionPort } from "@/shared/lib/extensionApi";
import { WALLET_UI_PORT } from "@/extension/platform/walletTab";
import { WIDGET_PORT } from "@/widgetProtocol";
import { createWalletUiHost } from "./walletUiHost";

const startEngineOwner = vi.hoisted(() => vi.fn());
const installBackground = vi.hoisted(() => vi.fn());
const showStartupFailure = vi.hoisted(() => vi.fn());
const role = vi.hoisted(() => ({ current: "rejected" }));
vi.mock("@/extension/platform/extensionRole", async (original) => ({
  ...(await original<typeof import("@/extension/platform/extensionRole")>()),
  get extensionRole() {
    return role.current;
  },
}));
vi.mock("./engineOwner", () => ({
  promptPending: vi.fn(),
  promptQuestionsWaiting: vi.fn(),
  cancelPromptQuestions: vi.fn(),
  startEngineOwner,
}));
vi.mock("../../firefox/background", () => ({
  installBackground,
  openMoksha: vi.fn(),
  openPrompt: vi.fn(),
  openVerifyWidget: vi.fn(),
  setPromptQuestions: vi.fn(),
  showStartupFailure,
  clearStartupFailure: vi.fn(),
}));
vi.mock("virtual:moksha-site-config", () => ({
  default: {
    network: "testnet",
    development: false,
    grantLoopback: false,
    standardOrigins: [],
    defaultOrigins: [],
    installOrigins: [],
  },
}));

afterEach(() => {
  role.current = "rejected";
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.resetModules();
});

it("recognises only the browser's own background view", () => {
  const view = {};
  expect(
    isBackgroundPage({ extension: { getBackgroundPage: () => view } }, view),
  ).toBe(true);
  expect(
    isBackgroundPage({ extension: { getBackgroundPage: () => ({}) } }, view),
  ).toBe(false);
  expect(
    isBackgroundPage({ extension: { getBackgroundPage: () => null } }, view),
  ).toBe(false);
  expect(isBackgroundPage(undefined, view)).toBe(false);
});

it("starts nothing when background.html is opened manually in a tab", async () => {
  const body = { textContent: "" };
  vi.stubGlobal("document", { body });
  const addListener = vi.fn();
  vi.stubGlobal("browser", { runtime: { onMessage: { addListener } } });
  await expect(import("./background")).rejects.toThrow(
    "not the extension's background view",
  );
  expect(startEngineOwner).not.toHaveBeenCalled();
  expect(installBackground).not.toHaveBeenCalled();
  expect(addListener).not.toHaveBeenCalled();
  expect(body.textContent).toContain("cannot be opened in a tab");
});

const walletTab = {
  id: "moksha",
  url: "moz-extension://wallet/index.html#wallet",
  tab: { id: 4 },
  frameId: 0,
};

function firefoxRuntime() {
  const listeners: ((port: ExtensionPort) => void)[] = [];
  function connect(sender: ExtensionPort["sender"]) {
    const received: unknown[] = [];
    const ownerClosed: (() => void)[] = [];
    let open = listeners.length > 0;
    const ownerSide: ExtensionPort = {
      name: WALLET_UI_PORT,
      sender,
      postMessage: (message) => {
        if (open) received.push(structuredClone(message));
      },
      disconnect: () => {
        open = false;
      },
      onMessage: { addListener: () => {} },
      onDisconnect: { addListener: (listener) => ownerClosed.push(listener) },
    };
    if (open) for (const listener of listeners) listener(ownerSide);
    return {
      received,
      isOpen: () => open,
      close: () => {
        open = false;
        for (const listener of ownerClosed) listener();
      },
    };
  }
  return {
    runtime: {
      id: "moksha",
      getURL: (path: string) => `moz-extension://wallet/${path}`,
      onConnect: {
        addListener: (listener: (port: ExtensionPort) => void) =>
          listeners.push(listener),
      },
      onMessage: { addListener: vi.fn() },
    },
    connect,
  };
}

async function startingBackground() {
  role.current = "owner";
  const firefox = firefoxRuntime();
  vi.stubGlobal("browser", { runtime: firefox.runtime });
  installBackground.mockImplementationOnce(() =>
    firefox.runtime.onConnect.addListener((port) => {
      if (port.name !== WIDGET_PORT) return;
    }),
  );
  let finish!: (hosts: object) => void;
  let fail!: (error: Error) => void;
  startEngineOwner.mockReturnValueOnce(
    new Promise((resolve, reject) => {
      finish = resolve;
      fail = reject;
    }),
  );
  const store = {
    getState: () => ({ engine: { phase: "ready" } }),
    dispatch: vi.fn(),
    subscribe: vi.fn(() => () => {}),
  };
  const walletUi = createWalletUiHost({
    store,
    calls: {},
  });
  await import("./background");
  return {
    connect: firefox.connect,
    store,
    finish: () => finish({ widgets: {}, walletUi }),
    fail,
  };
}

it("serves a wallet tab that connects while the engine owner starts", async () => {
  const background = await startingBackground();
  const tab = background.connect(walletTab);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(tab.isOpen()).toBe(true);
  expect(tab.received).toEqual([]);

  background.finish();
  await vi.waitFor(() =>
    expect(tab.received).toEqual([
      {
        type: "state",
        slices: { engine: JSON.stringify({ phase: "ready" }) },
        ack: 0,
      },
    ]),
  );
});

it("closes a waiting wallet tab's port when the engine owner fails to start", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal("location", { reload: vi.fn() });
  const background = await startingBackground();
  const tab = background.connect(walletTab);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(tab.isOpen()).toBe(true);

  background.fail(new Error("Failed to fetch dynamically imported module"));
  await vi.waitFor(() => expect(tab.isOpen()).toBe(false));
  expect(tab.received).toEqual([]);
  await vi.waitFor(() => expect(showStartupFailure).toHaveBeenCalled());
});

it("serves no wallet tab that closed while the engine owner started", async () => {
  const background = await startingBackground();
  const tab = background.connect(walletTab);
  tab.close();
  background.finish();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(background.store.subscribe).not.toHaveBeenCalled();
});

it("closes a port from a page that is not the wallet at once", async () => {
  const background = await startingBackground();
  const tab = background.connect({
    ...walletTab,
    url: "moz-extension://wallet/widget.html",
  });
  expect(tab.isOpen()).toBe(false);
  background.finish();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(background.store.subscribe).not.toHaveBeenCalled();
});

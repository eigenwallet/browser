import {
  configureStore,
  createSlice,
  type Middleware,
  type UnknownAction,
} from "@reduxjs/toolkit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ExtensionPort } from "@/shared/lib/extensionApi";
import type { LogUpdate } from "@/engine-client/logStore";
import { installWalletUiHost } from "./walletUiHost";
import { connectWalletUi } from "@/extension/wallet-ui/walletUiClient";
import {
  WALLET_UI_LOCAL,
  WALLET_UI_PORT,
  walletUiStateReceived,
} from "@/protocol/walletUiProtocol";

const settings = createSlice({
  name: "settings",
  initialState: { node: "default", optional: "set" as string | undefined },
  reducers: {
    nodeChanged: (state, action: { payload: string }) => {
      state.node = action.payload;
    },
    optionalCleared: (state) => {
      state.optional = undefined;
    },
  },
});
const engine = createSlice({
  name: "engine",
  initialState: { swaps: 0 },
  reducers: { swapProgressed: (state) => void (state.swaps += 1) },
});

const walletTab = {
  id: "moksha",
  url: "moz-extension://wallet/index.html#wallet",
  tab: { id: 4 },
  frameId: 0,
};

function owner() {
  const store = configureStore({
    reducer: { settings: settings.reducer, engine: engine.reducer },
  });
  let onConnect!: (port: ExtensionPort) => void;
  const logListeners = new Set<(update: LogUpdate) => void>();
  const calls = {
    sendCommand: vi.fn(async (command: { cmd: string }) => {
      if (command.cmd === "fail") throw new Error("engine refused");
    }),
    getSeedPhrase: vi.fn(async (_fingerprint: string) => "twelve words"),
  };
  vi.stubGlobal("browser", {
    runtime: {
      id: "moksha",
      getURL: (path: string) => `moz-extension://wallet/${path}`,
      onConnect: {
        addListener: (listener: typeof onConnect) => {
          onConnect = listener;
        },
      },
    },
  });
  const host = installWalletUiHost({
    store,
    calls,
    observeLogs: (listener) => {
      logListeners.add(listener);
      listener({ retained: ["old line"] });
      return () => logListeners.delete(listener);
    },
  });

  function connect(sender: ExtensionPort["sender"] = walletTab) {
    const toTab = new Set<(message: unknown) => void>();
    const toOwner = new Set<(message: unknown) => void>();
    const tabClosed = new Set<() => void>();
    const ownerClosed = new Set<() => void>();
    let open = true;
    const close = (listeners: Set<() => void>) => {
      if (!open) return;
      open = false;
      for (const listener of listeners) listener();
    };
    const deliver = (
      listeners: Set<(message: unknown) => void>,
      message: unknown,
    ) => {
      if (!open) return;
      const copy = structuredClone(message);
      queueMicrotask(() => {
        if (open) for (const listener of listeners) listener(copy);
      });
    };
    const ownerSide: ExtensionPort = {
      name: WALLET_UI_PORT,
      sender,
      postMessage: (message) => deliver(toTab, message),
      disconnect: () => close(tabClosed),
      onMessage: { addListener: (fn) => toOwner.add(fn as never) },
      onDisconnect: { addListener: (fn) => ownerClosed.add(fn) },
    };
    const tabSide = {
      name: WALLET_UI_PORT,
      postMessage: (message: unknown) => deliver(toOwner, message),
      disconnect: () => close(ownerClosed),
      onMessage: { addListener: (fn: never) => toTab.add(fn) },
      onDisconnect: { addListener: (fn: () => void) => tabClosed.add(fn) },
    };
    onConnect(ownerSide);
    return {
      tabSide,
      ownerSide,
      received: toTab,
      isOpen: () => open,
      stopOwner: () => close(tabClosed),
    };
  }

  return { store, calls, connect, logListeners, host };
}

function tab(connection: ReturnType<ReturnType<typeof owner>["connect"]>) {
  let forward: ((action: UnknownAction) => void) | null = null;
  const store = configureStore({
    reducer: (
      state: { settings: unknown; engine: unknown } | undefined,
      action: UnknownAction,
    ) => {
      const next = {
        settings: settings.reducer(state?.settings as never, action),
        engine: engine.reducer(state?.engine as never, action),
      };
      if (!walletUiStateReceived.match(action)) return next;
      return { ...next, ...action.payload };
    },
    middleware: (defaults) =>
      defaults().concat(((_api) => (next) => (action) => {
        const meta = (action as { meta?: Record<string, unknown> }).meta;
        if (meta?.[WALLET_UI_LOCAL] !== true) forward!(action as UnknownAction);
        return next(action);
      }) as Middleware),
  });
  const reload = vi.fn();
  const local: UnknownAction[] = [];
  const client = connectWalletUi({
    runtime: { connect: () => connection.tabSide as never },
    dispatch: (action) => {
      local.push(action);
      store.dispatch(action);
    },
    reload,
    startupFailure: async () => null,
  });
  forward = client.forward;
  return { store, client, local, reload };
}

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (frame: () => void) =>
    setTimeout(frame, 0),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps running and shows current state to a wallet tab reopened later", async () => {
  const background = owner();
  const first = tab(background.connect());
  await vi.waitFor(() =>
    expect(first.store.getState().settings).toEqual({
      node: "default",
      optional: "set",
    }),
  );

  first.store.dispatch(settings.actions.nodeChanged("https://node.test"));
  expect(first.store.getState().settings).toMatchObject({
    node: "https://node.test",
  });
  await vi.waitFor(() =>
    expect(background.store.getState().settings.node).toBe("https://node.test"),
  );

  first.client.observeLogs(() => {});
  await vi.waitFor(() => expect(background.logListeners.size).toBe(1));
  const closed = background.connect();
  closed.tabSide.disconnect();
  background.store.dispatch(engine.actions.swapProgressed());
  background.store.dispatch(settings.actions.optionalCleared());

  const reopened = tab(background.connect());
  await vi.waitFor(() =>
    expect(reopened.store.getState()).toEqual({
      settings: { node: "https://node.test" },
      engine: { swaps: 1 },
    }),
  );
  expect("optional" in (reopened.store.getState().settings as object)).toBe(
    false,
  );
});

it("does not let an older owner report overwrite the tab's newer input", async () => {
  const background = owner();
  const connection = background.connect();
  const ui = tab(connection);
  await vi.waitFor(() =>
    expect(ui.store.getState().engine).toEqual({ swaps: 0 }),
  );
  ui.store.dispatch(settings.actions.nodeChanged("a"));
  ui.store.dispatch(settings.actions.nodeChanged("ab"));
  background.store.dispatch(engine.actions.swapProgressed());
  expect(ui.store.getState().settings).toMatchObject({ node: "ab" });
  await vi.waitFor(() =>
    expect(ui.store.getState().engine).toEqual({ swaps: 1 }),
  );
  expect(ui.store.getState().settings).toMatchObject({ node: "ab" });
  expect(background.store.getState().settings.node).toBe("ab");
});

it("runs engine calls in the background page and returns their errors", async () => {
  const background = owner();
  const ui = tab(background.connect());
  await expect(ui.client.call("getSeedPhrase", ["wallet-a"])).resolves.toBe(
    "twelve words",
  );
  expect(background.calls.getSeedPhrase).toHaveBeenCalledWith("wallet-a");
  await expect(
    ui.client.call("sendCommand", [{ cmd: "fail" }]),
  ).rejects.toThrow("engine refused");
  await expect(ui.client.call("toString", [])).rejects.toThrow(
    "no wallet call toString",
  );
  await expect(ui.client.call("constructor", [])).rejects.toThrow(
    "no wallet call",
  );
  const updates: unknown[] = [];
  ui.client.observeLogs((update) => updates.push(update));
  await vi.waitFor(() => expect(updates).toEqual([{ retained: ["old line"] }]));
});

it.each([
  [
    "a website's content script",
    { id: "moksha", url: "https://site.test/", tab: { id: 2 }, frameId: 0 },
  ],
  ["a framed wallet page", { ...walletTab, frameId: 3 }],
  ["another extension", { ...walletTab, id: "other" }],
  [
    "an extension page that is not the wallet",
    { ...walletTab, url: "moz-extension://wallet/other.html" },
  ],
])("refuses privileged state and calls to %s", async (_name, sender) => {
  const background = owner();
  const connection = background.connect(sender);
  const messages: unknown[] = [];
  connection.received.add((message) => messages.push(message));
  connection.tabSide.postMessage({
    type: "call",
    id: 1,
    name: "getSeedPhrase",
    args: ["wallet-a"],
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(connection.isOpen()).toBe(false);
  expect(messages).toEqual([]);
  expect(background.calls.getSeedPhrase).not.toHaveBeenCalled();
});

it("sends a tab the next state only after the tab answers the last", async () => {
  const background = owner();
  const connection = background.connect();
  const messages: { type: string; slices?: Record<string, string> }[] = [];
  connection.received.add((message) => messages.push(message as never));
  await vi.waitFor(() => expect(messages).toHaveLength(1));

  for (let i = 0; i < 3; i++) {
    background.store.dispatch(engine.actions.swapProgressed());
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  connection.tabSide.postMessage({
    type: "call",
    id: 1,
    name: "getSeedPhrase",
    args: ["wallet-a"],
  });
  await vi.waitFor(() => expect(messages).toHaveLength(2));
  expect(messages[1]).toEqual({ type: "result", id: 1, value: "twelve words" });

  connection.tabSide.postMessage({ type: "state-received" });
  await vi.waitFor(() => expect(messages).toHaveLength(3));
  expect(messages[2].slices).toEqual({ engine: JSON.stringify({ swaps: 3 }) });
});

it("reports a lost background page instead of showing stale state", async () => {
  const background = owner();
  const connection = background.connect();
  const ui = tab(connection);
  await vi.waitFor(() =>
    expect(ui.store.getState().engine).toEqual({ swaps: 0 }),
  );
  const pending = ui.client.call("getSeedPhrase", ["wallet-a"]);
  connection.stopOwner();
  await expect(pending).rejects.toThrow("background page stopped");
  expect(ui.client.connectionLost()).toBe(true);
  expect(ui.local).toContainEqual(
    expect.objectContaining({
      type: "engine/engineDeathReceived",
      meta: { [WALLET_UI_LOCAL]: true },
    }),
  );
  expect(() => ui.client.forward({ type: "late" })).toThrow(
    "background page stopped",
  );
});

it("reloads every wallet tab when the background page restarts on purpose", async () => {
  const background = owner();
  const firstConnection = background.connect();
  const secondConnection = background.connect();
  const first = tab(firstConnection);
  const second = tab(secondConnection);
  await vi.waitFor(() =>
    expect(second.store.getState().engine).toEqual({ swaps: 0 }),
  );
  const pending = second.client.call("getSeedPhrase", ["wallet-a"]);
  background.host.announceRestart();
  await new Promise((resolve) => setTimeout(resolve, 0));
  firstConnection.stopOwner();
  secondConnection.stopOwner();
  for (const ui of [first, second]) {
    expect(ui.reload).toHaveBeenCalledOnce();
    expect(
      ui.local.some(
        (action) => action.type === "engine/engineDeathReceived",
      ),
    ).toBe(false);
  }
  expect(background.calls.getSeedPhrase).toHaveBeenCalledTimes(1);
  void pending;
});

it("announces a restart to every live tab even when one tab's port is already dead", async () => {
  const background = owner();
  const deadConnection = background.connect();
  const liveConnection = background.connect();
  tab(deadConnection);
  const live = tab(liveConnection);
  await vi.waitFor(() =>
    expect(live.store.getState().engine).toEqual({ swaps: 0 }),
  );
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  deadConnection.ownerSide.postMessage = () => {
    throw new Error("Attempt to postMessage on disconnected port");
  };
  expect(() => background.host.announceRestart()).not.toThrow();
  expect(logged).toHaveBeenCalledOnce();
  expect(() => background.host.announceRestart()).not.toThrow();
  expect(logged).toHaveBeenCalledOnce();
  await new Promise((resolve) => setTimeout(resolve, 0));
  liveConnection.stopOwner();
  expect(live.reload).toHaveBeenCalledOnce();
  logged.mockRestore();
});

it("shows why the background page failed to start instead of a bare lost connection", async () => {
  vi.useFakeTimers();
  try {
    const runtime = {
      connect: () => {
        const closed = new Set<() => void>();
        setTimeout(() => {
          for (const listener of closed) listener();
        }, 0);
        return {
          name: WALLET_UI_PORT,
          postMessage: vi.fn(),
          disconnect: vi.fn(),
          onMessage: { addListener: vi.fn() },
          onDisconnect: { addListener: (fn: () => void) => closed.add(fn) },
        } as unknown as ExtensionPort;
      },
    };
    const dispatched: UnknownAction[] = [];
    const client = connectWalletUi({
      runtime,
      dispatch: (action) => dispatched.push(action),
      reload: vi.fn(),
      startupFailure: async () => "Failed to fetch dynamically imported module",
    });
    const pending = client.call("getSeedPhrase", ["wallet-a"]);
    const rejected = expect(pending).rejects.toThrow("failed to start");
    await vi.advanceTimersByTimeAsync(16_000);
    await rejected;
    expect(client.connectionLost()).toBe(true);
    expect(dispatched).toContainEqual(
      expect.objectContaining({
        type: "engine/engineDeathReceived",
        payload: {
          reason:
            "The wallet engine failed to start: Failed to fetch dynamically imported module",
        },
      }),
    );
  } finally {
    vi.useRealTimers();
  }
});

it("reports a refused log subscription and a lost background page to the log pane", async () => {
  const background = owner();
  const connection = background.connect();
  const ui = tab(connection);
  await vi.waitFor(() =>
    expect(ui.store.getState().engine).toEqual({ swaps: 0 }),
  );
  const postMessage = connection.tabSide.postMessage;
  connection.tabSide.postMessage = () => {
    throw new Error("Attempt to postMessage on disconnected port");
  };
  const refused: unknown[] = [];
  const stopRefused = ui.client.observeLogs((update) => refused.push(update));
  expect(refused).toEqual([
    { failure: "Attempt to postMessage on disconnected port" },
  ]);
  expect(() => stopRefused()).not.toThrow();
  expect(background.logListeners.size).toBe(0);

  connection.tabSide.postMessage = postMessage;
  connection.stopOwner();
  const updates: unknown[] = [];
  let stop!: () => void;
  expect(() => {
    stop = ui.client.observeLogs((update) => updates.push(update));
  }).not.toThrow();
  expect(updates).toEqual([
    {
      failure:
        "The extension's background page stopped. Reload this tab to reconnect.",
    },
  ]);
  expect(() => stop()).not.toThrow();
  await expect(ui.client.call("getSeedPhrase", ["wallet-a"])).rejects.toThrow(
    "background page stopped",
  );
});

import {
  configureStore,
  createSlice,
  type Middleware,
  type UnknownAction,
} from "@reduxjs/toolkit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionPort } from "@/shared/lib/extensionApi";
import { createWalletUiHost, installWalletUiPort } from "./walletUiHost";
import { WALLET_UI_PORT } from "@/extension/platform/walletTab";
import { connectWalletUi } from "@/extension/wallet-ui/walletUiClient";
import {
  WALLET_UI_LOCAL,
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
  const calls = {
    closeWebsiteStart: vi.fn(async (_id: string) => {}),
    sendCommand: vi.fn(async (command: { cmd: string }) => {
      if (command.cmd === "fail") throw new Error("engine refused");
    }),
    exportWalletBackup: vi.fn<() => Promise<unknown>>(),
    restoreWalletBackup: vi.fn(async (_id: string, _file: File) => {}),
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
  const host = createWalletUiHost({
    store,
    calls,
  });
  installWalletUiPort(Promise.resolve({ walletUi: host }));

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
      const copy =
        import.meta.env.VITE_EXTENSION_BROWSER === "chrome"
          ? JSON.parse(JSON.stringify(message))
          : structuredClone(message);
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

  return { store, calls, connect, host };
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
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  vi.stubGlobal("requestAnimationFrame", (frame: () => void) =>
    setTimeout(frame, 0),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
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
    expect(ui.local).toContainEqual(
      expect.objectContaining({ type: walletUiStateReceived.type }),
    ),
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
});

it("drops a late backup when a replacement tab reuses the call ID", async () => {
  const background = owner();
  const first = background.connect();
  const post = vi.spyOn(first.ownerSide, "postMessage");
  const finish: ((archive: unknown) => void)[] = [];
  background.calls.exportWalletBackup.mockImplementation(
    () => new Promise((resolve) => finish.push(resolve)),
  );
  const request = {
    type: "call",
    id: 1,
    name: "exportWalletBackup",
    args: ["testnet", "wallet"],
  };
  first.tabSide.postMessage(request);
  await vi.waitFor(() => expect(finish).toHaveLength(1));
  first.tabSide.disconnect();
  post.mockClear();

  const next = background.connect();
  const reply = vi.spyOn(next.ownerSide, "postMessage");
  next.tabSide.postMessage(request);
  await vi.waitFor(() => expect(finish).toHaveLength(2));
  reply.mockClear();
  finish[0]([1]);
  finish[1]([2]);
  await vi.waitFor(() => expect(reply).toHaveBeenCalledOnce());
  expect(reply).toHaveBeenCalledWith({ type: "result", id: 1, value: [2] });
  expect(post).not.toHaveBeenCalled();
});

describe("backup files on Chrome's JSON port", () => {
  const bytes = new Uint8Array([80, 75, 0, 255]);
  const backup = () =>
    new File([bytes], "backup.zip", { type: "application/zip" });
  let live: Set<string>;

  beforeEach(() => {
    vi.stubEnv("VITE_EXTENSION_BROWSER", "chrome");
    live = new Set();
    const { createObjectURL, revokeObjectURL } = URL;
    vi.spyOn(URL, "createObjectURL").mockImplementation((file) => {
      const url = createObjectURL.call(URL, file);
      live.add(url);
      return url;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
      live.delete(url);
      revokeObjectURL.call(URL, url);
    });
  });

  it("exports the file and drops its URL once the tab has it", async () => {
    const background = owner();
    const ui = tab(background.connect());
    background.calls.exportWalletBackup.mockResolvedValue(backup());
    const file = (await ui.client.call("exportWalletBackup", [])) as File;
    expect(file.name).toBe("backup.zip");
    expect(file.type).toBe("application/zip");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
    expect(URL.createObjectURL).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(live.size).toBe(0));
  });

  it("drops an exported file that the closed tab never read", async () => {
    const background = owner();
    const connection = background.connect();
    background.calls.exportWalletBackup.mockResolvedValue(backup());
    const request = { type: "call", id: 1, name: "exportWalletBackup", args: [] };
    connection.tabSide.postMessage(request);
    await vi.waitFor(() => expect(live.size).toBe(1));
    connection.tabSide.disconnect();
    expect(live.size).toBe(0);
  });

  it("makes no URL for a tab that closed before the export finished", async () => {
    const background = owner();
    const connection = background.connect();
    let finish!: (file: File) => void;
    background.calls.exportWalletBackup.mockReturnValue(
      new Promise((resolve) => (finish = resolve)),
    );
    const request = { type: "call", id: 1, name: "exportWalletBackup", args: [] };
    connection.tabSide.postMessage(request);
    await vi.waitFor(() =>
      expect(background.calls.exportWalletBackup).toHaveBeenCalled(),
    );
    connection.tabSide.disconnect();
    finish(backup());
    await new Promise((resolve) => setTimeout(resolve));
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("drops an exported file whose URL the port refused", async () => {
    const background = owner();
    const connection = background.connect();
    const ui = tab(connection);
    await vi.waitFor(() => expect(ui.local).not.toHaveLength(0));
    background.calls.exportWalletBackup.mockResolvedValue(backup());
    vi.spyOn(connection.ownerSide, "postMessage").mockImplementationOnce(() => {
      throw new Error("refused");
    });
    await expect(ui.client.call("exportWalletBackup", [])).rejects.toThrow(
      "refused",
    );
    expect(URL.createObjectURL).toHaveBeenCalledOnce();
    expect(live.size).toBe(0);
  });

  it.each(["accepted", "refused"])(
    "restores the file and drops its URL when the engine %s it",
    async (outcome) => {
      const background = owner();
      const ui = tab(background.connect());
      let received: Uint8Array | null = null;
      background.calls.restoreWalletBackup.mockImplementation(
        async (_id, file) => {
          received = new Uint8Array(await file.arrayBuffer());
          if (outcome === "refused") throw new Error("engine refused");
        },
      );
      const restore = ui.client.call("restoreWalletBackup", ["id", backup()]);
      if (outcome === "refused")
        await expect(restore).rejects.toThrow("engine refused");
      else await restore;
      expect(received).toEqual(bytes);
      expect(URL.createObjectURL).toHaveBeenCalledOnce();
      expect(live.size).toBe(0);
    },
  );
});

it("routes a delayed reply after another call throws synchronously", async () => {
  const background = owner();
  const ui = tab(background.connect());
  let finish!: () => void;
  background.calls.sendCommand
    .mockImplementationOnce(() => new Promise<void>((resolve) => {
      finish = resolve;
    }))
    .mockImplementationOnce(() => {
      throw new Error("queue full");
    });

  const restore = ui.client.call("sendCommand", [{ cmd: "resolve_setup" }]);
  await expect(
    ui.client.call("sendCommand", [{ cmd: "sync_wallet" }]),
  ).rejects.toThrow("queue full");
  finish();
  await expect(restore).resolves.toBeUndefined();
  expect(background.calls.sendCommand).toHaveBeenCalledTimes(2);
  expect(ui.client.connectionLost()).toBe(false);
});

it("rejects only the call whose result the browser refused", async () => {
  const background = owner();
  const connection = background.connect();
  const ui = tab(connection);
  await vi.waitFor(() => expect(ui.local).not.toHaveLength(0));
  vi.spyOn(connection.ownerSide, "postMessage").mockImplementationOnce(() => {
    throw new Error("Message exceeded maximum allowed size of 64MiB.");
  });

  await expect(ui.client.call("getSeedPhrase", ["wallet-a"])).rejects.toThrow(
    "Message exceeded maximum allowed size",
  );
  expect(background.calls.getSeedPhrase).toHaveBeenCalledOnce();
  expect(ui.client.connectionLost()).toBe(false);
  await expect(
    ui.client.call("sendCommand", [{ cmd: "ok" }]),
  ).resolves.toBeUndefined();
});

it("disconnects when the tab cannot receive even the error", async () => {
  const background = owner();
  const connection = background.connect();
  const ui = tab(connection);
  await vi.waitFor(() => expect(ui.local).not.toHaveLength(0));
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const post = vi
      .spyOn(connection.ownerSide, "postMessage")
      .mockImplementation(() => {
        throw new Error("Port closed");
      });
    await expect(ui.client.call("getSeedPhrase", ["wallet-a"])).rejects.toThrow(
      "lost its connection",
    );
    expect(post).toHaveBeenCalledTimes(2);
    expect(background.calls.getSeedPhrase).toHaveBeenCalledOnce();
    expect(ui.client.connectionLost()).toBe(true);
  } finally {
    logged.mockRestore();
  }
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
    expect(ui.local).toContainEqual(
      expect.objectContaining({ type: walletUiStateReceived.type }),
    ),
  );
  const other = tab(background.connect());
  const pending = ui.client.call("getSeedPhrase", ["wallet-a"]);
  connection.stopOwner();
  await expect(pending).rejects.toThrow("lost its connection");
  expect(ui.client.connectionLost()).toBe(true);
  expect(ui.local).toContainEqual(
    expect.objectContaining({
      type: "engine/engineDeathReceived",
      payload: expect.objectContaining({ connectionLost: true }),
      meta: { [WALLET_UI_LOCAL]: true },
    }),
  );
  await other.client.call("sendCommand", [{ cmd: "sync_wallet" }]);
  expect(other.client.connectionLost()).toBe(false);
  expect(background.calls.sendCommand).toHaveBeenCalledWith({ cmd: "sync_wallet" });
  expect(() => ui.client.forward({ type: "late" })).toThrow(
    "lost its connection",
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
      ui.local.some((action) => action.type === "engine/engineDeathReceived"),
    ).toBe(false);
  }
  expect(background.calls.getSeedPhrase).toHaveBeenCalledTimes(1);
  void pending;
});

it.each(["stopTakingChanges", "announceRestart"] as const)(
  "does not apply actions arriving after %s",
  async (stop) => {
    const background = owner();
    const connection = background.connect();
    const ui = tab(connection);
    ui.client.forward(settings.actions.nodeChanged("https://first.test"));
    await vi.waitFor(() =>
      expect(background.store.getState().settings.node).toBe("https://first.test"),
    );
    ui.client.forward(settings.actions.nodeChanged("https://late.test"));
    background.host[stop]();
    await Promise.resolve();
    expect(background.store.getState().settings.node).toBe("https://first.test");
    connection.stopOwner();
  },
);

it("keeps a late tab's queued work for the new owner", async () => {
  vi.useFakeTimers();
  try {
    const old = owner();
    const next = owner();
    const connect = vi
      .fn(() => next.connect().tabSide as never)
      .mockImplementationOnce(() => old.connect().tabSide as never);
    const reload = vi.fn();
    const client = connectWalletUi({
      runtime: { connect },
      dispatch: vi.fn(),
      reload,
      startupFailure: async () => null,
    });
    old.host.announceRestart();
    client.forward(settings.actions.nodeChanged("https://new.test"));
    const call = client.call("sendCommand", [{ cmd: "test" }]);
    await vi.runAllTimersAsync();

    expect(old.store.getState().settings.node).toBe("default");
    expect(old.calls.sendCommand).not.toHaveBeenCalled();
    expect(next.store.getState().settings.node).toBe("https://new.test");
    expect(next.calls.sendCommand).toHaveBeenCalledOnce();
    await expect(call).resolves.toBeUndefined();
    expect(connect).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();
    expect(client.connectionLost()).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("reloads once when a restart notice arrives but the port stays open", async () => {
  vi.useFakeTimers();
  try {
    const background = owner();
    const connection = background.connect();
    const ui = tab(connection);
    await vi.advanceTimersByTimeAsync(0);
    background.host.announceRestart();
    background.host.announceRestart();
    await vi.runAllTimersAsync();
    expect(ui.reload).toHaveBeenCalledOnce();

    connection.stopOwner();
    expect(ui.reload).toHaveBeenCalledOnce();
    expect(ui.client.connectionLost()).toBe(false);
  } finally {
    vi.useRealTimers();
  }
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

it("shows why the background page failed to start, and reloads once it restarted", async () => {
  vi.useFakeTimers();
  try {
    let back = false;
    const runtime = {
      connect: () => {
        const closed = new Set<() => void>();
        let receive: (message: unknown) => void = () => {};
        setTimeout(() => {
          if (back) receive({ type: "state", ack: 0, slices: {} });
          else for (const listener of closed) listener();
        }, 0);
        return {
          name: WALLET_UI_PORT,
          postMessage: vi.fn(),
          disconnect: vi.fn(),
          onMessage: { addListener: (fn: typeof receive) => (receive = fn) },
          onDisconnect: { addListener: (fn: () => void) => closed.add(fn) },
        } as unknown as ExtensionPort;
      },
    };
    const dispatched: UnknownAction[] = [];
    const reload = vi.fn();
    const client = connectWalletUi({
      runtime,
      dispatch: (action) => dispatched.push(action),
      reload,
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

    await vi.advanceTimersByTimeAsync(10_000);
    expect(reload).not.toHaveBeenCalled();
    back = true;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reload).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  ["before", 0],
  ["after", 1],
] as const)("loses the port %s the owner receives Cancel", async (_, count) => {
  const background = owner();
  const connection = background.connect();
  const ui = tab(connection);
  await vi.waitFor(() =>
    expect(ui.local.some(walletUiStateReceived.match)).toBe(true),
  );

  const pending = ui.client.call("closeWebsiteStart", ["held"]);
  if (count === 1) await Promise.resolve();
  connection.stopOwner();
  await expect(pending).rejects.toThrow("lost its connection");
  expect(ui.client.connectionLost()).toBe(true);
  expect(ui.reload).not.toHaveBeenCalled();

  const reopened = tab(background.connect());
  await vi.waitFor(() =>
    expect(reopened.local.some(walletUiStateReceived.match)).toBe(true),
  );
  expect(background.calls.closeWebsiteStart).toHaveBeenCalledTimes(count);
});

it("fails engine calls explicitly after the background page stops", async () => {
  const background = owner();
  const connection = background.connect();
  const ui = tab(connection);
  await vi.waitFor(() =>
    expect(ui.local).toContainEqual(
      expect.objectContaining({ type: walletUiStateReceived.type }),
    ),
  );
  connection.stopOwner();
  await expect(ui.client.call("getSeedPhrase", ["wallet-a"])).rejects.toThrow(
    "lost its connection",
  );
});

it("retires a silent port without sending queued work to a late owner", async () => {
  vi.useFakeTimers();
  try {
    const background = owner();
    const connection = background.connect();
    const publish = vi.fn();
    connection.ownerSide.postMessage = publish;
    const ui = tab(connection);
    ui.client.forward(settings.actions.nodeChanged("unsent"));
    const pending = ui.client.call("sendCommand", [{ cmd: "sync_wallet" }]);
    const rejected = expect(pending).rejects.toThrow("initial state");
    await vi.advanceTimersByTimeAsync(14_999);
    expect(ui.client.connectionLost()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(connection.isOpen()).toBe(false);
    expect(ui.client.connectionLost()).toBe(true);
    await rejected;
    for (const receive of connection.received) receive(publish.mock.calls[0][0]);
    expect(ui.local).toHaveLength(1);
    expect(ui.local[0]).toMatchObject({
      type: "engine/engineDeathReceived",
      payload: { connectionLost: true },
    });
    expect(background.calls.sendCommand).not.toHaveBeenCalled();
    expect(background.store.getState().settings.node).toBe("default");
  } finally {
    vi.useRealTimers();
  }
});

it("accepts a slow first state and cancels the startup deadline", async () => {
  vi.useFakeTimers();
  try {
    const background = owner();
    const connection = background.connect();
    const publish = connection.ownerSide.postMessage;
    connection.ownerSide.postMessage = (state) =>
      setTimeout(() => publish(state), 14_999);
    const ui = tab(connection);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ui.store.getState().settings.node).toBe("default");
    expect(connection.isOpen()).toBe(true);
    expect(ui.client.connectionLost()).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("does not wait forever for the first state that acknowledges queued actions", async () => {
  vi.useFakeTimers();
  try {
    const background = owner();
    const connection = background.connect();
    const publish = connection.ownerSide.postMessage;
    connection.ownerSide.postMessage = vi.fn().mockImplementationOnce(publish);
    const ui = tab(connection);
    ui.client.forward(settings.actions.nodeChanged("sent"));
    await vi.advanceTimersByTimeAsync(16_000);
    expect(background.store.getState().settings.node).toBe("sent");
    expect(ui.client.connectionLost()).toBe(true);
    expect(connection.isOpen()).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("cancels a pending connection retry at the original deadline", async () => {
  vi.useFakeTimers();
  try {
    const background = owner();
    const connection = background.connect();
    connection.ownerSide.postMessage = vi.fn();
    const connect = vi.fn(() => connection.tabSide as never);
    const dispatch = vi.fn();
    const client = connectWalletUi({
      runtime: { connect },
      dispatch,
      reload: vi.fn(),
      startupFailure: async () => {
        throw new Error("status unavailable");
      },
    });
    await vi.advanceTimersByTimeAsync(14_999);
    connection.stopOwner();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(connect).toHaveBeenCalledOnce();
    expect(client.connectionLost()).toBe(true);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: {
          reason: expect.stringContaining("status unavailable"),
          connectionLost: true,
        },
      }),
    );
  } finally {
    vi.useRealTimers();
  }
});

it("rejects only the unsendable startup call and keeps receiving state", async () => {
  const background = owner();
  const ui = tab(background.connect());
  const first = ui.client.call("sendCommand", [{ cmd: "first" }]);
  const bad = ui.client.call("sendCommand", [{ fn: () => {} }]);
  const last = ui.client.call("sendCommand", [{ cmd: "last" }]);
  await expect(bad).rejects.toThrow("could not send its call");
  await Promise.all([first, last]);
  expect(background.calls.sendCommand.mock.calls).toEqual([
    [{ cmd: "first" }],
    [{ cmd: "last" }],
  ]);
  background.store.dispatch(engine.actions.swapProgressed());
  await vi.waitFor(() => expect(ui.store.getState().engine.swaps).toBe(1));
});

it("stops before dependent calls if an optimistic startup action fails", async () => {
  const background = owner();
  const connection = background.connect();
  const ui = tab(connection);
  vi.spyOn(connection.tabSide, "postMessage").mockImplementationOnce(() => {
    throw new Error("message too large");
  });
  ui.store.dispatch(settings.actions.nodeChanged("new"));
  expect(ui.store.getState().settings.node).toBe("new");
  await expect(ui.client.call("sendCommand", [{ cmd: "later" }])).rejects.toThrow(
    "could not send its action",
  );
  expect(connection.isOpen()).toBe(false);
  expect(ui.client.connectionLost()).toBe(true);
  expect(background.store.getState().settings.node).toBe("default");
  expect(background.calls.sendCommand).not.toHaveBeenCalled();
});

it("does not consume a sequence number for a refused live action", async () => {
  const background = owner();
  const ui = tab(background.connect());
  await vi.waitFor(() => expect(ui.local).toHaveLength(1));
  expect(() =>
    ui.store.dispatch({ ...settings.actions.nodeChanged("bad"), fn: () => {} }),
  ).toThrow("could not send its action");
  expect(ui.store.getState().settings.node).toBe("default");
  ui.store.dispatch(settings.actions.nodeChanged("new"));
  await vi.waitFor(() =>
    expect(background.store.getState().settings.node).toBe("new"),
  );
});

it.each(["frame", "timeout", "disconnect"])(
  "clears pending state callbacks after %s",
  async (winner) => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("requestAnimationFrame", (frame: () => void) =>
        setTimeout(frame, winner === "frame" ? 16 : 2000),
      );
      const connection = owner().connect();
      const post = vi.spyOn(connection.tabSide, "postMessage");
      tab(connection);
      await vi.advanceTimersByTimeAsync(1);
      expect(vi.getTimerCount()).toBe(2);
      if (winner === "disconnect") {
        connection.stopOwner();
        expect(post).not.toHaveBeenCalled();
      } else {
        await vi.advanceTimersByTimeAsync(winner === "frame" ? 15 : 999);
        expect(post).toHaveBeenCalledTimes(1);
        expect(post).toHaveBeenCalledWith({ type: "state-received" });
      }
      expect(vi.getTimerCount()).toBe(winner === "disconnect" ? 1 : 0);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("retires the tab if it cannot acknowledge a state", async () => {
  const background = owner();
  const connection = background.connect();
  connection.tabSide.postMessage = () => {
    throw new Error("port closed");
  };
  const ui = tab(connection);
  await vi.waitFor(() => expect(ui.client.connectionLost()).toBe(true));
  expect(connection.isOpen()).toBe(false);
});

it("reports an unsendable first state without flushing commands or dropping a peer", async () => {
  const background = owner();
  const peer = tab(background.connect());
  const connection = background.connect();
  const post = vi.spyOn(connection.ownerSide, "postMessage").mockImplementationOnce(() => {
    throw new Error("state too large");
  });
  const ui = tab(connection);
  await expect(ui.client.call("sendCommand", [{ cmd: "later" }])).rejects.toThrow(
    "could not send its state",
  );
  expect(post).toHaveBeenCalledTimes(2);
  expect(post).toHaveBeenLastCalledWith({ type: "state-unavailable" });
  expect(connection.isOpen()).toBe(false);
  expect(background.calls.sendCommand).not.toHaveBeenCalled();
  background.store.dispatch(engine.actions.swapProgressed());
  await vi.waitFor(() => expect(peer.store.getState().engine.swaps).toBe(1));
  expect(peer.client.connectionLost()).toBe(false);
});

it("detaches even if the UI never reads the state encoding failure", async () => {
  const background = owner();
  const connection = background.connect();
  const post = vi.spyOn(connection.ownerSide, "postMessage");
  const state = background.store.getState();
  const engine = {
    ...state.engine,
    toJSON() {
      throw new Error("private detail");
    },
  };
  vi.spyOn(background.store, "getState").mockReturnValueOnce({ ...state, engine });
  await vi.waitFor(() =>
    expect(post).toHaveBeenCalledWith({ type: "state-unavailable" }),
  );
  background.host.announceRestart();
  expect(post).toHaveBeenCalledOnce();
  connection.tabSide.disconnect();
});

it("disconnects a running UI if a later state cannot be sent", async () => {
  const background = owner();
  const connection = background.connect();
  const ui = tab(connection);
  await vi.waitFor(() => expect(ui.local).toHaveLength(1));
  vi.spyOn(connection.ownerSide, "postMessage").mockImplementationOnce(() => {
    throw new Error("state too large");
  });
  background.store.dispatch(engine.actions.swapProgressed());
  await vi.waitFor(() => expect(ui.client.connectionLost()).toBe(true));
  expect(connection.isOpen()).toBe(false);
});

it("retries a lost startup port if even the failure notice cannot be sent", async () => {
  const background = owner();
  const first = background.connect();
  const post = vi.spyOn(first.ownerSide, "postMessage").mockImplementation(() => {
    throw new Error("disconnected");
  });
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const replies = vi.fn();
    const connect = vi.fn(() => {
      const replacement = background.connect();
      replacement.ownerSide.onMessage.addListener(replies);
      return replacement.tabSide as never;
    });
    connect.mockReturnValueOnce(first.tabSide as never);
    const client = connectWalletUi({
      runtime: { connect },
      dispatch: vi.fn(),
      reload: vi.fn(),
      startupFailure: async () => null,
    });
    await client.call("sendCommand", [{ cmd: "once" }]);
    await vi.waitFor(() =>
      expect(replies).toHaveBeenCalledWith({ type: "state-received" }),
    );
    expect(post).toHaveBeenCalledTimes(2);
    expect(first.isOpen()).toBe(false);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(background.calls.sendCommand).toHaveBeenCalledOnce();
  } finally {
    logged.mockRestore();
  }
});

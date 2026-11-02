import { afterEach, expect, it, vi } from "vitest";
import { createExtensionEngineHost } from "./extensionEngineHost";
import { extensionSnapshot, PRIVATE_ENGINE_ERROR } from "./extensionProtocol";
import { extensionCaptchas } from "./connectedCaptcha";
import { websiteControlSnapshot } from "./websiteControl";
import { websiteStartSnapshot } from "./websiteStart";
import type { ExtensionMessage, ExtensionPort } from "./extensionApi";
import browserTakerReducer, {
  type BrowserTakerState,
} from "./browserTakerSlice";
import browserSwapsReducer from "./browserSwapsSlice";
import { subscribeWebsiteRequests } from "./extensionActivity";

function fixture() {
  let nextPort: ExtensionPort;
  const subscribers = new Set<() => void>();
  const state = {
    browserTaker: browserTakerReducer(undefined, { type: "init" }),
    browserSwaps: browserSwapsReducer(undefined, { type: "init" }),
    rpc: { state: { approvalRequests: {} } },
  };
  const worker = new EventTarget();
  const execute = vi.fn(async () => undefined);
  const reportFailure = vi.fn();
  const focus = vi.fn(async () => ({ ok: true }));
  const swapAddresses = vi.fn(() => ({
    monero_receive_address: "extension-monero",
    bitcoin_refund_address: undefined as string | undefined,
  }));
  const onMessage = { addListener: vi.fn() };
  const connect = vi.fn(
    (_tabId: number, _options: { name: string; frameId: number }) => nextPort,
  );
  vi.stubGlobal("browser", {
    tabs: { connect },
    runtime: {
      id: "moksha",
      getURL: (path: string) => `moz-extension://wallet/${path}`,
      onMessage,
    },
  });
  const host = createExtensionEngineHost({
    worker: worker as Worker,
    execute,
    reportFailure,
    focusPrompt: focus,
    snapshot: () => extensionSnapshot(state),
    subscribe: (fn) => {
      subscribers.add(fn);
      return () => {
        subscribers.delete(fn);
      };
    },
    moneroNodes: () => ["https://configured-node.test"],
    swapAddresses,
  });
  const attach = (privateWindow = false, origin = "https://orange.test") => {
    const messages: unknown[] = [];
    let receive: ((message: ExtensionMessage) => void) | undefined;
    let close: (() => void) | undefined;
    const port: ExtensionPort = {
      name: "moksha-wallet",
      postMessage: (message) => messages.push(message),
      disconnect: vi.fn(),
      onMessage: {
        addListener: (fn) => {
          receive = fn;
        },
      },
      onDisconnect: {
        addListener: (fn) => {
          close = fn;
        },
      },
    };
    nextPort = port;
    const attached = host.attach({
      origin,
      network: "testnet",
      session: "session",
      tabId: 1,
      privateWindow,
    });
    void Promise.resolve(attached).catch(() => undefined);
    receive?.({ type: "ready" });
    messages.splice(0, 1);
    return {
      messages,
      receive: (message: ExtensionMessage) => receive?.(message),
      close: () => close?.(),
    };
  };
  const emit = (data: object) =>
    worker.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify(data) }),
    );
  const publish = () => {
    for (const fn of subscribers) fn();
  };
  return {
    attach,
    emit,
    execute,
    state,
    publish,
    subscribers,
    focus,
    swapAddresses,
    reportFailure,
    host,
    onMessage,
    connect,
  };
}

afterEach(() => {
  void websiteControlSnapshot()?.answer(false);
  void websiteStartSnapshot()?.close();
  vi.unstubAllGlobals();
});

it("signals activity only for real authorized website requests", async () => {
  const received = vi.fn();
  const unsubscribe = subscribeWebsiteRequests(received);
  const f = fixture();
  try {
    const site = f.attach();
    expect(received).not.toHaveBeenCalled();
    site.receive({
      type: "command",
      id: "secret",
      command: { cmd: "get_seed_phrase" },
    });
    expect(received).not.toHaveBeenCalled();
    site.receive({
      type: "command",
      id: "sync",
      command: { cmd: "sync_wallet" },
    });
    await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
    expect(received).toHaveBeenCalledOnce();
    site.close();
    site.receive({
      type: "command",
      id: "closed",
      command: { cmd: "sync_wallet" },
    });
    expect(received).toHaveBeenCalledOnce();
  } finally {
    unsubscribe();
  }
});

it("offers no runtime message a content script could use to attach itself", () => {
  const f = fixture();
  expect(f.onMessage.addListener).not.toHaveBeenCalled();
  f.attach();
  expect(f.connect).toHaveBeenCalledWith(1, {
    name: "moksha-wallet",
    frameId: 0,
  });
});

it("closes only the revoked site's connections, without a wallet tab", async () => {
  const f = fixture();
  const orange = f.attach();
  f.attach(true);
  f.attach(false, "https://other.test");
  expect(f.subscribers.size).toBe(4);
  f.host.closeSites({ origin: "https://orange.test", privateWindow: false });
  expect(f.subscribers.size).toBe(3);
  orange.receive({
    type: "command",
    id: "late",
    command: { cmd: "sync_wallet" },
  });
  await Promise.resolve();
  expect(f.execute).not.toHaveBeenCalled();
  f.host.closeSites();
  expect(f.subscribers.size).toBe(1);
});

it("keeps command completions private to the requesting tab", async () => {
  const f = fixture();
  const first = f.attach();
  const second = f.attach();
  first.receive({
    type: "command",
    id: "first",
    command: { cmd: "sync_wallet" },
  });
  await vi.waitFor(() =>
    expect(first.messages).toContainEqual({
      type: "done",
      id: "first",
      command: "sync_wallet",
    }),
  );
  expect(second.messages).toHaveLength(1);
  f.emit({
    channelName: "CommandDone",
    event: { request_id: "host-private-id", command: "sync_wallet" },
  });
  expect(JSON.stringify(second.messages)).not.toContain("host-private-id");
});

it("pushes state to both tabs without duplicating history or exporting seed events", async () => {
  const f = fixture();
  const first = f.attach();
  const second = f.attach();
  f.emit({ channelName: "WalletReady", event: { mnemonic: "secret" } });
  f.emit({ channelName: "SeedPhrase", event: { seed: "secret" } });
  f.emit({ channelName: "PastSwaps", event: { offset: 10, swaps: [] } });
  expect(first.messages).toHaveLength(1);
  f.state.browserTaker = { ...f.state.browserTaker, load: { phase: "ready" } };
  f.publish();
  f.publish();
  await vi.waitFor(() => expect(first.messages).toHaveLength(2));
  expect(second.messages).toEqual(first.messages);
  expect(JSON.stringify(first.messages)).not.toContain("secret");
  const replacement = f.attach();
  expect(replacement.messages[0]).toEqual(first.messages[1]);
  first.close();
  expect(f.subscribers.size).toBe(3);
});

it("blocks spending approvals and backup requests even on an authorized port", async () => {
  const f = fixture();
  const site = f.attach();
  for (const cmd of [
    "resolve_approval",
    "resolve_swap_start",
    "get_seed_phrase",
    "export_wallet_backup",
  ]) {
    site.receive({
      type: "command",
      id: cmd,
      command: { cmd, args: { accept: true } },
    });
  }
  await vi.waitFor(() => expect(site.messages).toHaveLength(5));
  expect(f.execute).not.toHaveBeenCalled();
  expect(site.messages.slice(1)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: "rejected", id: "resolve_approval" }),
    ]),
  );
});

it("requires extension-owned review before a website can suspend a swap", async () => {
  const f = fixture();
  const site = f.attach();
  site.receive({
    type: "command",
    id: "stop",
    command: {
      cmd: "cancel_swap",
      args: { swap_id: "swap", disable_auto_resume: true },
    },
  });
  expect(f.execute).not.toHaveBeenCalled();
  await vi.waitFor(() =>
    expect(websiteControlSnapshot()?.origin).toBe("https://orange.test"),
  );
  expect(f.focus).toHaveBeenCalledOnce();
  await websiteControlSnapshot()!.answer(true);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  expect(site.messages).toContainEqual({
    type: "done",
    id: "stop",
    command: "cancel_swap",
  });
});

function requestStart(site: ReturnType<ReturnType<typeof fixture>["attach"]>) {
  site.receive({
    type: "command",
    id: "start",
    command: {
      cmd: "start_swap",
      args: {
        maker: ["/dns4/maker/p2p/peer"],
        btc_sats: 10_000,
        website_origin: "https://spoofed.test",
      },
    },
  });
}

const makerQuote = {
  peer: { price: 1, min_quantity: 1_000, max_quantity: 100_000 },
} as unknown as BrowserTakerState["quotes"];

const fundedWallet = {
  confirmed_sats: 100_000,
  pending_sats: 0,
  max_giveable_sats: 90_000,
  max_giveable_fee_sats: 1_000,
} as BrowserTakerState["bitcoin"];

it("adds the extension's addresses and the verified origin after the answer", async () => {
  const f = fixture();
  f.state.browserTaker = {
    ...f.state.browserTaker,
    bitcoin: fundedWallet,
    quotes: makerQuote,
  };
  requestStart(f.attach());

  await vi.waitFor(() => expect(websiteStartSnapshot()?.step).toBe("details"));
  expect(f.focus).toHaveBeenCalled();
  expect(f.execute).not.toHaveBeenCalled();

  f.swapAddresses.mockReturnValue({
    monero_receive_address: "edited-monero",
    bitcoin_refund_address: "edited-refund",
  });
  await websiteStartSnapshot()!.confirm();

  await vi.waitFor(() =>
    expect(f.execute).toHaveBeenCalledWith({
      cmd: "start_swap",
      args: {
        maker: ["/dns4/maker/p2p/peer"],
        btc_sats: 10_000,
        monero_receive_address: "edited-monero",
        bitcoin_refund_address: "edited-refund",
        monero_nodes: ["https://configured-node.test"],
        website_origin: "https://orange.test",
      },
    }),
  );
  await vi.waitFor(() => expect(websiteStartSnapshot()).toBeNull());
});

it("refuses a website's start that names an address, with the reason", async () => {
  const f = fixture();
  const site = f.attach();
  site.receive({
    type: "command",
    id: "start",
    command: {
      cmd: "start_swap",
      args: {
        maker: ["/dns4/maker/p2p/peer"],
        btc_sats: 10_000,
        monero_receive_address: "attacker",
      },
    },
  });

  await vi.waitFor(() =>
    expect(site.messages).toContainEqual({
      type: "rejected",
      id: "start",
      error:
        "A website cannot choose swap addresses. Enter them in the wallet extension.",
    }),
  );
  expect(websiteStartSnapshot()).toBeNull();
  expect(f.execute).not.toHaveBeenCalled();
});

it("does not treat a wallet without a known balance as funded", async () => {
  const f = fixture();
  f.state.browserTaker = { ...f.state.browserTaker, quotes: makerQuote };
  requestStart(f.attach());
  await vi.waitFor(() => expect(websiteStartSnapshot()?.step).toBe("details"));

  await websiteStartSnapshot()!.confirm();
  await vi.waitFor(() => expect(websiteStartSnapshot()?.step).toBe("checking"));
  expect(f.execute).not.toHaveBeenCalled();

  f.state.browserTaker = { ...f.state.browserTaker, bitcoin: fundedWallet };
  f.publish();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalled());
});

it("disconnecting a site cancels its pending review without stopping the wallet", async () => {
  const f = fixture();
  const site = f.attach();
  site.receive({
    type: "command",
    id: "stop",
    command: {
      cmd: "cancel_swap",
      args: { swap_id: "swap", disable_auto_resume: false },
    },
  });
  site.close();
  await Promise.resolve();
  expect(websiteControlSnapshot()).toBeNull();
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.subscribers.size).toBe(1);
});

it("focuses only an accepted review and ignores an answer from an old dialog", async () => {
  const f = fixture();
  const site = f.attach();
  const request = (id: string) =>
    site.receive({
      type: "command",
      id,
      command: { cmd: "resume_swap", args: { swap_id: "swap" } },
    });
  request("first");
  const oldReview = websiteControlSnapshot()!;
  request("second");
  await vi.waitFor(() =>
    expect(site.messages).toContainEqual(
      expect.objectContaining({ type: "rejected", id: "second" }),
    ),
  );
  expect(f.focus).toHaveBeenCalledOnce();
  await oldReview.answer(false);
  await vi.waitFor(() =>
    expect(site.messages).toContainEqual(
      expect.objectContaining({ type: "rejected", id: "first" }),
    ),
  );
  request("third");
  const current = websiteControlSnapshot();
  expect(current).not.toBeNull();
  await expect(oldReview.answer(true)).rejects.toThrow("no longer waiting");
  expect(websiteControlSnapshot()).toBe(current);
  expect(f.execute).not.toHaveBeenCalled();
  site.close();
});

it("drops the review when focusing fails, allowing a later request", async () => {
  const f = fixture();
  const site = f.attach();
  f.focus.mockRejectedValueOnce(new Error("Window closed"));
  site.receive({
    type: "command",
    id: "focus-failed",
    command: { cmd: "resume_swap", args: { swap_id: "swap" } },
  });
  await vi.waitFor(() =>
    expect(site.messages).toContainEqual(
      expect.objectContaining({
        type: "rejected",
        id: "focus-failed",
        error: PRIVATE_ENGINE_ERROR,
      }),
    ),
  );
  expect(websiteControlSnapshot()).toBeNull();
  expect(f.execute).not.toHaveBeenCalled();
  site.close();
});

it("does not send a private command failure to the requesting website", async () => {
  const f = fixture();
  const site = f.attach();
  const error = new Error(
    "Node https://user:secret@node.test/provider-token failed",
  );

  try {
    f.execute.mockRejectedValueOnce(error);
    site.receive({
      type: "command",
      id: "private-error",
      command: { cmd: "sync_wallet" },
    });
    await vi.waitFor(() =>
      expect(site.messages).toContainEqual({
        type: "rejected",
        id: "private-error",
        error: PRIVATE_ENGINE_ERROR,
      }),
    );
    expect(JSON.stringify(site.messages)).not.toContain("provider-token");
    expect(f.reportFailure).toHaveBeenCalledWith("https://orange.test", error);
  } finally {
    site.close();
  }
});

it("omits a private-window origin from retained error reports", async () => {
  const f = fixture();
  const site = f.attach(true);
  site.receive({
    type: "command",
    id: "private-window-error",
    command: { cmd: "get_seed_phrase" },
  });
  await vi.waitFor(() =>
    expect(f.reportFailure).toHaveBeenCalledWith(null, expect.any(Error)),
  );
  site.close();
});

it("delivers an existing CAPTCHA to a late website, accepts its answer, and dismisses it on settlement", async () => {
  const f = fixture();
  f.state.browserTaker = {
    ...f.state.browserTaker,
    captchaChallenges: [
      {
        request_id: "late",
        site_key: "key",
        timeout_secs: 120,
        required: true,
        received_at_ms: Date.now(),
      },
    ],
  };
  f.publish();
  const site = f.attach();
  const message = site.messages.find(
    (value) => (value as { type: string }).type === "captcha",
  ) as { request: { nonce: string } };
  expect(message.request).toMatchObject({
    requestId: "late",
    siteKey: "key",
    submitted: false,
  });
  site.receive({
    type: "captcha-result",
    result: {
      nonce: message.request.nonce,
      kind: "token",
      token: "website-token",
    },
  });
  await vi.waitFor(() =>
    expect(f.execute).toHaveBeenCalledWith({
      cmd: "resolve_captcha",
      args: { request_id: "late", token: "website-token" },
    }),
  );
  expect(extensionCaptchas.snapshot().get("late")?.submitted).toBe(true);
  f.state.browserTaker = { ...f.state.browserTaker, captchaChallenges: [] };
  f.publish();
  expect(site.messages).toContainEqual({
    type: "captcha-dismiss",
    nonce: message.request.nonce,
  });
  expect(extensionCaptchas.snapshot().has("late")).toBe(false);
  site.close();
});
it("shares extension cancellation with a website connected after the CAPTCHA started", async () => {
  const f = fixture();
  f.state.browserTaker = {
    ...f.state.browserTaker,
    captchaChallenges: [
      {
        request_id: "cancel",
        site_key: "key",
        timeout_secs: 120,
        required: true,
        received_at_ms: Date.now(),
      },
    ],
  };
  f.publish();
  const site = f.attach();
  await extensionCaptchas.submit("cancel");
  expect(f.execute).toHaveBeenCalledWith({
    cmd: "resolve_captcha",
    args: { request_id: "cancel", token: undefined },
  });
  f.state.browserTaker = { ...f.state.browserTaker, captchaChallenges: [] };
  f.publish();
  expect(site.messages).toContainEqual(
    expect.objectContaining({ type: "captcha-dismiss" }),
  );
  site.close();
});

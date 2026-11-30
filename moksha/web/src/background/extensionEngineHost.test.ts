import { afterEach, expect, it, vi } from "vitest";
import { BitcoinNetwork, SwapSetupErrorKind } from "gui-shared/models";
import { EngineCommandError } from "@/protocol/swapSetupErrors";
import { createExtensionEngineHost } from "./extensionEngineHost";
import { extensionSnapshot, PRIVATE_ENGINE_ERROR } from "@/state/extensionProtocol";
import { extensionCaptchas } from "@/extension/captcha/connectedCaptcha";
import { answerWebsiteControl } from "@/extension/website-control/websiteControl";
import {
  closeWebsiteStart,
  confirmWebsiteStart,
} from "@/extension/website-control/websiteStart";
import type { UnknownAction } from "@reduxjs/toolkit";
import type { ExtensionMessage, ExtensionPort } from "@/shared/lib/extensionApi";
import { engineSlice } from "@/state/engineSlice";
import { swapsSlice } from "@/state/swapsSlice";
import { engineResourcesSlice } from "@/features/diagnostics/engineResourcesSlice";
import { walletSyncSlice } from "@/state/walletSyncSlice";
import engineQueriesReducer from "@/state/engineQueriesSlice";
import {
  selectConnectedOrigins,
  websitesSlice,
  type WebsitesState,
} from "@/state/websitesSlice";
import { walletSlice, type WalletState } from "@/state/walletSlice";
import { historySlice } from "@/state/historySlice";
import { makerSlice, type MakerState } from "@/state/makerSlice";
import { captchaSlice, selectDelegatedChallenges } from "@/state/captchaSlice";
import { store } from "@/state/store";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";

let websites: WebsitesState = websitesSlice.reducer(undefined, { type: "init" });

const delegatedChallenges = () => selectDelegatedChallenges(store.getState());

function fixture() {
  let nextPort: ExtensionPort;
  const subscribers = new Set<() => void>();
  const state = {
    engine: engineSlice.reducer(undefined, { type: "init" }),
    maker: makerSlice.reducer(undefined, { type: "init" }),
    captcha: captchaSlice.reducer(undefined, { type: "init" }),
    wallet: walletSlice.reducer(undefined, { type: "init" }),
    history: historySlice.reducer(undefined, { type: "init" }),
    swaps: swapsSlice.reducer(undefined, { type: "init" }),
    engineResources: engineResourcesSlice.reducer(undefined, { type: "init" }),
    walletSync: walletSyncSlice.reducer(undefined, { type: "init" }),
    engineQueries: engineQueriesReducer(undefined, { type: "init" }),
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
  const connect = vi.fn(
    (_tabId: number, _options: { name: string; frameId: number }) => nextPort,
  );
  vi.stubGlobal("browser", {
    tabs: { connect },
    runtime: {
      id: "moksha",
      getURL: (path: string) => `moz-extension://wallet/${path}`,
    },
  });
  websites = websitesSlice.reducer(undefined, { type: "init" });
  const dispatch = (action: UnknownAction) => {
    websites = websitesSlice.reducer(websites, action);
    for (const fn of subscribers) fn();
  };
  const host = createExtensionEngineHost({
    dispatch,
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
    focus,
    swapAddresses,
    host,
    connect,
    reportFailure,
  };
}

afterEach(() => {
  if (websites.review !== null) answerWebsiteControl(websites.review.id, false);
  if (websites.start !== null && websites.start.step !== "starting")
    closeWebsiteStart(websites.start.id);
  vi.unstubAllGlobals();
});

it("counts only real authorized website requests", async () => {
  const f = fixture();
  const site = f.attach();
  expect(f.connect).toHaveBeenCalledWith(1, {
    name: "moksha-wallet",
    frameId: 0,
  });
  expect(websites.requests).toBe(0);
  site.receive({
    type: "command",
    id: "secret",
    command: { cmd: "get_seed_phrase" },
  });
  expect(websites.requests).toBe(0);
  site.receive({
    type: "command",
    id: "sync",
    command: { cmd: "sync_wallet" },
  });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  expect(websites.requests).toBe(1);
  site.close();
  site.receive({
    type: "command",
    id: "closed",
    command: { cmd: "sync_wallet" },
  });
  expect(websites.requests).toBe(1);
});

it("keeps a connected website until its last port disconnects", () => {
  const f = fixture();
  const first = f.attach(false, "https://active.test");
  const second = f.attach(false, "https://active.test");
  const privateSite = f.attach(true, "https://active.test");
  const other = f.attach(false, "https://other.test");
  expect(websites.connected).toEqual([
    { origin: "https://active.test", privateWindow: false },
    { origin: "https://active.test", privateWindow: true },
    { origin: "https://other.test", privateWindow: false },
  ]);
  expect(selectConnectedOrigins({ websites })).toEqual([
    "https://active.test",
    "https://other.test",
  ]);
  first.close();
  expect(websites.connected).toHaveLength(3);
  second.close();
  other.close();
  expect(websites.connected).toEqual([
    { origin: "https://active.test", privateWindow: true },
  ]);
  privateSite.close();
  expect(websites.connected).toEqual([]);
});

it("refuses a website on another network and connects no port", async () => {
  const f = fixture();
  const network =
    BUILD_NETWORK === BitcoinNetwork.Mainnet
      ? BitcoinNetwork.Testnet
      : BitcoinNetwork.Mainnet;

  await expect(
    f.host.attach({
      origin: "https://orange.test",
      network,
      session: "session",
      tabId: 1,
    }),
  ).rejects.toThrow("Invalid authorized website connection");
  expect(f.connect).not.toHaveBeenCalled();
});

it("closes only the revoked site's connections, without a wallet tab", async () => {
  const f = fixture();
  const sync = (site: ReturnType<typeof f.attach>, id: string) =>
    site.receive({ type: "command", id, command: { cmd: "sync_wallet" } });
  const orange = f.attach();
  const privateOrange = f.attach(true);
  const other = f.attach(false, "https://other.test");
  f.host.closeSites({ origin: "https://orange.test", privateWindow: false });
  sync(orange, "late");
  await Promise.resolve();
  expect(f.execute).not.toHaveBeenCalled();
  sync(privateOrange, "private");
  sync(other, "other");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  f.host.closeSites();
  sync(other, "closed");
  await Promise.resolve();
  expect(f.execute).toHaveBeenCalledTimes(2);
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
  f.emit({ channelName: "SeedPhrase", event: { seed: "secret" } });
  f.emit({ channelName: "PastSwaps", event: { offset: 10, swaps: [] } });
  expect(first.messages).toHaveLength(1);
  f.state.engine = { ...f.state.engine, lifecycle: { phase: "ready" } };
  f.publish();
  f.publish();
  await vi.waitFor(() => expect(first.messages).toHaveLength(2));
  expect(second.messages).toEqual(first.messages);
  expect(JSON.stringify(first.messages)).not.toContain("secret");
  const replacement = f.attach();
  expect(replacement.messages[0]).toEqual(first.messages[1]);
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
    expect(websites.review?.origin).toBe("https://orange.test"),
  );
  expect(f.focus).toHaveBeenCalledOnce();
  answerWebsiteControl(websites.review!.id, true);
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
} as unknown as MakerState["quotes"];

const fundedWallet = {
  confirmed_sats: 100_000,
  pending_sats: 0,
  max_giveable_sats: 90_000,
  max_giveable_fee_sats: 1_000,
} as WalletState["bitcoin"];

it("adds the extension's addresses and the verified origin after the answer", async () => {
  const f = fixture();
  f.state.maker = { ...f.state.maker, quotes: makerQuote };
  f.state.wallet = { ...f.state.wallet, bitcoin: fundedWallet };
  requestStart(f.attach());

  await vi.waitFor(() => expect(websites.start?.step).toBe("details"));
  expect(f.focus).toHaveBeenCalled();
  expect(f.execute).not.toHaveBeenCalled();

  f.swapAddresses.mockReturnValue({
    monero_receive_address: "edited-monero",
    bitcoin_refund_address: "edited-refund",
  });
  confirmWebsiteStart(websites.start!.id);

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
  await vi.waitFor(() => expect(websites.start).toBeNull());
});

it("does not treat a wallet without a known balance as funded", async () => {
  const f = fixture();
  f.state.maker = { ...f.state.maker, quotes: makerQuote };
  requestStart(f.attach());
  await vi.waitFor(() => expect(websites.start?.step).toBe("details"));

  confirmWebsiteStart(websites.start!.id);
  await vi.waitFor(() => expect(websites.start?.step).toBe("checking"));
  expect(f.execute).not.toHaveBeenCalled();

  f.state.wallet = { ...f.state.wallet, bitcoin: fundedWallet };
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
  expect(websites.review).toBeNull();
  expect(f.execute).not.toHaveBeenCalled();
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
  const oldReview = websites.review!;
  request("second");
  await vi.waitFor(() =>
    expect(site.messages).toContainEqual(
      expect.objectContaining({ type: "rejected", id: "second" }),
    ),
  );
  expect(f.focus).toHaveBeenCalledOnce();
  answerWebsiteControl(oldReview.id, false);
  await vi.waitFor(() =>
    expect(site.messages).toContainEqual(
      expect.objectContaining({ type: "rejected", id: "first" }),
    ),
  );
  request("third");
  const current = websites.review;
  expect(current).not.toBeNull();
  expect(() => answerWebsiteControl(oldReview.id, true)).toThrow(
    "no longer waiting",
  );
  expect(websites.review).toBe(current);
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
  expect(websites.review).toBeNull();
  expect(f.execute).not.toHaveBeenCalled();
  site.close();
});

it("tells the requesting website a refusal's reason but not a private command failure", async () => {
  const f = fixture();
  const site = f.attach();
  const error = new EngineCommandError(
    "Node https://user:secret@node.test/provider-token failed",
    SwapSetupErrorKind.InvalidAddress,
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
        kind: SwapSetupErrorKind.InvalidAddress,
      }),
    );
    expect(JSON.stringify(site.messages)).not.toContain("provider-token");
    expect(f.reportFailure).toHaveBeenCalledWith("https://orange.test", error);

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
        kind: SwapSetupErrorKind.Other,
      }),
    );
    expect(websites.start).toBeNull();
    expect(f.execute).toHaveBeenCalledOnce();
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
  f.state.captcha = {
    ...f.state.captcha,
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
  expect(delegatedChallenges()["late"]?.submitted).toBe(true);
  f.state.captcha = { ...f.state.captcha, captchaChallenges: [] };
  f.publish();
  expect(site.messages).toContainEqual({
    type: "captcha-dismiss",
    nonce: message.request.nonce,
  });
  expect(delegatedChallenges()).not.toHaveProperty("late");
  site.close();
});

it("shares extension cancellation with a website connected after the CAPTCHA started", async () => {
  const f = fixture();
  f.state.captcha = {
    ...f.state.captcha,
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
  f.state.captcha = { ...f.state.captcha, captchaChallenges: [] };
  f.publish();
  expect(site.messages).toContainEqual(
    expect.objectContaining({ type: "captcha-dismiss" }),
  );
  site.close();
});

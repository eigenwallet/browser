import { afterEach, expect, it, vi } from "vitest";
import { configureStore, type UnknownAction } from "@reduxjs/toolkit";
import {
  bitcoinLockEstimateFailed,
  bitcoinLockEstimateRequested,
  bitcoinLockEstimateWanted,
  bitcoinLockSlice,
} from "@/state/bitcoinLockSlice";
import { engineEvent } from "@/protocol/engineEvent";
import {
  BitcoinLockEstimatePurpose,
  SwapDriverKind,
  SwapDriverPhase,
  SwapSetupErrorKind,
  type Command,
} from "gui-shared/models";
import { EngineCommandError } from "@/protocol/swapSetupErrors";
import {
  createWidgetHost,
  type WidgetRegistration,
  type VerifyPopup,
  type WidgetVerification,
} from "@/widgetHost";
import { PRIVATE_ENGINE_ERROR } from "@/state/extensionProtocol";
import type { WidgetSnapshot } from "@/state/widgetSnapshot";
import {
  backWebsiteStart,
  closeWebsiteStart,
  confirmWebsiteStart,
  endWebsiteStart,
} from "@/extension/website-control/websiteStart";
import {
  selectConnectedWebsites,
  selectWebsiteStart,
  websitesSlice,
  type WebsiteSite,
} from "@/state/websitesSlice";
import type {
  ExtensionMessage,
  ExtensionPort,
} from "@/shared/lib/extensionApi";
import { engineSlice } from "@/state/engineSlice";
import { makerSlice, type MakerState } from "@/state/makerSlice";
import { captchaSlice } from "@/state/captchaSlice";
import { walletSlice, type WalletState } from "@/state/walletSlice";
import { historySlice } from "@/state/historySlice";
import { swapCardsSlice } from "@/state/swapCardsSlice";
import { swapsSlice, type BrowserStartFlow } from "@/state/swapsSlice";
import engineQueriesReducer from "@/state/engineQueriesSlice";
import {
  WIDGET_HEIGHT,
  WIDGET_MESSAGE_LIMIT,
  WIDGET_PORT_CLOSED,
  WIDGET_READY,
} from "@/widgetProtocol";
import type { SiteMaker } from "@/makerConfig";

const PEER = "12D3KooWGAWDhDe68B89EScNMAR8XNzVSt8uMMWn8pwse6T2U68K";
const MAKER = {
  label: "Tag maker",
  address: `/dns4/maker.test/tcp/443/wss/p2p/${PEER}`,
  quoteUrl: "https://maker.test/quote",
};
const OTHER_PEER = "12D3KooWDtaNYVx22f9ZdqxMMDV9G2irvXocLpcnGTN4y84uQDSP";
const OTHER_MAKER = {
  label: "Other maker",
  address: `/dns4/other-maker.test/tcp/443/wss/p2p/${OTHER_PEER}`,
};

const startFlow = (flowId: string, swapId: string): BrowserStartFlow =>
  ({
    swap_id: swapId,
    request: {
      flow_id: flowId,
      step: { type: "Starting", content: { swap_id: swapId } },
      answered: false,
    },
  }) as never;

function fixture(moneroNodes = ["https://configured-node.test"]) {
  const subscribers = new Set<() => void>();
  const init = { type: "init" };
  const state = {
    engine: engineSlice.reducer(undefined, init),
    maker: makerSlice.reducer(undefined, init),
    captcha: captchaSlice.reducer(undefined, init),
    wallet: walletSlice.reducer(undefined, init),
    history: historySlice.reducer(undefined, init),
    swaps: swapsSlice.reducer(undefined, init),
    swapCards: swapCardsSlice.reducer(undefined, init),
    engineQueries: engineQueriesReducer(undefined, init),
    setupSite: null as WebsiteSite | null,
  };
  const websites = configureStore({
    reducer: {
      websites: websitesSlice.reducer,
      bitcoinLock: bitcoinLockSlice.reducer,
    },
  });
  const fee = { sats: 1_000, fails: false, waits: false };
  const dispatch = (action: UnknownAction) => {
    answer(action);
    publish();
  };
  const answer = (action: UnknownAction) => {
    websites.dispatch(action);
    if (!bitcoinLockEstimateWanted.match(action)) return;
    const { purpose, input } = action.payload;
    const request_id = crypto.randomUUID();
    websites.dispatch(bitcoinLockEstimateRequested({ purpose, request_id }));
    if (fee.waits) return;
    if (fee.fails) {
      websites.dispatch(
        bitcoinLockEstimateFailed({ purpose, request_id, error: "no rate" }),
      );
      return;
    }
    if (input.type !== "Entered") throw new Error("The host asks for totals");
    const entered_sats = input.content.entered_sats;
    websites.dispatch(
      engineEvent({
        channelName: "BitcoinLockAmountEstimate",
        event: {
          query_id: request_id,
          purpose,
          entered_sats,
          lock_sats: entered_sats - fee.sats,
          fee_sats: fee.sats,
        },
      }),
    );
  };
  const worker = new EventTarget();
  const execute = vi.fn(async (_command: Command) => undefined);
  const reportFailure = vi.fn();
  const focus = vi.fn(async () => ({ ok: true }));
  const openWallet = vi.fn(async () => undefined);
  const openSwap = vi.fn(async (_swapId: string) => undefined);
  const swapAddresses = vi.fn(() => ({
    monero_receive_address: "extension-monero",
    bitcoin_refund_address: undefined as string | undefined,
  }));
  const sendMessage = vi.fn(async () => undefined);
  const verifyWidget = vi.fn(
    async (
      _widget: WidgetVerification,
      _privateWindow: boolean,
      _popup: VerifyPopup,
    ) => {},
  );
  vi.stubGlobal("browser", {
    tabs: { sendMessage },
    runtime: {
      id: "moksha",
      getURL: (path: string) => `moz-extension://wallet/${path}`,
    },
  });
  const recorded = new Map<string, string>();
  const record = vi.fn(async (swapId: string, origin: string) => {
    recorded.set(swapId, origin);
  });
  const host = createWidgetHost({
    worker: worker as Worker,
    execute,
    reportFailure,
    focusPrompt: focus,
    openWallet,
    openSwap,
    cancelSetup: vi.fn(async () => {}),
    verifyWidget,
    state: () => {
      const { setupSite, ...slices } = state;
      return {
        ...slices,
        websites: { ...websites.getState().websites, setupSite },
        bitcoinLock: websites.getState().bitcoinLock,
      };
    },
    subscribe: (fn) => {
      subscribers.add(fn);
      return () => {
        subscribers.delete(fn);
      };
    },
    dispatch,
    moneroNodes: () => moneroNodes,
    swapAddresses,
    origins: {
      startedOn: (swapId, origin) => recorded.get(swapId) === origin,
      record,
    },
  });
  const open = (
    privateWindow = false,
    origin = "https://orange.test",
    maker: SiteMaker = MAKER,
  ) => {
    const messages: { type: string; [field: string]: unknown }[] = [];
    let receive: ((message: ExtensionMessage) => void) | undefined;
    let close: (() => void) | undefined;
    const port: ExtensionPort = {
      name: "moksha-widget",
      postMessage: (message) => messages.push(message as (typeof messages)[0]),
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
    const registration: WidgetRegistration = {
      nonce: "a".repeat(32),
      origin,
      privateWindow,
      tabId: 7,
      network: "testnet",
      maker,
      captchaUrl: `${origin}/captcha.html`,
    };
    host.serve(port, registration);
    return {
      messages,
      port,
      receive: (message: object) => receive?.(message as ExtensionMessage),
      close: () => close?.(),
      snapshots: () =>
        messages
          .filter((message) => message.type === "event")
          .map((message) => JSON.parse(message.data as string))
          .flatMap((event) =>
            "widgetSnapshot" in event
              ? [event.widgetSnapshot as WidgetSnapshot]
              : [],
          ),
      events: () =>
        messages
          .filter((message) => message.type === "event")
          .map((message) => JSON.parse(message.data as string))
          .filter((event) => "channelName" in event),
    };
  };
  const serve = (...args: Parameters<typeof open>) => {
    const site = open(...args);
    site.receive({ type: "listen" });
    return site;
  };
  const emit = (data: object) =>
    worker.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify(data) }),
    );
  function publish() {
    for (const fn of subscribers) fn();
  }
  const heldNow = () => selectWebsiteStart(websites.getState());
  return {
    open,
    serve,
    emit,
    execute,
    state,
    publish,
    focus,
    openWallet,
    openSwap,
    swapAddresses,
    host,
    sendMessage,
    verifyWidget,
    reportFailure,
    record,
    recorded,
    websites,
    heldNow,
    fee,
  };
}

type Site = ReturnType<ReturnType<typeof fixture>["serve"]>;
const command = (site: Site, id: string, value: object) =>
  site.receive({ type: "command", id, command: value });
const sync = (site: Site, id: string) =>
  command(site, id, { cmd: "sync_wallet" });
const rejection = (site: Site, id: string) =>
  site.messages.find(
    (message) => message.type === "rejected" && message.id === id,
  );
const captchaRequest = (site: Site, requestId: string) =>
  site.messages
    .filter(
      (message) =>
        message.type === "captcha" &&
        (message.request as { requestId: string }).requestId === requestId,
    )
    .map(
      (message) =>
        message.request as {
          requestId: string;
          siteKey: string;
          submitted: boolean;
          error: string | null;
          nonce: string;
        },
    )
    .at(-1);

afterEach(() => {
  endWebsiteStart();
  vi.unstubAllGlobals();
});

it("greets a widget with its maker's address, and sends a snapshot when it listens", () => {
  const site = fixture().open();
  expect(site.messages).toEqual([
    {
      type: "ready",
      maker: { address: MAKER.address },
      captchaUrl: "https://orange.test/captcha.html",
    },
  ]);
  site.receive({ type: "listen" });
  expect(site.messages[1].type).toBe("event");
  expect(site.snapshots()).toHaveLength(1);
  expect(site.messages).toHaveLength(2);
});

it("sends a widget no state, event or answer before it listens", async () => {
  const f = fixture();
  const site = f.open();
  f.publish();
  const subscribed = {
    channelName: "MakerSubscribed",
    event: { maker: MAKER.address, peer_id: PEER },
  };
  f.emit(subscribed);
  await Promise.resolve();
  expect(site.messages.map((message) => message.type)).toEqual(["ready"]);
  const listening = f.serve();
  f.emit(subscribed);
  expect(listening.events()).toEqual([subscribed]);

  sync(site, "early");
  expect(site.port.disconnect).toHaveBeenCalled();
  expect(f.execute).not.toHaveBeenCalled();
});

it("closes the port on a second listen", () => {
  const site = fixture().serve();
  site.receive({ type: "listen" });
  expect(site.port.disconnect).toHaveBeenCalled();
});

it("shows a widget only the swaps that started on its website", () => {
  const f = fixture();
  f.state.swaps = {
    ...f.state.swaps,
    startFlows: {
      mine: startFlow("mine", "swap-mine"),
      other: startFlow("other", "swap-other"),
    },
  };
  f.recorded.set("swap-mine", "https://orange.test");
  f.recorded.set("swap-other", "https://other.test");
  const flows = (site: Site) =>
    Object.keys(site.snapshots()[0].swaps.startFlows);
  expect(flows(f.serve())).toEqual(["mine"]);
  expect(flows(f.serve(false, "https://other.test"))).toEqual(["other"]);
});

it("skips a dismissed stop only for widgets that start listening later", async () => {
  const f = fixture();
  f.recorded.set("swap", "https://orange.test");
  const live = {
    kind: SwapDriverKind.Start,
    phase: SwapDriverPhase.Running,
    terminal: null,
  };
  f.state.swaps = {
    ...f.state.swaps,
    drivers: { swap: live },
    progress: {
      swap: {
        swapId: "swap",
        curr: { type: "RetrievingMoneroBlockheight" },
        prev: null,
        quote: null,
      },
    },
  };
  const waiting = f.serve();
  const late = f.open();
  const stopped = {
    type: "StoppedBeforeLock",
    content: { kind: SwapSetupErrorKind.SetupInterrupted },
  } as const;
  f.state.swaps = {
    ...f.state.swaps,
    drivers: { swap: { ...live, phase: null, terminal: stopped } },
  };
  f.state.swapCards = {
    ...f.state.swapCards,
    dismissedCards: { swap: { type: "hidden" } },
  };
  f.publish();
  await Promise.resolve();
  const swaps = (site: Site) => site.snapshots().at(-1)!.swaps;
  expect(swaps(waiting).drivers.swap.terminal).toEqual(stopped);
  late.receive({ type: "listen" });
  expect(swaps(late)).toEqual({ drivers: {}, progress: {}, startFlows: {} });

  const other = f.serve(false, "https://other.test");
  f.state.swaps = swapsSlice.reducer(
    f.state.swaps,
    engineEvent({
      channelName: "SwapDrivers",
      event: [
        {
          swap_id: "swap",
          run_id: "run",
          kind: SwapDriverKind.Start,
          phase: SwapDriverPhase.Running,
        },
      ],
    }),
  );
  f.publish();
  await Promise.resolve();
  expect(late.snapshots()).toHaveLength(1);

  f.state.swaps = { ...f.state.swaps, drivers: { swap: live } };
  f.publish();
  await Promise.resolve();
  expect(swaps(late).drivers.swap.phase).toBe(SwapDriverPhase.Running);
  expect(swaps(other).drivers).toEqual({});

  f.state.swaps = {
    ...f.state.swaps,
    drivers: { swap: { ...live, phase: null, terminal: { ...stopped } } },
  };
  f.publish();
  await Promise.resolve();
  expect(swaps(late).drivers.swap.terminal).toEqual(stopped);
});

it("keeps resume failures and reveals late lock progress after setup dismissal", async () => {
  const f = fixture();
  const terminal = {
    type: "Failed",
    content: { kind: SwapSetupErrorKind.Other, error: "private details" },
  } as const;
  const start = { kind: SwapDriverKind.Start, phase: null, terminal };
  const released = {
    type: "Released",
    content: { next_auto_resume_at_unix_ms: 1000 },
  } as const;
  const setup = { type: "CheckingMoneroNodeConnectivity" } as const;
  const lock = { type: "BtcLockPublishInflight" } as const;
  for (const id of ["early", "swap", "resume"]) {
    f.recorded.set(id, "https://orange.test");
    f.state.swapCards = swapCardsSlice.reducer(
      f.state.swapCards,
      swapCardsSlice.actions.swapCardHidden(id),
    );
  }
  f.state.swaps = {
    ...f.state.swaps,
    drivers: {
      early: { ...start, terminal: { ...terminal } },
      swap: start,
      resume: { ...start, kind: SwapDriverKind.Resume },
    },
    progress: {
      swap: { swapId: "swap", curr: released, prev: setup, quote: null },
    },
  };
  const site = f.serve();
  const swaps = () => site.snapshots().at(-1)!.swaps;
  expect(Object.keys(swaps().drivers)).toEqual(["resume"]);
  expect(swaps().progress).toEqual({});

  for (const event of [lock, released]) {
    f.state.swaps = swapsSlice.reducer(
      f.state.swaps,
      engineEvent({
        channelName: "SwapProgress",
        event: { swap_id: "swap", event },
      }),
    );
  }
  f.publish();
  await Promise.resolve();
  expect(swaps().progress.swap.prev).toEqual(lock);
  expect(swaps().drivers.swap.terminal).toEqual({
    type: "Failed",
    content: { kind: SwapSetupErrorKind.Other, error: PRIVATE_ENGINE_ERROR },
  });
});

it("names the makers of each connected site, without the rest of the tag", () => {
  const f = fixture();
  const connected = () => selectConnectedWebsites(f.websites.getState());
  const tag = { label: MAKER.label, peerId: PEER };
  const other = { label: OTHER_MAKER.label, peerId: OTHER_PEER };
  const first = f.serve();
  const second = f.serve(false, "https://orange.test", OTHER_MAKER);
  const same = f.serve();
  const privateTab = f.serve(true, "https://orange.test", OTHER_MAKER);
  const plum = f.serve(false, "https://plum.test");
  expect(connected()).toEqual([
    { origin: "https://orange.test", makers: [tag, other] },
    { origin: "https://plum.test", makers: [tag] },
  ]);

  first.close();
  expect(connected()[0].makers).toEqual([other, tag]);
  same.close();
  expect(connected()[0].makers).toEqual([other]);
  second.close();
  expect(connected()[0].makers).toEqual([other]);
  privateTab.close();
  plum.close();
  expect(connected()).toEqual([]);
});

it("closes only the disabled site's widgets", async () => {
  const f = fixture();
  const orange = f.serve();
  const privateOrange = f.serve(true);
  const other = f.serve(false, "https://other.test");
  f.host.closeSites({ origin: "https://orange.test" });
  expect(orange.port.disconnect).toHaveBeenCalled();
  expect(privateOrange.port.disconnect).toHaveBeenCalled();
  sync(orange, "late");
  sync(privateOrange, "private");
  await Promise.resolve();
  expect(f.execute).not.toHaveBeenCalled();
  sync(other, "other");
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledOnce());
  f.host.closeSites();
  sync(other, "closed");
  await Promise.resolve();
  expect(f.execute).toHaveBeenCalledOnce();
});

it("keeps command completions private to the requesting widget", async () => {
  const f = fixture();
  const first = f.serve();
  const second = f.serve();
  const before = second.messages.length;
  sync(first, "first");
  await vi.waitFor(() =>
    expect(first.messages).toContainEqual({
      type: "done",
      id: "first",
      command: "sync_wallet",
    }),
  );
  f.emit({
    channelName: "CommandDone",
    event: { request_id: "host-private-id", command: "sync_wallet" },
  });
  expect(second.messages).toHaveLength(before);
});

it("pushes each state change once and exports no seed events", async () => {
  const f = fixture();
  const first = f.serve();
  const second = f.serve();
  f.emit({ channelName: "WalletReady", event: { mnemonic: "secret" } });
  f.emit({ channelName: "SeedPhrase", event: { seed: "secret" } });
  f.emit({ channelName: "PastSwaps", event: { offset: 10, swaps: [] } });
  expect(first.snapshots()).toHaveLength(1);
  f.state.engine = {
    ...f.state.engine,
    lifecycle: { phase: "ready" },
  } as never;
  f.publish();
  f.publish();
  await vi.waitFor(() => expect(first.snapshots()).toHaveLength(2));
  expect(second.snapshots()).toEqual(first.snapshots());
  expect(JSON.stringify(first.messages)).not.toContain("secret");
});

it("gives the engine the registered maker, whatever the widget sends", async () => {
  const f = fixture();
  const site = f.serve();
  const spoofed = { maker: ["/dns4/evil.test/tcp/443/wss/p2p/evil"] };
  command(site, "subscribe", {
    cmd: "subscribe_maker",
    args: { ...spoofed, quote_url: "https://evil.test/quote" },
  });
  command(site, "captcha", { cmd: "solve_captcha", args: spoofed });
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(2));
  expect(f.execute).toHaveBeenCalledWith({
    cmd: "subscribe_maker",
    args: { maker: [MAKER.address], quote_url: MAKER.quoteUrl },
  });
  expect(f.execute).toHaveBeenCalledWith({
    cmd: "solve_captcha",
    args: { maker: [MAKER.address] },
  });
});

it.each([
  ["a maker", { entered_sats: 11_000, maker: ["/dns4/evil.test/p2p/evil"] }],
  ["an address", { entered_sats: 11_000, monero_receive_address: "attacker" }],
  ["an origin", { entered_sats: 11_000, website_origin: "https://spoofed.test" }],
  ["a lock", { entered_sats: 11_000, btc_sats: 10_000 }],
  ["a lock without a total", { btc_sats: 10_000 }],
  ["a fraction of a satoshi", { entered_sats: 11_000.5 }],
  ["no amount", {}],
  ["a negative amount", { entered_sats: -1 }],
])("refuses a start that names %s", async (_name, args) => {
  const f = fixture();
  const site = f.serve();
  command(site, "start", { cmd: "start_swap", args });
  await vi.waitFor(() =>
    expect(rejection(site, "start")).toMatchObject({
      error: PRIVATE_ENGINE_ERROR,
    }),
  );
  expect(f.heldNow()).toBeNull();
  expect(f.execute).not.toHaveBeenCalled();
});

it.each([
  ["resume_swap", { swap_id: "swap" }],
  ["wake_retry", { swap_id: "swap", retry_id: "wait" }],
  ["cancel_swap", { swap_id: "swap", disable_auto_resume: true }],
])("refuses %s, which only the wallet tab does", async (cmd, args) => {
  const f = fixture();
  const site = f.serve();
  command(site, "control", { cmd, args });
  await vi.waitFor(() => expect(rejection(site, "control")).toBeDefined());
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.focus).not.toHaveBeenCalled();
});

const makerQuote: MakerState["quotes"] = {
  [PEER]: {
    price: 1,
    min_quantity: 1_000,
    max_quantity: 100_000,
    refund_policy: { type: "FullRefund" },
  },
};

const fundedWallet = {
  confirmed_sats: 100_000,
  pending_sats: 0,
  max_giveable_sats: 90_000,
  max_giveable_fee_sats: 1_000,
} as WalletState["bitcoin"];

const requestStart = (site: Site) =>
  command(site, "start", { cmd: "start_swap", args: { entered_sats: 11_000 } });

function startFixture(
  flows: Record<string, BrowserStartFlow>,
  moneroNodes?: string[],
) {
  const f = fixture(moneroNodes);
  f.state.wallet = { ...f.state.wallet, bitcoin: fundedWallet };
  f.state.maker = { ...f.state.maker, quotes: makerQuote };
  f.execute.mockImplementation(async (sent) => {
    if (sent.cmd !== "start_swap") return;
    f.state.swaps = {
      ...f.state.swaps,
      startFlows: { ...f.state.swaps.startFlows, ...flows },
    };
  });
  return f;
}

it("adds the extension's addresses, maker and verified origin after the answer", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  requestStart(f.serve());

  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));
  expect(f.heldNow()?.maker).toEqual({
    label: MAKER.label,
    peerId: PEER,
  });
  expect(f.focus).toHaveBeenCalled();
  expect(f.execute).not.toHaveBeenCalled();

  f.swapAddresses.mockReturnValue({
    monero_receive_address: "edited-monero",
    bitcoin_refund_address: "edited-refund",
  });
  confirmWebsiteStart(f.heldNow()!.id);

  await vi.waitFor(() =>
    expect(f.execute).toHaveBeenCalledWith({
      cmd: "start_swap",
      args: {
        maker: [MAKER.address],
        btc_sats: 10_000,
        monero_receive_address: "edited-monero",
        bitcoin_refund_address: "edited-refund",
        monero_nodes: ["https://configured-node.test"],
        website_origin: "https://orange.test",
      },
    }),
  );
  await vi.waitFor(() => expect(f.heldNow()).toBeNull());
});

it("refuses a start without a Monero node before it asks the person", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") }, []);
  const site = f.serve();
  requestStart(site);
  await vi.waitFor(() =>
    expect(rejection(site, "start")).toMatchObject({
      error:
        "Add a Monero node in the settings of the Eigenwallet extension, then try again.",
      kind: SwapSetupErrorKind.NoMoneroNode,
    }),
  );
  expect(f.heldNow()).toBeNull();
  expect(f.focus).not.toHaveBeenCalled();
  expect(f.execute).not.toHaveBeenCalled();
});

it("records the started swap for its website and then shows it", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  const site = f.serve(true);
  const other = f.serve(false, "https://other.test");
  requestStart(site);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));
  confirmWebsiteStart(f.heldNow()!.id);

  await vi.waitFor(() =>
    expect(site.messages).toContainEqual({
      type: "done",
      id: "start",
      command: "start_swap",
    }),
  );
  expect(f.record).toHaveBeenCalledWith("swap", "https://orange.test", true);
  expect(Object.keys(site.snapshots().at(-1)!.swaps.startFlows)).toEqual([
    "flow",
  ]);
  f.publish();
  await Promise.resolve();
  expect(other.snapshots().at(-1)!.swaps.startFlows).toEqual({});
});

it("reports a failed write of the record without failing the start", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  const failure = new Error("disk full");
  f.record.mockRejectedValueOnce(failure);
  const site = f.serve();
  requestStart(site);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));
  confirmWebsiteStart(f.heldNow()!.id);
  await vi.waitFor(() =>
    expect(f.reportFailure).toHaveBeenCalledWith(
      "https://orange.test",
      failure,
    ),
  );
  expect(rejection(site, "start")).toBeUndefined();
});

it.each([
  ["no", {}],
  [
    "two",
    { first: startFlow("first", "one"), second: startFlow("second", "two") },
  ],
])(
  "fails a start for which the engine reports %s new swaps",
  async (_n, flows) => {
    const f = startFixture(flows);
    const site = f.serve();
    requestStart(site);
    await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));
    confirmWebsiteStart(f.heldNow()!.id);
    await vi.waitFor(() => expect(rejection(site, "start")).toBeDefined());
    expect(f.record).not.toHaveBeenCalled();
  },
);

it("does not treat a wallet without a known balance as funded", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  f.state.wallet = { ...f.state.wallet, bitcoin: null };
  requestStart(f.serve());
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));

  confirmWebsiteStart(f.heldNow()!.id);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("checking"));
  expect(f.execute).not.toHaveBeenCalled();

  f.state.wallet = { ...f.state.wallet, bitcoin: fundedWallet };
  f.publish();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalled());
});

const holding = (balance: number, giveable: number) =>
  ({
    confirmed_sats: balance,
    pending_sats: 0,
    max_giveable_sats: giveable,
    max_giveable_fee_sats: balance - giveable,
  }) as WalletState["bitcoin"];

it("starts a swap of 0.003 BTC from a wallet that holds 0.003 BTC", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  f.state.maker = {
    ...f.state.maker,
    quotes: { [PEER]: { ...makerQuote[PEER], max_quantity: 1_000_000 } },
  };
  f.fee.sats = 17_895;
  f.state.wallet = { ...f.state.wallet, bitcoin: holding(300_000, 282_000) };
  command(f.serve(), "start", {
    cmd: "start_swap",
    args: { entered_sats: 300_000 },
  });
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));

  confirmWebsiteStart(f.heldNow()!.id);
  await vi.waitFor(() =>
    expect(f.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.objectContaining({ btc_sats: 282_000 }),
      }),
    ),
  );
});

it("checks the maker's range with the lock that the start sends", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  f.state.maker = {
    ...f.state.maker,
    quotes: {
      [PEER]: { ...makerQuote[PEER], min_quantity: 10_000, max_quantity: 282_000 },
    },
  };
  f.fee.sats = 17_895;
  f.state.wallet = { ...f.state.wallet, bitcoin: holding(300_000, 282_000) };
  command(f.serve(), "start", {
    cmd: "start_swap",
    args: { entered_sats: 300_000 },
  });
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));

  confirmWebsiteStart(f.heldNow()!.id);
  await vi.waitFor(() =>
    expect(f.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.objectContaining({ btc_sats: 282_000 }),
      }),
    ),
  );
});

it("asks for a deposit while the wallet holds less than the entered total", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  f.state.wallet = { ...f.state.wallet, bitcoin: holding(10_900, 9_400) };
  requestStart(f.serve());
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));

  confirmWebsiteStart(f.heldNow()!.id);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("deposit"));
  expect(f.execute).not.toHaveBeenCalled();
});

it("keeps the deposit step while the lock the wallet can give is below the maker's minimum", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  f.state.maker = {
    ...f.state.maker,
    quotes: { [PEER]: { ...makerQuote[PEER], min_quantity: 9_800 } },
  };
  f.state.wallet = { ...f.state.wallet, bitcoin: holding(11_000, 9_500) };
  requestStart(f.serve());
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));

  confirmWebsiteStart(f.heldNow()!.id);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("deposit"));
  expect(f.execute).not.toHaveBeenCalled();
});

function newStatus(f: ReturnType<typeof fixture>, status: WalletState["bitcoin"]) {
  f.state.wallet = { ...f.state.wallet, bitcoin: status };
  f.websites.dispatch(
    engineEvent({ channelName: "BitcoinWalletStatus", event: status! }),
  );
  f.publish();
}

it("waits for address confirmation before estimating again after Back", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  f.state.wallet = { ...f.state.wallet, bitcoin: holding(10_900, 9_400) };
  requestStart(f.serve());
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));
  const id = f.heldNow()!.id;
  confirmWebsiteStart(id);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("deposit"));

  backWebsiteStart(id);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));
  newStatus(f, holding(11_000, 10_000));
  const { Entered } = BitcoinLockEstimatePurpose;
  const lock = f.websites.getState().bitcoinLock;
  expect(lock.bitcoinLockEstimateStatus[Entered].type).toBe("idle");
  expect(f.execute).not.toHaveBeenCalled();

  confirmWebsiteStart(id);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalledTimes(1));
});

it("ends a waiting deposit when the next fee estimate fails", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  f.state.wallet = { ...f.state.wallet, bitcoin: holding(10_900, 9_400) };
  const site = f.serve();
  requestStart(site);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));
  confirmWebsiteStart(f.heldNow()!.id);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("deposit"));

  f.fee.fails = true;
  newStatus(f, holding(10_950, 9_450));
  await vi.waitFor(() =>
    expect(rejection(site, "start")).toMatchObject({
      error: PRIVATE_ENGINE_ERROR,
    }),
  );
  expect(f.heldNow()).toBeNull();
  expect(f.execute).not.toHaveBeenCalled();
});

it("ends a waiting deposit when the next estimate leaves the maker's range", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  f.state.wallet = { ...f.state.wallet, bitcoin: holding(10_900, 9_400) };
  const site = f.serve();
  requestStart(site);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));
  confirmWebsiteStart(f.heldNow()!.id);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("deposit"));

  f.fee.sats = 10_500;
  newStatus(f, holding(10_950, 9_450));
  await vi.waitFor(() =>
    expect(rejection(site, "start")).toMatchObject({
      kind: SwapSetupErrorKind.AmountNotAccepted,
    }),
  );
  expect(f.execute).not.toHaveBeenCalled();
});

it("keeps a deposit wait while the maker's quote is missing", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  f.state.wallet = { ...f.state.wallet, bitcoin: holding(10_900, 9_400) };
  const site = f.serve();
  requestStart(site);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));
  confirmWebsiteStart(f.heldNow()!.id);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("deposit"));

  f.state.maker = { ...f.state.maker, quotes: {} };
  newStatus(f, holding(11_000, 10_000));
  await new Promise((resolve) => setTimeout(resolve));
  expect(rejection(site, "start")).toBeUndefined();
  expect(f.heldNow()?.step).toBe("deposit");
  expect(f.execute).not.toHaveBeenCalled();

  f.state.maker = { ...f.state.maker, quotes: makerQuote };
  f.publish();
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalled());
});

it("does not take the failure of another total's estimate as its own", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  f.state.wallet = { ...f.state.wallet, bitcoin: holding(10_900, 9_400) };
  const site = f.serve();
  requestStart(site);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));
  confirmWebsiteStart(f.heldNow()!.id);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("deposit"));

  f.fee.waits = true;
  const Entered = BitcoinLockEstimatePurpose.Entered;
  f.websites.dispatch(
    bitcoinLockEstimateWanted({
      purpose: Entered,
      input: { type: "Entered", content: { entered_sats: 50_000 } },
    }),
  );
  f.publish();
  f.fee.waits = false;
  f.websites.dispatch(
    bitcoinLockEstimateRequested({ purpose: Entered, request_id: "form" }),
  );
  f.publish();
  f.websites.dispatch(
    bitcoinLockEstimateFailed({
      purpose: Entered,
      request_id: "form",
      error: "no rate",
    }),
  );
  f.publish();

  await new Promise((resolve) => setTimeout(resolve));
  expect(rejection(site, "start")).toBeUndefined();
  expect(f.heldNow()?.step).toBe("deposit");

  newStatus(f, holding(11_000, 10_000));
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalled());
});

it("refuses a start whose fee estimate failed", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  f.fee.fails = true;
  const site = f.serve();
  requestStart(site);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));

  confirmWebsiteStart(f.heldNow()!.id);
  await vi.waitFor(() =>
    expect(rejection(site, "start")).toMatchObject({
      error: PRIVATE_ENGINE_ERROR,
    }),
  );
  expect(f.execute).not.toHaveBeenCalled();
});

it("asks for a new estimate when a website starts the same total again", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  f.fee.fails = true;
  const site = f.serve();
  requestStart(site);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));
  confirmWebsiteStart(f.heldNow()!.id);
  await vi.waitFor(() => expect(rejection(site, "start")).toBeDefined());

  f.fee.fails = false;
  command(site, "again", { cmd: "start_swap", args: { entered_sats: 11_000 } });
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));
  confirmWebsiteStart(f.heldNow()!.id);
  await vi.waitFor(() => expect(f.execute).toHaveBeenCalled());
});

const flowAt = (swapId: string, step: object): BrowserStartFlow =>
  ({
    swap_id: swapId,
    request: { flow_id: `flow-${swapId}`, step, answered: false },
    settled: false,
  }) as never;

const approve = (swapId: string, answer: boolean | null) => ({
  type: "Approve",
  content: { details: { swap_id: swapId }, answer },
});

const BUSY = {
  error:
    "The wallet extension is holding another swap. Finish or close it in the extension, then try again.",
  kind: SwapSetupErrorKind.WalletBusy,
};

it.each([
  [
    "at Starting",
    flowAt("first", { type: "Starting", content: { swap_id: "first" } }),
  ],
  ["at its offer", flowAt("first", approve("first", null))],
  ["accepted, before Run", flowAt("first", approve("first", true))],
])(
  "refuses a start at once while another setup runs %s",
  async (_step, flow) => {
    const f = startFixture({ flow: startFlow("flow", "swap") });
    f.state.swaps = { ...f.state.swaps, startFlows: { first: flow } };
    const site = f.serve(false, "https://other.test");
    requestStart(site);
    await vi.waitFor(() =>
      expect(rejection(site, "start")).toMatchObject(BUSY),
    );
    expect(f.heldNow()).toBeNull();
    expect(f.focus).not.toHaveBeenCalled();
    expect(f.execute).not.toHaveBeenCalled();
  },
);

it("refuses a start at once while a setup runs whose first step has not come", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  f.state.setupSite = { origin: "https://orange.test", privateWindow: false };
  const site = f.serve(false, "https://other.test");
  requestStart(site);
  await vi.waitFor(() => expect(rejection(site, "start")).toMatchObject(BUSY));
  expect(f.focus).not.toHaveBeenCalled();
});

it("refuses a site's second start while its own start is held", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  const site = f.serve();
  requestStart(site);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));
  const id = f.heldNow()!.id;
  command(site, "retry", { cmd: "start_swap", args: { entered_sats: 11_000 } });
  await vi.waitFor(() => expect(rejection(site, "retry")).toMatchObject(BUSY));
  expect(f.heldNow()?.id).toBe(id);
});

it("holds a second start while the first swap runs after its lock", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  f.state.swaps = {
    ...f.state.swaps,
    startFlows: {
      first: {
        ...flowAt("first", { type: "Run", content: { swap_id: "first" } }),
        settled: true,
      },
    },
  };
  requestStart(f.serve());
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));
});

it("holds a start once the other setup ended", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  f.state.swaps = {
    ...f.state.swaps,
    startFlows: { first: flowAt("first", approve("first", null)) },
  };
  f.state.setupSite = { origin: "https://orange.test", privateWindow: false };
  const site = f.serve(false, "https://other.test");
  requestStart(site);
  await vi.waitFor(() => expect(rejection(site, "start")).toMatchObject(BUSY));

  f.state.swaps = { ...f.state.swaps, startFlows: {} };
  f.state.setupSite = null;
  command(site, "again", { cmd: "start_swap", args: { entered_sats: 11_000 } });
  await vi.waitFor(() =>
    expect(f.heldNow()?.origin).toBe("https://other.test"),
  );
});

it("holds a start after the engine stopped, as before, and does not call it busy", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  f.state.swaps = {
    ...f.state.swaps,
    startFlows: { first: flowAt("first", approve("first", null)) },
  };
  f.state.engine = {
    ...f.state.engine,
    lifecycle: { phase: "dead", death: {} as never, wasReady: true },
  };
  const site = f.serve();
  requestStart(site);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));
  expect(rejection(site, "start")).toBeUndefined();
});

it("ends a held start when its widget disconnects", async () => {
  const f = startFixture({ flow: startFlow("flow", "swap") });
  const site = f.serve();
  requestStart(site);
  await vi.waitFor(() => expect(f.heldNow()?.step).toBe("details"));
  site.close();
  await vi.waitFor(() => expect(f.heldNow()).toBeNull());
  expect(f.execute).not.toHaveBeenCalled();
});

it("tells the widget a private command failure only by its kind", async () => {
  const f = fixture();
  const site = f.serve();
  const error = new EngineCommandError(
    "Node https://user:secret@node.test/provider-token failed",
    SwapSetupErrorKind.InvalidAddress,
  );
  f.execute.mockRejectedValueOnce(error);
  sync(site, "private-error");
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
});

it("omits a private-window origin from retained error reports", async () => {
  const f = fixture();
  const site = f.serve(true);
  command(site, "private-window-error", { cmd: "get_seed_phrase" });
  await vi.waitFor(() =>
    expect(f.reportFailure).toHaveBeenCalledWith(null, expect.any(Error)),
  );
});

function withCaptcha(f: ReturnType<typeof fixture>, requestId: string) {
  f.state.captcha = {
    ...f.state.captcha,
    captchaChallenges: [
      {
        request_id: requestId,
        site_key: "key",
        timeout_secs: 120,
        required: true,
        received_at_ms: Date.now(),
      },
    ],
  } as never;
  f.publish();
}

it("gives a late widget the waiting CAPTCHA, takes its token, and drops it on settlement", async () => {
  const f = fixture();
  withCaptcha(f, "late");
  const site = f.serve();
  const delivered = captchaRequest(site, "late");
  expect(delivered).toMatchObject({
    requestId: "late",
    siteKey: "key",
    submitted: false,
    error: null,
  });
  site.receive({
    type: "captcha-result",
    result: { nonce: delivered!.nonce, kind: "token", token: "widget-token" },
  });
  await vi.waitFor(() =>
    expect(f.execute).toHaveBeenCalledWith({
      cmd: "resolve_captcha",
      args: { request_id: "late", token: "widget-token" },
    }),
  );
  await vi.waitFor(() =>
    expect(captchaRequest(site, "late")).toMatchObject({ submitted: true }),
  );
  f.state.captcha = { ...f.state.captcha, captchaChallenges: [] } as never;
  f.publish();
  await vi.waitFor(() =>
    expect(site.messages).toContainEqual({
      type: "captcha-dismiss",
      nonce: delivered!.nonce,
    }),
  );
});

it("takes a cancelled CAPTCHA as an answer without a token", async () => {
  const f = fixture();
  withCaptcha(f, "cancel");
  const site = f.serve();
  const delivered = captchaRequest(site, "cancel");
  site.receive({
    type: "captcha-result",
    result: { nonce: delivered!.nonce, kind: "cancel" },
  });
  await vi.waitFor(() =>
    expect(f.execute).toHaveBeenCalledWith({
      cmd: "resolve_captcha",
      args: { request_id: "cancel", token: undefined },
    }),
  );
  f.state.captcha = { ...f.state.captcha, captchaChallenges: [] } as never;
  f.publish();
});

it("ignores a CAPTCHA answer with a bad token or an unknown nonce", async () => {
  const f = fixture();
  withCaptcha(f, "late");
  const site = f.serve();
  const delivered = captchaRequest(site, "late");
  site.receive({
    type: "captcha-result",
    result: { nonce: "not-the-nonce", kind: "token", token: "t" },
  });
  site.receive({
    type: "captcha-result",
    result: { nonce: delivered!.nonce, kind: "token", token: "" },
  });
  await Promise.resolve();
  expect(f.execute).not.toHaveBeenCalled();
  expect(site.port.disconnect).not.toHaveBeenCalled();
});

it("sends a widget's height to the content script of its page", () => {
  const f = fixture();
  f.serve().receive({ type: "resize", height: 512.5 });
  expect(f.sendMessage).toHaveBeenCalledWith(
    7,
    { type: WIDGET_HEIGHT, widget: "a".repeat(32), height: 512.5 },
    { frameId: 0 },
  );
});

it("tells the content script of its page that a widget works once it listens", () => {
  const f = fixture();
  const site = f.open();
  expect(f.sendMessage).not.toHaveBeenCalled();
  site.receive({ type: "listen" });
  expect(f.sendMessage).toHaveBeenCalledOnce();
  expect(f.sendMessage).toHaveBeenCalledWith(
    7,
    { type: WIDGET_READY, widget: "a".repeat(32) },
    { frameId: 0 },
  );
});

it("opens the wallet when the widget asks", () => {
  const f = fixture();
  f.serve().receive({ type: "open-wallet" });
  expect(f.openWallet).toHaveBeenCalledOnce();
});

it("shows a swap in the extension tab only for the swap site that started it", () => {
  const f = fixture();
  f.recorded.set("orange-swap", "https://orange.test");
  f.recorded.set("lemon-swap", "https://lemon.test");
  const site = f.serve();
  site.receive({ type: "open-swap", swap_id: "orange-swap" });
  expect(f.openSwap).toHaveBeenCalledOnce();
  expect(f.openSwap).toHaveBeenCalledWith("orange-swap");
  expect(site.port.disconnect).not.toHaveBeenCalled();

  site.receive({ type: "open-swap", swap_id: "lemon-swap" });
  expect(site.port.disconnect).toHaveBeenCalled();
  expect(f.openSwap).toHaveBeenCalledOnce();
});

it("closes the port on an open-swap without a swap ID", () => {
  const f = fixture();
  const site = f.serve();
  site.receive({ type: "open-swap" });
  expect(site.port.disconnect).toHaveBeenCalled();
  expect(f.openSwap).not.toHaveBeenCalled();
});

const verifyStates = (site: Site) =>
  site.messages
    .filter((message) => message.type === "verify")
    .map((message) => message.active);
const settle = () => new Promise((resolve) => setTimeout(resolve));

it("shows the popup what the page's tag gave, and tells the widget while that popup is open", async () => {
  const f = fixture();
  const routes = [MAKER.address, `/dns4/maker-2.test/tcp/443/wss/p2p/${PEER}`];
  const site = f.serve(false, "https://orange.test", {
    ...MAKER,
    addresses: routes,
  });
  site.receive({ type: "verify-widget" });
  expect(f.verifyWidget).toHaveBeenCalledWith(
    {
      origin: "https://orange.test",
      network: "testnet",
      maker: {
        label: MAKER.label,
        address: MAKER.address,
        peerId: PEER,
        routes,
        quoteUrl: MAKER.quoteUrl,
      },
    },
    false,
    { opened: expect.any(Function), closed: expect.any(Function) },
  );
  expect(verifyStates(site)).toEqual([]);
  const popup = f.verifyWidget.mock.calls[0][2];
  popup.opened();
  expect(verifyStates(site)).toEqual([true]);
  popup.closed();
  popup.closed();
  expect(verifyStates(site)).toEqual([true, false]);
});

it("ends a widget's verification only when its popup is gone, and starts the next one when its popup is open", () => {
  const f = fixture();
  const first = f.serve();
  const second = f.serve(false, "https://lemon.test", OTHER_MAKER);
  first.receive({ type: "verify-widget" });
  f.verifyWidget.mock.calls[0][2].opened();
  second.receive({ type: "verify-widget" });
  expect(verifyStates(first)).toEqual([true]);
  f.verifyWidget.mock.calls[0][2].closed();
  expect(verifyStates(first)).toEqual([true, false]);
  expect(verifyStates(second)).toEqual([]);
  f.verifyWidget.mock.calls[1][2].opened();
  expect(verifyStates(second)).toEqual([true]);
  f.verifyWidget.mock.calls[1][2].closed();
  expect(verifyStates(second)).toEqual([true, false]);
});

async function realPopups() {
  const f = fixture();
  const removed: ((windowId: number) => void)[] = [];
  let next = 21;
  const windows = {
    create: vi.fn(async () => ({ id: next++, width: 400 })),
    getLastFocused: vi.fn(async () => ({ left: 0, top: 0, width: 1000 })),
    update: vi.fn(async () => ({})),
    remove: vi.fn(async (_id: number) => {}),
    onRemoved: { addListener: (fn: (id: number) => void) => removed.push(fn) },
  };
  vi.stubGlobal("browser", {
    tabs: {
      sendMessage: f.sendMessage,
      query: async () => [],
      onUpdated: { addListener: () => {} },
      onRemoved: { addListener: () => {} },
    },
    runtime: {
      id: "moksha",
      getURL: (path: string) => `moz-extension://wallet/${path}`,
      getManifest: () => ({ permissions: [] }),
      onMessage: { addListener: () => {} },
      onConnect: { addListener: () => {} },
    },
    windows,
    browserAction: { onClicked: { addListener: () => {} } },
    storage: {
      local: { get: async () => ({}), set: async () => {} },
      session: { get: async () => ({}), set: async () => {} },
    },
    scripting: { getRegisteredContentScripts: async () => [] },
    permissions: {
      getAll: async () => ({ origins: [] }),
      onRemoved: { addListener: () => {} },
    },
  });
  vi.resetModules();
  const background = await import("../firefox/background");
  background.installBackground({
    standardOrigins: [],
    defaultOrigins: [],
    installOrigins: [],
    network: "testnet",
    development: false,
    grantLoopback: false,
    widgets: new Promise(() => {}),
    reportFailure: async () => {},
  });
  f.verifyWidget.mockImplementation((widget, privateWindow, popup) =>
    background.openVerifyWidget(
      { ...widget, wallet: null },
      privateWindow,
      popup,
    ),
  );
  const close = (id: number) => removed.forEach((fn) => fn(id));
  return { f, windows, close };
}

it("keeps a widget verified while its popup stays open because the next one could not replace it", async () => {
  const { f, windows, close } = await realPopups();
  const first = f.serve();
  const second = f.serve(false, "https://lemon.test", OTHER_MAKER);
  first.receive({ type: "verify-widget" });
  await vi.waitFor(() => expect(verifyStates(first)).toEqual([true]));

  windows.remove.mockRejectedValueOnce(new Error("Busy"));
  second.receive({ type: "verify-widget" });
  await vi.waitFor(() =>
    expect(f.reportFailure).toHaveBeenCalledWith(
      "https://lemon.test",
      new Error("Busy"),
    ),
  );
  expect(verifyStates(first)).toEqual([true]);
  expect(verifyStates(second)).toEqual([]);

  close(21);
  expect(verifyStates(first)).toEqual([true, false]);
  expect(verifyStates(second)).toEqual([]);
});

it.each([
  ["cannot remove it", false, true, [true], []],
  ["disconnects and cannot remove it", true, true, [true], []],
  ["replaces it", false, false, [true, false], [true]],
])(
  "shows the first widget as verified while its popup opens late, and a second request that waits %s",
  async (_name, disconnect, busy, firstStates, secondStates) => {
    const { f, windows, close } = await realPopups();
    let created!: () => void;
    windows.create.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          created = () => resolve({ id: 31, width: 400 });
        }),
    );
    const first = f.serve();
    const second = f.serve(false, "https://lemon.test", OTHER_MAKER);
    first.receive({ type: "verify-widget" });
    second.receive({ type: "verify-widget" });
    if (disconnect) second.close();
    if (busy) windows.remove.mockRejectedValueOnce(new Error("Busy"));
    await vi.waitFor(() => expect(windows.create).toHaveBeenCalledOnce());

    created();
    await vi.waitFor(() => expect(windows.remove).toHaveBeenCalledWith(31));
    await settle();
    expect(verifyStates(first)).toEqual(firstStates);
    expect(verifyStates(second)).toEqual(secondStates);
    if (busy)
      expect(f.reportFailure).toHaveBeenCalledWith(
        "https://lemon.test",
        new Error("Busy"),
      );
    close(busy ? 31 : 21);
    expect(verifyStates(first)).toEqual([true, false]);
    expect(verifyStates(second)).toEqual(busy ? [] : [...secondStates, false]);
  },
);

it("ends the first widget's verification when its popup is removed, and then starts the next one", async () => {
  const { f, windows, close } = await realPopups();
  const first = f.serve();
  const second = f.serve(false, "https://lemon.test", OTHER_MAKER);
  first.receive({ type: "verify-widget" });
  await vi.waitFor(() => expect(verifyStates(first)).toEqual([true]));

  let removal!: () => void;
  windows.remove.mockImplementationOnce(
    () => new Promise<void>((resolve) => (removal = resolve)),
  );
  second.receive({ type: "verify-widget" });
  await vi.waitFor(() => expect(windows.remove).toHaveBeenCalledWith(21));
  await settle();
  expect(verifyStates(first)).toEqual([true]);
  expect(verifyStates(second)).toEqual([]);

  removal();
  await vi.waitFor(() => expect(verifyStates(second)).toEqual([true]));
  expect(verifyStates(first)).toEqual([true, false]);
  close(22);
  expect(verifyStates(second)).toEqual([true, false]);
});

it("tells a disconnected widget nothing about its popup", () => {
  const f = fixture();
  const site = f.serve();
  site.receive({ type: "verify-widget" });
  f.verifyWidget.mock.calls[0][2].opened();
  site.close();
  f.verifyWidget.mock.calls[0][2].closed();
  expect(verifyStates(site)).toEqual([true]);
  const next = f.serve(false, "https://lemon.test");
  next.receive({ type: "verify-widget" });
  f.verifyWidget.mock.calls[1][2].opened();
  expect(verifyStates(site)).toEqual([true]);
  expect(verifyStates(next)).toEqual([true]);
});

it("does not show a popup as open when it closed while it opened, or failed to open", async () => {
  const f = fixture();
  const site = f.serve();
  f.verifyWidget.mockImplementationOnce(
    async (_widget, _privateWindow, popup) => popup.closed(),
  );
  site.receive({ type: "verify-widget" });
  await settle();
  expect(verifyStates(site)).toEqual([]);

  const failure = new Error("Firefox opened a popup without an id");
  f.verifyWidget.mockRejectedValueOnce(failure);
  site.receive({ type: "verify-widget" });
  await settle();
  expect(verifyStates(site)).toEqual([]);
  expect(f.reportFailure).toHaveBeenCalledWith("https://orange.test", failure);
});

it.each([
  ["an unknown message type", { type: "authorize" }],
  ["a second handshake", { type: "hello", nonce: "a".repeat(32) }],
  [
    "an oversized message",
    { type: "command", id: "big", command: "x".repeat(WIDGET_MESSAGE_LIMIT) },
  ],
  ["a height that is not a number", { type: "resize", height: "tall" }],
  ["an infinite height", { type: "resize", height: Infinity }],
  [
    "a command without an ID",
    { type: "command", command: { cmd: "sync_wallet" } },
  ],
])("closes the port on %s", async (_name, message) => {
  const f = fixture();
  const site = f.serve();
  site.receive(message);
  expect(site.port.disconnect).toHaveBeenCalled();
  sync(site, "after");
  await Promise.resolve();
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.sendMessage).not.toHaveBeenCalledWith(
    7,
    expect.objectContaining({ type: WIDGET_HEIGHT }),
    { frameId: 0 },
  );
});

it("tells the content script when it closed a widget, and whether a new frame can work", () => {
  const f = fixture();
  const closedNotices = () =>
    f.sendMessage.mock.calls.filter(
      (call) =>
        (call as unknown[])[1] !== undefined &&
        ((call as unknown[])[1] as { type: string }).type ===
          WIDGET_PORT_CLOSED,
    );
  f.serve().close();
  expect(closedNotices()).toEqual([]);

  f.serve().receive({ type: "authorize" });
  expect(closedNotices()).toEqual([
    [
      7,
      { type: WIDGET_PORT_CLOSED, retry: true, widget: "a".repeat(32) },
      { frameId: 0 },
    ],
  ]);

  f.serve();
  f.host.closeSites({ origin: "https://orange.test" });
  expect(closedNotices()).toEqual([
    [
      7,
      { type: WIDGET_PORT_CLOSED, retry: true, widget: "a".repeat(32) },
      { frameId: 0 },
    ],
    [
      7,
      { type: WIDGET_PORT_CLOSED, retry: false, widget: "a".repeat(32) },
      { frameId: 0 },
    ],
  ]);
});

it("closes the port on a repeated command ID", async () => {
  const f = fixture();
  let finish!: () => void;
  f.execute.mockReturnValueOnce(
    new Promise<undefined>((resolve) => {
      finish = () => resolve(undefined);
    }),
  );
  const site = f.serve();
  sync(site, "same");
  sync(site, "same");
  expect(site.port.disconnect).toHaveBeenCalled();
  finish();
});

it("gives a widget a new wallet token for each wallet that opens, and nothing that names it", async () => {
  const f = fixture();
  const site = f.serve();
  const open = async (fingerprint: string) => {
    f.state.wallet = {
      ...f.state.wallet,
      wallet: {
        fingerprint,
        address: `${fingerprint}-address`,
        network: "testnet",
        peer_id: `${fingerprint}-peer`,
      },
      bitcoin: {
        ...fundedWallet!,
        chain_height: 1,
        address: `${fingerprint}-deposit`,
      },
    };
    const before = site.snapshots().length;
    f.publish();
    await vi.waitFor(() => expect(site.snapshots()).toHaveLength(before + 1));
    return site.snapshots().at(-1)!.wallet.wallet;
  };
  expect(site.snapshots()[0].wallet.wallet).toBeNull();
  const first = await open("wallet-a");
  const second = await open("wallet-b");
  const reopened = await open("wallet-a");
  expect(first).toEqual(expect.any(String));
  expect(new Set([first, second, reopened]).size).toBe(3);

  f.state.engine = { ...f.state.engine, lifecycle: { phase: "ready" } };
  f.publish();
  await vi.waitFor(() => expect(site.snapshots()).toHaveLength(5));
  expect(site.snapshots().at(-1)!.wallet.wallet).toBe(reopened);

  const text = JSON.stringify(site.messages);
  for (const secret of ["wallet-a", "wallet-b"])
    expect(text).not.toContain(secret);
});

it("gives two widgets of one website different tokens of the same wallet", async () => {
  const f = fixture();
  const first = f.serve();
  const second = f.serve();
  f.state.wallet = {
    ...f.state.wallet,
    wallet: {
      fingerprint: "wallet-a",
      address: "wallet-a-address",
      network: "testnet",
      peer_id: "wallet-a-peer",
    },
  };
  f.publish();
  await vi.waitFor(() => {
    expect(first.snapshots()).toHaveLength(2);
    expect(second.snapshots()).toHaveLength(2);
  });
  const token = (site: Site) => site.snapshots().at(-1)!.wallet.wallet;
  expect(token(first)).toEqual(expect.any(String));
  expect(token(second)).toEqual(expect.any(String));
  expect(token(first)).not.toBe(token(second));
});

it("gives a widget a new Bitcoin revision for each status, also with the same amounts", async () => {
  const f = fixture();
  const site = f.serve();
  const report = async (status: WalletState["bitcoin"]) => {
    f.state.wallet = { ...f.state.wallet, bitcoin: status };
    const before = site.snapshots().length;
    f.publish();
    await vi.waitFor(() => expect(site.snapshots()).toHaveLength(before + 1));
    return site.snapshots().at(-1)!.wallet.bitcoin;
  };
  const first = await report({ ...fundedWallet! });
  const second = await report({ ...fundedWallet! });
  expect(first).toEqual({
    revision: 1,
    max_giveable_sats: fundedWallet!.max_giveable_sats,
    max_giveable_fee_sats: fundedWallet!.max_giveable_fee_sats,
  });
  expect(second).toEqual({ ...first, revision: 2 });

  f.state.engine = { ...f.state.engine, lifecycle: { phase: "ready" } };
  f.publish();
  await vi.waitFor(() => expect(site.snapshots()).toHaveLength(4));
  expect(site.snapshots().at(-1)!.wallet.bitcoin).toEqual(second);
});

it("gives a widget only the answers to its own estimates", async () => {
  const f = fixture();
  const mine = f.serve();
  const other = f.serve(false, "https://other.test");
  const estimate = (query_id: string) => ({
    channelName: "BitcoinLockAmountEstimate",
    event: {
      query_id,
      purpose: "Entered",
      entered_sats: 3,
      lock_sats: 2,
      fee_sats: 1,
    },
  });
  f.execute.mockImplementationOnce(async () => {
    f.emit(estimate("mine"));
    f.emit(estimate("wallet-tab"));
  });
  command(mine, "estimate", {
    cmd: "estimate_bitcoin_lock",
    args: {
      query_id: "mine",
      purpose: "Entered",
      input: { type: "Entered", content: { entered_sats: 3 } },
    },
  });
  await vi.waitFor(() =>
    expect(mine.messages).toContainEqual({
      type: "done",
      id: "estimate",
      command: "estimate_bitcoin_lock",
    }),
  );
  f.emit(estimate("mine"));
  expect(mine.events()).toEqual([estimate("mine")]);
  expect(other.events()).toEqual([]);
});

it("gives a widget only the subscription and the connection of its own maker", () => {
  const f = fixture();
  const mine = f.serve();
  const other = f.serve(false, "https://other.test", OTHER_MAKER);
  const subscribed = (maker: string, peer_id: string) => ({
    channelName: "MakerSubscribed",
    event: { maker, peer_id },
  });
  const connected = (peer_id: string) => ({
    channelName: "PeerConnection",
    event: { peer_id, change: { type: "Connection", content: "Connected" } },
  });
  f.emit(subscribed(OTHER_MAKER.address, OTHER_PEER));
  f.emit(connected(OTHER_PEER));
  f.emit(subscribed(MAKER.address, PEER));
  f.emit(connected(PEER));
  f.emit({ channelName: "QuotesProgress", event: { peers: [] } });
  expect(mine.events()).toEqual([
    subscribed(MAKER.address, PEER),
    connected(PEER),
  ]);
  expect(other.events()).toEqual([
    subscribed(OTHER_MAKER.address, OTHER_PEER),
    connected(OTHER_PEER),
  ]);
});

it("gives a widget only its own maker's quote", () => {
  const f = fixture();
  f.state.maker = {
    ...f.state.maker,
    quotes: makerQuote,
    nextRedialAttemptAtMs: { [PEER]: 1, [OTHER_PEER]: 2 },
  };
  const other = f.serve(false, "https://other.test", OTHER_MAKER);
  expect(other.snapshots()[0].maker).toEqual({
    quotes: {},
    nextRedialAttemptAtMs: { [OTHER_PEER]: 2 },
  });
});

import SwapDetailsDialog from "@/features/past-swaps/SwapDetailsDialog";
// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Dialog, DialogTitle } from "@mui/material";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  SwapDriverKind,
  SwapSetupErrorKind,
  WalletOperationKind,
} from "gui-shared/models";
import { SnackbarProvider } from "notistack";
import {
  p2pReducer,
  ratesReducer,
  rpcReducer,
  settingsReducer,
} from "gui-shared/store";
import { engineDeathReceived, engineSlice } from "@/state/engineSlice";
import {
  connectedWebsitesChanged,
  websiteStartChanged,
  websitesSlice,
  type WebsitesState,
} from "@/state/websitesSlice";
import { captchaSlice } from "@/state/captchaSlice";
import { walletReady, walletSlice } from "@/state/walletSlice";
import { swapCardsSlice } from "@/state/swapCardsSlice";
import { swapsSlice } from "@/state/swapsSlice";
import engineQueriesReducer from "@/state/engineQueriesSlice";
import { SWAP_SETUP_ERROR_COPY } from "@/protocol/swapSetupErrors";
import ExtensionHome from "./ExtensionHome";
import { ExtensionActivity } from "@/extension/home/ExtensionActivity";
import { PromptWindow } from "@/extension/prompt/promptWindowViews";
import { useEngine } from "@/engine-client/useEngine";
import { browserSettingsSlice } from "@/state/browserSettingsSlice";
import { openWaitingStep } from "@/engine-client/engine";
import { engineEvent } from "@/protocol/engineEvent";
import { historySlice } from "@/state/historySlice";
vi.stubEnv("VITE_SITE_URL", "https://demo-mainnet.eigenwallet.org/");

vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("@/engine-client/engine", () => ({
  sendCommand: vi.fn(async () => {}),
  cancelSwap: vi.fn(async () => {}),
  requestAutoResume: vi.fn(),
  requestSwapDrivers: vi.fn(),
  refreshResumableSwaps: vi.fn(),
  openWaitingStep: vi.fn(async () => {}),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sites = [];
  sendMessage.mockClear();
  vi.mocked(openWaitingStep).mockClear();
  vi.stubGlobal("browser", {
    extension: { inIncognitoContext: false },
    storage: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
    runtime: {
      sendMessage,
      connect: () => ({
        onMessage: {
          addListener: (listener: () => void) => queueMicrotask(listener),
        },
        onDisconnect: { addListener: vi.fn() },
        disconnect: vi.fn(),
      }),
    },
  });
  vi.stubEnv("VITE_SITE_URL", "https://demo-mainnet.eigenwallet.org/");
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(20, 20, 300, 60),
  );
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function walletStore(websites?: WebsitesState) {
  const store = configureStore({
    reducer: {
      engine: engineSlice.reducer,
      websites: websitesSlice.reducer,
      captcha: captchaSlice.reducer,
      history: historySlice.reducer,
      wallet: walletSlice.reducer,
      browserSettings: browserSettingsSlice.reducer,
      swaps: swapsSlice.reducer,
      swapCards: swapCardsSlice.reducer,
      engineQueries: engineQueriesReducer,
      rpc: () => ({ state: { approvalRequests: {} } }),
    },
    preloadedState: websites === undefined ? undefined : { websites },
  });
  store.dispatch(
    walletReady({
      fingerprint: "test-wallet",
      address: "test-address",
      network: "testnet",
      peer_id: "test-peer",
    }),
  );
  return store;
}

const BUILT_IN = "https://demo-mainnet.eigenwallet.org";
const PEER = "12D3KooWGxRNSCR5bfpoBARLJJRqpqzYeFZdrP8mmrsEZwEQy4nV";
const kestrel = { label: "MyExchange", peerId: PEER };
const harbor = { label: "Harbor", peerId: "12D3KooWHarbor0000000000" };

let sites: object[] = [];
const sendMessage = vi.fn(async (message: { type: string }) =>
  message.type === "moksha-list-sites" ? sites : { ok: true },
);

const site = (origin: string, extra: object = {}) => ({
  origin,
  enabled: true,
  privateWindow: false,
  standard: false,
  unreachedTabs: 0,
  ...extra,
});

function siteRows() {
  return Object.fromEntries(
    [...container.querySelectorAll('[data-testid="swap-site-row"]')].map(
      (row) => {
        const cells = [...row.querySelectorAll("td")];
        const button = row.querySelector<HTMLButtonElement>(
          '[data-testid="swap-site-action"]',
        )!;
        return [
          row.querySelector('[data-testid="swap-site-host"]')!.textContent,
          {
            site: cells[0].textContent,
            status: cells[1].textContent,
            shown: shownText(cells[1]),
            button: button.textContent,
            disabled: button.getAttribute("aria-disabled") === "true",
            tip: reasonOf(button),
            element: button,
          },
        ];
      },
    ),
  );
}

function shownText(element: Element): string {
  const hidden = (node: Node | null): boolean => {
    for (let at = node?.parentElement; at; at = at.parentElement) {
      const style = getComputedStyle(at);
      if (style.position === "absolute" && style.width === "1px") return true;
      if (at === element) return false;
    }
    return false;
  };
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    if (!hidden(node)) text += node.textContent;
  return text;
}

function reasonOf(button: HTMLElement): string | null {
  const id = button.getAttribute("aria-describedby");
  return id === null ? null : document.getElementById(id)!.textContent;
}

const renderTab = async (
  store: ReturnType<typeof walletStore>,
  swaps: ReactNode = null,
) => {
  await act(async () =>
    root.render(
      <Provider store={store}>
        <ExtensionHome swaps={swaps} setup={null} />
      </Provider>,
    ),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

it("shows each enabled site with its state, its maker while connected, and its button", async () => {
  sites = [
    site(BUILT_IN, { standard: true }),
    site("https://closed.test"),
    site("https://reload.test", { unreachedTabs: 2 }),
    site("https://private.test", { privateWindow: true }),
    site("https://off.test", { enabled: false }),
  ];
  const store = walletStore();
  store.dispatch(
    connectedWebsitesChanged([
      { origin: BUILT_IN, privateWindow: false, makers: [kestrel] },
      {
        origin: "https://private.test",
        privateWindow: true,
        makers: [kestrel, harbor],
      },
    ]),
  );
  await renderTab(store);
  expect(container.textContent).toContain(
    "Go to one of these pages to start a swap.",
  );
  const add = container.querySelector<HTMLAnchorElement>(
    'th [data-testid="swap-sites-add"]',
  );
  expect(add?.textContent).toBe("Add a site");
  expect(add?.getAttribute("href")).toBe("#settings/sites");
  const rows = siteRows();
  expect(Object.keys(rows)).toEqual([
    "demo-mainnet.eigenwallet.org",
    "closed.test",
    "reload.test",
    "private.test",
  ]);
  expect(rows["demo-mainnet.eigenwallet.org"]).toMatchObject({
    site: "demo-mainnet.eigenwallet.org",
    status: `Connected. Maker MyExchange, peer ID ${PEER}`,
    shown: "Connected",
    button: "Swap",
    disabled: false,
  });
  const builtIn = container.querySelector('[data-testid="swap-site-row"]')!;
  expect(builtIn.querySelector("td [title]")?.getAttribute("title")).toBe(
    BUILT_IN,
  );
  expect(
    builtIn
      .querySelector('[data-testid="swap-site-state"]')
      ?.getAttribute("title"),
  ).toBe(`Maker MyExchange, peer ID ${PEER}`);
  expect(builtIn.querySelectorAll("td:nth-child(2) button")).toHaveLength(0);
  expect(
    [...container.querySelectorAll("th")].map((th) => shownText(th)),
  ).toEqual(["Site", "", "Add a site"]);
  expect(
    [...container.querySelectorAll("th")].map((th) => th.textContent),
  ).toEqual(["Site", "Status", "ActionAdd a site"]);
  expect(rows["closed.test"]).toMatchObject({
    site: "closed.test",
    status: "Not open",
    button: "Open site",
  });
  expect(rows["reload.test"]).toMatchObject({
    status:
      "Reload needed: Reload the 2 open tabs of this site to show the swap form.",
    shown: "Reload needed",
    button: "Go to tab",
  });
  expect(rows["private.test"]).toMatchObject({
    site: "private.testPrivate window",
    status: "Connected. Several makers",
    shown: "Connected",
  });

  for (const [host, privateWindow] of [
    ["demo-mainnet.eigenwallet.org", false],
    ["closed.test", false],
    ["reload.test", false],
    ["private.test", true],
  ] as const) {
    await act(async () => rows[host].element.click());
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: "moksha-open-site",
      origin: `https://${host}`,
      privateWindow,
    });
  }
  expect(openWaitingStep).not.toHaveBeenCalled();
});

it("opens a site once for a double click on its button", async () => {
  sites = [site(BUILT_IN, { standard: true })];
  await renderTab(walletStore());
  const button = siteRows()["demo-mainnet.eigenwallet.org"].element;
  await act(async () => {
    button.click();
    button.click();
  });
  expect(
    sendMessage.mock.calls.filter(([message]) => message.type === "moksha-open-site"),
  ).toHaveLength(1);
});

it("shows the site whose swap sets up, without its amount, and finishes it in the popup", async () => {
  sites = [site(BUILT_IN, { standard: true }), site("https://other.test")];
  const store = walletStore();
  store.dispatch(
    connectedWebsitesChanged([
      { origin: BUILT_IN, privateWindow: false, makers: [kestrel] },
    ]),
  );
  store.dispatch(
    websiteStartChanged({
      id: "start-1",
      origin: BUILT_IN,
      privateWindow: false,
      maker: kestrel,
      enteredSats: 1_000_000,
      step: "details",
    }),
  );
  await renderTab(store);
  const rows = siteRows();
  const setup = rows["demo-mainnet.eigenwallet.org"];
  expect(setup.status).toBe("Setting up a swap...");
  const dots = container.querySelector(
    '[data-testid="swap-site-setup-dots"]',
  )!;
  expect(dots.getAttribute("aria-hidden")).toBe("true");
  expect(
    container.querySelector('[data-testid="swap-site-state"] [role="progressbar"]'),
  ).toBeNull();
  expect(container.textContent).not.toContain("0.01");
  expect(setup).toMatchObject({ button: "Finish in popup", disabled: false });
  expect(setup.element.className).toContain("MuiButton-contained");
  expect(rows["other.test"]).toMatchObject({
    disabled: true,
    tip: "Finish the swap setup in the popup first",
  });

  await act(async () => setup.element.click());
  expect(openWaitingStep).toHaveBeenCalledOnce();
  expect(sendMessage).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "moksha-open-site" }),
  );

  expect(container.querySelector('th [data-testid="swap-sites-add"]')).not.toBeNull();
});

it("turns every site button off while the engine is stopped", async () => {
  sites = [site(BUILT_IN, { standard: true }), site("https://other.test")];
  const store = walletStore();
  store.dispatch(
    connectedWebsitesChanged([
      { origin: BUILT_IN, privateWindow: false, makers: [kestrel] },
    ]),
  );
  store.dispatch(engineDeathReceived({ reason: "RuntimeError: unreachable" }));
  await renderTab(store);
  for (const row of Object.values(siteRows()))
    expect(row).toMatchObject({ disabled: true, tip: "The engine stopped" });
});

const historyLoaded = (store: ReturnType<typeof walletStore>, swaps: number) =>
  act(async () => {
    store.dispatch(
      engineEvent({
        channelName: "PastSwaps",
        event: {
          offset: 0,
          swaps: Array.from({ length: swaps }, (_, index) => ({
            swap_id: `past-${index}`,
          })),
        },
      } as never),
    );
  });

const firstSwap = () => container.querySelector('[data-testid="first-swap"]');
const currentStep = () =>
  container
    .querySelector('[data-testid="first-swap"] [aria-current="step"]')
    ?.getAttribute("data-testid");
const finishStep = () =>
  container.querySelector<HTMLButtonElement>(
    '[data-testid="first-swap-finish"]',
  );

it("shows the first swap's steps over the sites while History is empty, with the current step marked", async () => {
  sites = [site(BUILT_IN, { standard: true })];
  const store = walletStore();
  await renderTab(store);
  expect(firstSwap()).toBeNull();
  await historyLoaded(store, 0);
  expect(firstSwap()?.textContent).toContain("Your first swap");
  expect(firstSwap()?.textContent).toContain("Press “Open site” below.");
  const table = container.querySelector("table")!;
  expect(
    firstSwap()!.compareDocumentPosition(table) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(currentStep()).toBe("first-swap-step-1");
  expect(finishStep()).toBeNull();
  const [row] = Object.values(siteRows());
  expect(row.element.className).toContain("MuiButton-contained");

  await act(async () => {
    store.dispatch(
      connectedWebsitesChanged([
        { origin: BUILT_IN, privateWindow: false, makers: [kestrel] },
      ]),
    );
  });
  expect(currentStep()).toBe("first-swap-step-2");
  expect(finishStep()).toBeNull();
});

it("gives the first swap's last step the way back to the popup while the swap sets up", async () => {
  sites = [site(BUILT_IN, { standard: true })];
  const store = walletStore();
  store.dispatch(
    websiteStartChanged({
      id: "start-1",
      origin: BUILT_IN,
      privateWindow: false,
      maker: kestrel,
      enteredSats: 1_000,
      step: "details",
    }),
  );
  await renderTab(store);
  await historyLoaded(store, 0);
  expect(currentStep()).toBe("first-swap-step-3");
  const finish = finishStep()!;
  expect(finish.textContent).toBe("Finish in popup");
  expect(finish.getAttribute("aria-disabled")).toBeNull();
  await act(async () => finish.click());
  expect(openWaitingStep).toHaveBeenCalledOnce();

  await act(async () => {
    store.dispatch(
      engineEvent({
        channelName: "SwapStart",
        event: {
          flow_id: "flow",
          step: { type: "Starting", content: { swap_id: "swap" } },
          answered: false,
        },
      }),
    );
    store.dispatch(websiteStartChanged(null));
  });
  expect(currentStep()).toBe("first-swap-step-3");
  expect(finishStep()).not.toBeNull();
  await act(async () => {
    store.dispatch(engineDeathReceived({ reason: "RuntimeError: unreachable" }));
  });
  expect(finishStep()?.getAttribute("aria-disabled")).toBe("true");
});

it("keeps the setup's row and its way back to the popup after the website's start is answered", async () => {
  sites = [site(BUILT_IN, { standard: true }), site("https://other.test")];
  const store = walletStore({
    start: null,
    connected: [{ origin: BUILT_IN, privateWindow: false, makers: [kestrel] }],
    setupSite: { origin: BUILT_IN, privateWindow: false },
  });
  store.dispatch(
    engineEvent({
      channelName: "SwapStart",
      event: {
        flow_id: "flow",
        step: { type: "Starting", content: { swap_id: "swap" } },
        answered: false,
      },
    }),
  );
  await renderTab(store);
  const rows = siteRows();
  expect(rows["demo-mainnet.eigenwallet.org"]).toMatchObject({
    status: "Setting up a swap...",
    button: "Finish in popup",
    disabled: false,
  });
  expect(rows["other.test"]).toMatchObject({
    disabled: true,
    tip: "Finish the swap setup in the popup first",
  });
  expect(container.querySelector('th [data-testid="swap-sites-add"]')).not.toBeNull();
  await act(async () => rows["demo-mainnet.eigenwallet.org"].element.click());
  expect(openWaitingStep).toHaveBeenCalledOnce();
});

it("gives a setup whose site the wallet does not know a row of its own", async () => {
  sites = [site(BUILT_IN, { standard: true })];
  const store = walletStore();
  const flow = (step: object) =>
    store.dispatch(
      engineEvent({
        channelName: "SwapStart",
        event: { flow_id: "flow", step, answered: false },
      } as never),
    );
  flow({ type: "Starting", content: { swap_id: "swap" } });
  await renderTab(store);
  let rows = siteRows();
  expect(Object.keys(rows)).toEqual(["Swap setup", "demo-mainnet.eigenwallet.org"]);
  expect(rows["Swap setup"]).toMatchObject({
    shown: "Setting up a swap...",
    button: "Finish in popup",
    disabled: false,
  });
  expect(rows["demo-mainnet.eigenwallet.org"]).toMatchObject({
    disabled: true,
    tip: "Finish the swap setup in the popup first",
  });
  await act(async () => rows["Swap setup"].element.click());
  expect(openWaitingStep).toHaveBeenCalledOnce();

  await act(async () => {
    flow({
      type: "Approve",
      content: {
        details: { swap_id: "swap" },
        context: { website_origin: "https://asker.test" },
        expiration_ts: 0,
        answer: undefined,
      },
    });
  });
  rows = siteRows();
  expect(Object.keys(rows)).toEqual(["asker.test", "demo-mainnet.eigenwallet.org"]);
  expect(rows["asker.test"]).toMatchObject({ button: "Finish in popup" });
});

it("puts the setup's site at the top when the list has no row for it", async () => {
  sites = [
    site(BUILT_IN, { standard: true }),
    site("https://off.test", { enabled: false }),
  ];
  const store = walletStore();
  store.dispatch(
    websiteStartChanged({
      id: "start-1",
      origin: "https://off.test",
      privateWindow: false,
      maker: kestrel,
      enteredSats: 1_000,
      step: "deposit",
    }),
  );
  await renderTab(store);
  const rows = siteRows();
  expect(Object.keys(rows)).toEqual([
    "off.test",
    "demo-mainnet.eigenwallet.org",
  ]);
  expect(rows["off.test"]).toMatchObject({
    status: "Setting up a swap...",
    button: "Finish in popup",
    disabled: false,
  });
  expect(container.querySelector('th [data-testid="swap-sites-add"]')).not.toBeNull();
});

it("turns the way back to the popup off only when the engine stopped", async () => {
  sites = [site(BUILT_IN, { standard: true })];
  const store = walletStore();
  store.dispatch(
    websiteStartChanged({
      id: "start-1",
      origin: BUILT_IN,
      privateWindow: false,
      maker: kestrel,
      enteredSats: 1_000,
      step: "details",
    }),
  );
  store.dispatch(engineDeathReceived({ reason: "RuntimeError: unreachable" }));
  await renderTab(store);
  expect(siteRows()["demo-mainnet.eigenwallet.org"]).toMatchObject({
    button: "Finish in popup",
    disabled: true,
    tip: "The engine stopped",
  });
});

it("names no maker for a connected site whose tabs name none, and several for two", async () => {
  sites = [site(BUILT_IN, { standard: true }), site("https://two.test")];
  const store = walletStore();
  store.dispatch(
    connectedWebsitesChanged([
      { origin: BUILT_IN, privateWindow: false, makers: [] },
      {
        origin: "https://two.test",
        privateWindow: false,
        makers: [kestrel, harbor],
      },
    ]),
  );
  await renderTab(store);
  const rows = siteRows();
  expect(rows["demo-mainnet.eigenwallet.org"]).toMatchObject({
    status: "Connected",
    shown: "Connected",
  });
  expect(rows["two.test"]).toMatchObject({
    status: "Connected. Several makers",
    shown: "Connected",
  });
});

it("starts the tab with the sites when History has swaps and none is on the tab", async () => {
  sites = [site(BUILT_IN, { standard: true })];
  const store = walletStore();
  await renderTab(store, <div data-testid="swaps-content" />);
  await historyLoaded(store, 1);
  expect(firstSwap()).toBeNull();
  expect(container.textContent).not.toContain("Your swaps");
  expect(container.querySelector("h2")?.textContent).toBe("Swap sites");
});

it("puts the swaps above the sites, with a heading only while there is one", async () => {
  sites = [site(BUILT_IN, { standard: true })];
  const store = walletStore();
  await renderTab(store, <div data-testid="swaps-content" />);
  await historyLoaded(store, 1);
  const swaps = container.querySelector('[data-testid="swaps-content"]')!;
  const table = container.querySelector("table")!;
  expect(
    swaps.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(container.textContent).not.toContain("Your swaps");
  expect(
    container.querySelector('[data-testid="extension-dashboard"]'),
  ).not.toBeNull();

  await act(async () => {
    store.dispatch(
      websiteStartChanged({
        id: "start-1",
        origin: BUILT_IN,
        privateWindow: false,
        maker: kestrel,
        enteredSats: 1_000,
        step: "details",
      }),
    );
  });
  expect(container.textContent).not.toContain("Your swaps");
  expect(
    container.querySelector('[data-testid="extension-dashboard"]'),
  ).toBeNull();

  await act(async () => {
    store.dispatch(
      engineEvent({
        channelName: "SwapDriverTransition",
        event: {
          swap_id: "running-swap",
          kind: SwapDriverKind.Start,
          flow_id: null,
          transition: { type: "Running" },
        },
      } as never),
    );
  });
  const headings = [...container.querySelectorAll("h2")].map(
    (h2) => h2.textContent,
  );
  expect(headings.indexOf("Your swaps")).toBeGreaterThanOrEqual(0);
  expect(headings.indexOf("Your swaps")).toBeLessThan(
    headings.indexOf("Swap sites"),
  );
});

it("shows no sites without an open wallet", async () => {
  sites = [site(BUILT_IN, { standard: true })];
  const store = walletStore();
  store.dispatch(
    engineEvent({
      channelName: "WalletSetup",
      event: {
        request_id: "choose",
        step: { type: "ChooseSeed", content: { wallets: [] } },
        answered: false,
      },
    }),
  );
  await renderTab(store);
  expect(container.querySelector("table")).toBeNull();
  expect(container.textContent).not.toContain("Swap sites");
});

const renderHome = (
  store: ReturnType<typeof walletStore>,
  swaps: ReactNode,
  dialogPurpose?: string,
) =>
  act(async () =>
    root.render(
      <Provider store={store}>
        <ExtensionHome swaps={swaps} setup={null} />
        {dialogPurpose && (
          <Dialog open data-dialog-purpose={dialogPurpose}>
            <DialogTitle>{dialogPurpose}</DialogTitle>
          </Dialog>
        )}
      </Provider>,
    ),
  );

const receiveCaptcha = (store: ReturnType<typeof walletStore>) =>
  store.dispatch(
    engineEvent({
      channelName: "CaptchaChallenge",
      event: {
        request_id: "pending",
        site_key: "key",
        required: true,
        other_methods_running: false,
        timeout_secs: 120,
      },
    }),
  );

it.each<[string, (store: ReturnType<typeof walletStore>) => Promise<void>]>([
  [
    "background wallet sync",
    async (store) => {
      await renderHome(store, null);
      await act(async () =>
        store.dispatch(
          engineEvent({
            channelName: "WalletOperationStarted",
            event: { operation: WalletOperationKind.Sync },
          }),
        ),
      );
      expect(container.textContent).toContain("Swap sites");
    },
  ],
  [
    "the read-only swap details dialog",
    async (store) => {
      await renderHome(
        store,
        <SwapDetailsDialog
          swapId="details"
          details={{
            makerAddress: null,
            btcAmount: null,
            xmrAmount: null,
            btcLockFee: null,
            cancelTimelock: null,
            punishTimelock: null,
          }}
        />,
      );
      await act(async () =>
        container
          .querySelector<HTMLButtonElement>(
            '[data-testid="swap-details-open-details"]',
          )!
          .click(),
      );
      expect(
        document.querySelector('[data-testid="swap-details-dialog-details"]'),
      ).not.toBeNull();
    },
  ],
  [
    "a CAPTCHA dialog",
    async (store) => {
      receiveCaptcha(store);
      await renderHome(store, null, "captcha");
    },
  ],
  [
    "an approval dialog",
    async (store) => {
      receiveCaptcha(store);
      await renderHome(store, null, "approval");
    },
  ],
])("keeps the dashboard behind %s", async (_, interrupt) => {
  await interrupt(walletStore());
  expect(
    container.querySelector('[data-testid="extension-dashboard"]'),
  ).not.toBeNull();
});

function stoppedSetupStore() {
  const store = configureStore({
    reducer: {
      engine: engineSlice.reducer,
      websites: websitesSlice.reducer,
      captcha: captchaSlice.reducer,
      history: historySlice.reducer,
      wallet: walletSlice.reducer,
      browserSettings: browserSettingsSlice.reducer,
      swaps: swapsSlice.reducer,
      swapCards: swapCardsSlice.reducer,
      engineQueries: engineQueriesReducer,
      rpc: rpcReducer,
      rates: ratesReducer,
      settings: settingsReducer,
      p2p: p2pReducer,
    },
  });
  store.dispatch(
    walletReady({
      fingerprint: "test-wallet",
      address: "test-address",
      network: "testnet",
      peer_id: "test-peer",
    }),
  );
  store.dispatch(
    engineEvent({
      channelName: "SwapStart",
      event: {
        flow_id: "stopped-flow",
        step: { type: "Starting", content: { swap_id: "stopped-swap" } },
        answered: false,
      },
    }),
  );
  store.dispatch(
    engineEvent({
      channelName: "SwapDriverTransition",
      event: {
        swap_id: "stopped-swap",
        kind: SwapDriverKind.Start,
        flow_id: "stopped-flow",
        transition: {
          type: "Failed",
          content: { error: "no maker", kind: SwapSetupErrorKind.WalletBusy },
        },
      },
    }),
  );
  return store;
}

it("shows a stopped setup's dialog over the Swap tab, and its frame only in the popup", async () => {
  const store = stoppedSetupStore();
  function Activity() {
    return <ExtensionActivity engine={useEngine()} />;
  }
  await act(async () =>
    root.render(
      <Provider store={store}>
        <SnackbarProvider>
          <ExtensionHome swaps={<Activity />} setup={null} />
        </SnackbarProvider>
      </Provider>,
    ),
  );
  expect(
    document.querySelector('[data-testid="swap-setup-failure-dialog"]'),
  ).not.toBeNull();
  const frame = () =>
    container.querySelector('[data-testid="swap-setup-stopped-stopped-swap"]');
  expect(frame()).toBeNull();
  expect(
    container.querySelector('[data-testid="extension-dashboard"]'),
  ).toBeNull();
  expect(container.textContent).not.toContain("Your swaps");

  function Popup() {
    return <PromptWindow engine={useEngine()} />;
  }
  await act(async () =>
    root.render(
      <Provider store={store}>
        <SnackbarProvider>
          <Popup />
        </SnackbarProvider>
      </Provider>,
    ),
  );
  const copy = SWAP_SETUP_ERROR_COPY[SwapSetupErrorKind.WalletBusy];
  expect(frame()?.textContent).toContain("Swap offer");
  expect(frame()?.textContent).not.toContain(copy.title);
  expect(frame()?.textContent).not.toContain(copy.body);
});

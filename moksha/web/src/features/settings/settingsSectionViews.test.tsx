// @vitest-environment jsdom
import { act, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTheme } from "@mui/material";
import {
  BitcoinNetwork,
  SwapDriverKind,
  SwapDriverPhase,
  SyncStartupTargetState,
} from "gui-shared/models";
import {
  browserSettingsSlice,
  moneroNodeSuggestionsLoaded,
  setEsploraUrl,
  setOnChainBackup,
  setSyncServers,
  walletSetupSent,
} from "@/state/browserSettingsSlice";
import { walletReady } from "@/state/walletSlice";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";
import { walletSyncSlice } from "@/state/walletSyncSlice";
import { historySlice } from "@/state/historySlice";
import { swapsSlice } from "@/state/swapsSlice";
import engineQueriesReducer from "@/state/engineQueriesSlice";
import { engineEvent } from "@/protocol/engineEvent";
import defaultMoneroNodes from "../../../../default-monero-nodes.json";
import {
  BitcoinNodeSettings,
  MoneroNodeSettings,
  SwapSettings,
  SyncServerSettings,
} from "./settingsSectionViews";

vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fetchMock = vi.fn(() => new Promise(() => {}));
  vi.stubGlobal("fetch", fetchMock);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function makeStore() {
  return configureStore({
    reducer: {
      browserSettings: browserSettingsSlice.reducer,
      walletSync: walletSyncSlice.reducer,
      history: historySlice.reducer,
      swaps: swapsSlice.reducer,
      engineQueries: engineQueriesReducer,
    },
  });
}

async function show(Section: ComponentType, store = makeStore()) {
  await act(async () =>
    root.render(
      <Provider store={store}>
        <Section />
      </Provider>,
    ),
  );
  return store;
}

const item = (testId: string) =>
  container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const all = (testId: string) => [
  ...container.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`),
];
const rowUrls = (testId: string) =>
  all(`${testId}-row-url`).map((url) => url.textContent);

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      value,
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const rgb = (hex: string) =>
  `rgb(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;

async function click(element: HTMLElement | null) {
  await act(async () => element!.click());
}

it.each<[string, ComponentType, string[], string[]]>([
  [
    "Bitcoin nodes",
    BitcoinNodeSettings,
    ["Bitcoin Esplora nodes"],
    ["esplora-url", "esplora-url-add"],
  ],
  [
    "Monero nodes",
    MoneroNodeSettings,
    ["Monero daemons"],
    ["xmr-node", "xmr-node-add"],
  ],
  [
    "Sync servers",
    SyncServerSettings,
    ["Sync servers"],
    ["sync-server-urls", "sync-server-urls-add"],
  ],
  [
    "Swap",
    SwapSettings,
    ["Monero lock confirmations", "On-chain backup"],
    ["monero-lock-confirmations", "on-chain-backup"],
  ],
])(
  "the %s tab shows its settings with their fields",
  async (_, Section, titles, fields) => {
    await show(Section);
    expect(
      [...container.querySelectorAll("section h2")].map(
        (title) => title.textContent,
      ),
    ).toEqual(titles);
    for (const field of fields) expect(item(field)).not.toBeNull();
  },
);

describe("a node list", () => {
  it("shows one row per URL with its probe's answer", async () => {
    vi.useFakeTimers();
    const store = makeStore();
    store.dispatch(
      browserSettingsSlice.actions.setEsploraUrl(
        "https://up.example\nhttps://down.example\nhttps://slow.example",
      ),
    );
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("https://up.example")) return new Response("905112");
      if (url.startsWith("https://down.example"))
        return new Response("", { status: 503 });
      return new Promise(() => {});
    });
    await show(BitcoinNodeSettings, store);
    expect(rowUrls("esplora-url")).toEqual([
      "https://up.example",
      "https://down.example",
      "https://slow.example",
    ]);
    expect(all("esplora-url-row").map((row) => row.textContent)).toEqual([
      "https://up.exampleChecking…",
      "https://down.exampleChecking…",
      "https://slow.exampleChecking…",
    ]);
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(all("esplora-url-row").map((row) => row.textContent)).toEqual([
      "https://up.examplereachable",
      "https://down.exampleNot reachable: HTTP 503",
      "https://slow.exampleChecking…",
    ]);
    expect(container.querySelector("section h2")?.parentElement?.textContent).toBe(
      "Bitcoin Esplora nodes1 of 3 reachable…",
    );
  });

  it("adds a URL at the end and removes one by its button", async () => {
    const store = makeStore();
    store.dispatch(moneroNodeSuggestionsLoaded(defaultMoneroNodes));
    await show(MoneroNodeSettings, store);
    const before = rowUrls("xmr-node");
    const input = item("xmr-node") as HTMLInputElement;
    expect(input.getAttribute("list")).toBe("xmr-nodes");
    expect(container.querySelector("datalist#xmr-nodes option")).not.toBeNull();

    await type(input, "  http://127.0.0.1:18089 ");
    await act(async () =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      ),
    );
    expect(rowUrls("xmr-node")).toEqual([...before, "http://127.0.0.1:18089"]);
    expect(input.value).toBe("");

    const removeFirst = container.querySelector<HTMLElement>(
      `[aria-label="Remove ${before[0]}"]`,
    );
    await click(removeFirst);
    expect(rowUrls("xmr-node")).toEqual([
      ...before.slice(1),
      "http://127.0.0.1:18089",
    ]);
  });

  it("moves the focus of a removed row to the next row, the previous one, then the field", async () => {
    const store = makeStore();
    store.dispatch(setEsploraUrl("https://a.example\nhttps://b.example"));
    await show(BitcoinNodeSettings, store);
    const remove = (url: string) =>
      container.querySelector<HTMLElement>(`[aria-label="Remove ${url}"]`);
    await act(async () => remove("https://a.example")!.focus());
    await click(remove("https://a.example"));
    expect(document.activeElement).toBe(remove("https://b.example"));

    await act(async () => {
      store.dispatch(setEsploraUrl("https://a.example\nhttps://b.example"));
    });
    await act(async () => remove("https://b.example")!.focus());
    await click(remove("https://b.example"));
    expect(document.activeElement).toBe(remove("https://a.example"));

    await click(remove("https://a.example"));
    expect(document.activeElement).toBe(item("esplora-url"));
  });

  it.each([
    ["", "Enter an address that starts with http:// or https://"],
    ["node.example:18089", "Enter an address that starts with http:// or https://"],
    ["ftp://node.example", "Enter an address that starts with http:// or https://"],
  ])("refuses %j", async (url, error) => {
    await show(BitcoinNodeSettings);
    const before = rowUrls("esplora-url");
    await type(item("esplora-url") as HTMLInputElement, url);
    await click(item("esplora-url-add"));
    expect(rowUrls("esplora-url")).toEqual(before);
    expect(container.textContent).toContain(error);
    await type(item("esplora-url") as HTMLInputElement, "h");
    expect(container.textContent).not.toContain(error);
  });

  it.each([
    ["the same text", "https://a.example/api"],
    ["another spelling", " https://A.example:443/api "],
  ])("refuses a URL that is in the list already, as %s", async (_, url) => {
    const store = makeStore();
    store.dispatch(setEsploraUrl("https://a.example/api"));
    await show(BitcoinNodeSettings, store);
    await type(item("esplora-url") as HTMLInputElement, url);
    await click(item("esplora-url-add"));
    expect(rowUrls("esplora-url")).toEqual(["https://a.example/api"]);
    const error = container.querySelector('[role="alert"]');
    expect(error?.textContent).toBe("This URL is already in the list");
  });

  it("refuses the host without its slash when the host with it is in the list", async () => {
    const store = makeStore();
    store.dispatch(setEsploraUrl("https://a.example/"));
    await show(BitcoinNodeSettings, store);
    await type(item("esplora-url") as HTMLInputElement, "https://a.example");
    await click(item("esplora-url-add"));
    expect(rowUrls("esplora-url")).toEqual(["https://a.example/"]);
  });

  it("asks every URL again with Test all", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async () => new Response("905112"));
    await show(BitcoinNodeSettings);
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    const urls = rowUrls("esplora-url");
    expect(fetchMock).toHaveBeenCalledTimes(urls.length);
    await click(item("esplora-url-test-all"));
    expect(fetchMock).toHaveBeenCalledTimes(urls.length * 2);
  });
});

it("announces the result of Test all once every URL answered", async () => {
  vi.useFakeTimers();
  const store = makeStore();
  store.dispatch(setEsploraUrl("https://up.example\nhttps://down.example"));
  fetchMock.mockImplementation(async (url: string) =>
    url.startsWith("https://up.example")
      ? new Response("905112")
      : new Response("", { status: 503 }),
  );
  await show(BitcoinNodeSettings, store);
  await act(async () => vi.advanceTimersByTimeAsync(1_000));
  const status = container.querySelector('[role="status"]');
  expect(status?.textContent).toBe("");
  await click(item("esplora-url-test-all"));
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(status?.textContent).toBe("1 of 2 reachable");

  fetchMock.mockImplementation(async () => new Response("905112"));
  await act(async () => vi.advanceTimersByTimeAsync(61_000));
  expect(container.textContent).toContain("2 of 2 reachable");
  expect(status?.textContent).toBe("1 of 2 reachable");

  await click(item("esplora-url-test-all"));
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(status?.textContent).toBe("2 of 2 reachable");
});

it("says nothing after Test all with no URLs", async () => {
  const store = makeStore();
  store.dispatch(setEsploraUrl(""));
  await show(BitcoinNodeSettings, store);
  expect(rowUrls("esplora-url")).toEqual([]);
  await click(item("esplora-url-test-all"));
  expect(container.querySelector('[role="status"]')?.textContent).toBe("");
});

describe("Reset", () => {
  it("restores only its own setting and is off at the default", async () => {
    const store = makeStore();
    store.dispatch(setOnChainBackup(false));
    await show(SwapSettings, store);
    const backup = item("settings-reset-onChainBackup") as HTMLButtonElement;
    const confirmations = item(
      "settings-reset-moneroLockConfirmations",
    ) as HTMLButtonElement;
    const off = (button: HTMLElement) =>
      button.getAttribute("aria-disabled") === "true";
    expect(backup.getAttribute("aria-label")).toBe("Reset On-chain backup");
    expect(confirmations.getAttribute("aria-label")).toBe(
      "Reset Monero lock confirmations",
    );
    expect(off(backup)).toBe(false);
    expect(off(confirmations)).toBe(true);
    const reason = document.getElementById(
      confirmations.getAttribute("aria-describedby")!,
    );
    expect(reason?.textContent).toBe("Already the default");
    await act(async () => backup.focus());
    await click(backup);
    expect(store.getState().browserSettings.onChainBackup).toBe(true);
    expect(off(backup)).toBe(true);
    expect(document.activeElement).toBe(
      container.querySelector('[data-testid="on-chain-backup"] input'),
    );
  });

  it("restores the node list to its default URLs and focuses its field", async () => {
    await show(BitcoinNodeSettings);
    const defaults = rowUrls("esplora-url");
    const reset = item("settings-reset-esploraUrl") as HTMLButtonElement;
    expect(reset.getAttribute("aria-label")).toBe("Reset Bitcoin Esplora nodes");
    expect(reset.getAttribute("aria-disabled")).toBe("true");
    await click(item("esplora-url-remove"));
    expect(reset.getAttribute("aria-disabled")).toBeNull();
    await click(reset);
    expect(rowUrls("esplora-url")).toEqual(defaults);
    expect(document.activeElement).toBe(item("esplora-url"));
  });

  it("focuses the select after the reset of the lock confirmations", async () => {
    const store = makeStore();
    store.dispatch(browserSettingsSlice.actions.setMoneroLockConfirmations(10));
    await show(SwapSettings, store);
    await click(item("settings-reset-moneroLockConfirmations"));
    expect(document.activeElement?.getAttribute("role")).toBe("combobox");
  });
});

describe("settings that apply after a restart", () => {
  it.each<[string, ComponentType, number]>([
    ["Bitcoin nodes", BitcoinNodeSettings, 1],
    ["Sync servers", SyncServerSettings, 1],
    ["Swap", SwapSettings, 2],
  ])("end the help of %s with the way to the Engine tab", async (_, Section, links) => {
    await show(Section);
    const restart = all("settings-restart-link");
    expect(restart).toHaveLength(links);
    for (const link of restart) {
      expect(link.textContent).toBe("Restart on the Engine tab");
      expect(link.getAttribute("href")).toBe("#settings/engine");
    }
  });

  function setUpStore(esploraUrls: string[]) {
    const store = makeStore();
    store.dispatch(
      walletSetupSent({
        esplora_urls: esploraUrls,
        sync_servers: [],
        network: BitcoinNetwork.Testnet,
        monero_double_spend_safe_confirmations: 5,
        enable_apollo: true,
      }),
    );
    store.dispatch(
      walletReady({
        fingerprint: "7f3a91c2",
        address: "bcrt1qreceive",
        network: "testnet",
        peer_id: "peer",
      }),
    );
    return store;
  }

  it("marks a setting that changed after the engine got it", async () => {
    const store = setUpStore(
      makeStore().getState().browserSettings.endpoints[BUILD_NETWORK].esploraUrl.split(
        "\n",
      ),
    );
    await show(SwapSettings, store);
    expect(container.textContent).not.toContain("Restart to apply");
    await act(async () => store.dispatch(setOnChainBackup(false)));
    expect(container.textContent).toContain("OffRestart to apply");
    await act(async () => store.dispatch(setOnChainBackup(true)));
    expect(container.textContent).not.toContain("Restart to apply");
  });

  it("marks changed Bitcoin nodes, which the engine reads at wallet setup", async () => {
    const store = setUpStore(["https://a.example"]);
    store.dispatch(setEsploraUrl("https://a.example"));
    await show(BitcoinNodeSettings, store);
    expect(container.textContent).not.toContain("Restart to apply");
    await act(async () =>
      store.dispatch(setEsploraUrl("https://a.example\nhttps://b.example")),
    );
    expect(container.textContent).toContain("Restart to apply");
  });

  it("marks nothing while no setup opened a wallet", async () => {
    const store = makeStore();
    store.dispatch(
      walletSetupSent({
        esplora_urls: [],
        sync_servers: [],
        network: BitcoinNetwork.Testnet,
        monero_double_spend_safe_confirmations: 5,
        enable_apollo: true,
      }),
    );
    await show(BitcoinNodeSettings, store);
    expect(container.textContent).not.toContain("Restart to apply");
  });

  it("says per sync server whether it has every change", async () => {
    const store = makeStore();
    store.dispatch(setSyncServers("https://sync.example\nhttps://other.example"));
    await show(SyncServerSettings, store);
    expect(all("sync-server-urls-row").map((row) => row.textContent)).toEqual([
      "https://sync.exampleNot synced",
      "https://other.exampleNot synced",
    ]);
    expect(item("sync-server-urls-test-all")).toBeNull();
  });

  it("shows a sync server that waits only for its whitelist as normal before the first swap", async () => {
    const store = makeStore();
    store.dispatch(setSyncServers("https://sync.example"));
    store.dispatch(
      engineEvent({
        channelName: "SyncSummary",
        event: {
          type: "Configured",
          content: {
            servers: [
              {
                server_id: "waiting",
                url: "https://sync.example",
                health: { type: "Healthy", content: { confirmed_at_ms: 1 } },
                quota_exceeded: false,
                whitelist_pending: true,
                startup: SyncStartupTargetState.Missing,
              },
            ],
            startup: {
              confirmed_targets: 0,
              configured_targets: 1,
              missing_targets: 1,
              unconfirmed_targets: 0,
            },
            rows: [],
          },
        },
      }),
    );
    await show(SyncServerSettings, store);
    const row = () => item("sync-server-urls-row")!;
    expect(row().textContent).toBe("https://sync.exampleNot synced");

    await act(async () => {
      store.dispatch(engineEvent({ channelName: "ResumableSwaps", event: [] }));
      store.dispatch(
        engineEvent({ channelName: "WalletTransactions", event: [] }),
      );
    });
    expect(row().textContent).toBe(
      "https://sync.exampleWaiting for first swap",
    );
    expect(getComputedStyle(row().firstElementChild!).backgroundColor).toBe(
      rgb(createTheme().palette.info.main),
    );

    await act(async () => {
      store.dispatch(
        engineEvent({
          channelName: "SwapDrivers",
          event: [
            {
              swap_id: "running-swap",
              run_id: "run",
              kind: SwapDriverKind.Resume,
              phase: SwapDriverPhase.Running,
            },
          ],
        }),
      );
    });
    expect(row().textContent).toBe("https://sync.exampleNot synced");
  });
});

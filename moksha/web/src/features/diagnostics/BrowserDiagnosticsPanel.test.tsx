// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { ApolloSwapState, type SyncSummary } from "gui-shared/models";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { engineSlice } from "@/state/engineSlice";
import { websitesSlice } from "@/state/websitesSlice";
import { makerSlice } from "@/state/makerSlice";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";
import { engineEvent } from "@/protocol/engineEvent";
import { walletSyncSlice } from "@/state/walletSyncSlice";
import {
  releaseRead,
  releaseReadFailed,
  releaseSlice,
} from "@/state/releaseSlice";
import { engineResourcesSlice } from "./engineResourcesSlice";
import { swapCardsSlice } from "@/state/swapCardsSlice";
import { swapsSlice } from "@/state/swapsSlice";
import engineQueriesReducer from "@/state/engineQueriesSlice";
import { ratesReducer, settingsReducer } from "gui-shared/store";
import BrowserDiagnosticsPanel from "./BrowserDiagnosticsPanel";
import type { DiagnosticsSection } from "./diagnosticsCommonViews";
import { deploymentMaker } from "@/shared/lib/siteMaker";
import { browserSettingsSlice } from "@/state/browserSettingsSlice";
import { historySlice, pastSwapsSlice } from "@/state/historySlice";

vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("@/engine-client/engine", () => ({
  requestApolloStatus: vi.fn(),
  requestMemoryUsage: vi.fn(),
  requestSyncSummary: vi.fn(),
  requestStorageDiagnostics: vi.fn(),
  readBrowserStorageDiagnostics: vi.fn(() => new Promise(() => {})),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const offline = {
  connection: "Offline",
  quote: "—",
  color: "error",
  detail: null,
} as const;

async function render() {
  const store = configureStore({
    reducer: {
      engine: engineSlice.reducer,
      websites: websitesSlice.reducer,
      maker: makerSlice.reducer,
      history: historySlice.reducer,
      pastSwaps: pastSwapsSlice.reducer,
      browserSettings: browserSettingsSlice.reducer,
      swaps: swapsSlice.reducer,
      swapCards: swapCardsSlice.reducer,
      engineQueries: engineQueriesReducer,
      engineResources: engineResourcesSlice.reducer,
      walletSync: walletSyncSlice.reducer,
      release: releaseSlice.reducer,
      rates: ratesReducer,
      settings: settingsReducer,
      rpc: () => ({ state: { approvalRequests: {} } }),
    },
  });
  await act(async () =>
    root.render(
      <Provider store={store}>
        <Diagnostics />
      </Provider>,
    ),
  );
  return store;
}

function Diagnostics() {
  const [section, setSection] = useState<DiagnosticsSection>("Overview");
  return (
    <BrowserDiagnosticsPanel
      maker={offline}
      faucet={null}
      section={section}
      onSectionChange={setSection}
      layout={({ tabs, content }) => (
        <>
          {tabs}
          {content}
        </>
      )}
    />
  );
}

const overviewRow = (title: string) =>
  [
    ...container.querySelector('[data-testid="diagnostics-overview"]')!
      .children,
  ].find((row) => row.textContent?.startsWith(title))!.textContent;

const relative = (value: number, unit: Intl.RelativeTimeFormatUnit) =>
  new Intl.RelativeTimeFormat(undefined, { numeric: "always" }).format(
    value,
    unit,
  );

const section = (id: string) =>
  container.querySelector<HTMLElement>(
    `[data-testid="diagnostics-section-${id}"]`,
  )!;

it("shows the sections as a row of tabs with a status dot, and mounts only the selected one", async () => {
  await render();
  const tabs = container.querySelectorAll(
    '[role="tablist"][aria-label="Diagnostics sections"] [role="tab"]',
  );
  expect([...tabs].map((tab) => tab.getAttribute("data-testid"))).toEqual(
    [
      "overview",
      "maker",
      "sync",
      "backups",
      "storage",
      "log",
      "crashes",
      "build",
    ].map((id) => `diagnostics-section-${id}`),
  );
  expect(section("overview").getAttribute("aria-selected")).toBe("true");
  expect(
    container.querySelector('[data-testid="diagnostics-overview"]'),
  ).not.toBeNull();

  await act(async () => section("crashes").click());
  expect(section("crashes").getAttribute("aria-selected")).toBe("true");
  expect(section("overview").getAttribute("aria-selected")).toBe("false");
  expect(section("crashes").textContent).toBe("Crashes");
  expect(section("crashes").getAttribute("data-tone")).toBe("success");
  expect(
    container.querySelector('[data-testid="diagnostics-overview"]'),
  ).toBeNull();
  expect(
    container.querySelector('[data-testid="engine-crashes"]'),
  ).not.toBeNull();
});

it("lists each on-chain backup with its state", async () => {
  const store = await render();

  expect(overviewRow("Backups")).toBe("BackupsNot read yet");

  await act(async () => section("backups").click());
  expect(container.textContent).toContain("Reading the on-chain backups");

  await act(async () => {
    store.dispatch(
      engineEvent({
        channelName: "ApolloStatus",
        event: {
          swaps: [
            {
              swap_id: "11111111-1111-1111-1111-111111111111",
              state: ApolloSwapState.Published,
            },
            {
              swap_id: "22222222-2222-2222-2222-222222222222",
              state: ApolloSwapState.Confirmed,
            },
          ],
        },
      }),
    );
  });

  let rows = container.querySelectorAll('[data-testid="backup-row"]');
  expect(rows).toHaveLength(2);
  expect(rows[0].getAttribute("data-backup-state")).toBe("Published");
  expect(rows[0].getAttribute("data-swap-id")).toBe(
    "11111111-1111-1111-1111-111111111111",
  );
  expect(rows[0].textContent).toContain("Swap: 11111");
  expect(rows[0].textContent).toContain("Published, not confirmed");
  expect(rows[1].textContent).toContain("Confirmed");
  await act(async () => section("overview").click());
  expect(overviewRow("Backups")).toBe("Backups1 in progress");
  await act(async () => section("backups").click());
  rows = container.querySelectorAll('[data-testid="backup-row"]');
  expect(rows[0].textContent).not.toContain("sats");
  expect(
    rows[0].querySelector('[data-testid^="swap-details-open-"]'),
  ).toBeNull();

  await act(async () => {
    store.dispatch(
      engineEvent({
        channelName: "ResumableSwaps",
        event: [
          {
            type: "Ready",
            content: {
              swap_id: "11111111-1111-1111-1111-111111111111",
              btc_amount: 2_490_000,
              xmr_amount: 1_000_000_000_000,
              maker_peer_id: "maker",
              btc_lock_fee: 10_000,
              cancel_timelock: 72,
              punish_timelock: 144,
              state_name: "BtcLocked",
              updated_at: "2026-11-03T00:00:00Z",
              warnings: [],
            },
          },
        ],
      }),
    );
  });
  const known = container.querySelector('[data-testid="backup-row"]')!;
  expect(known.textContent).toContain("0.0249 BTC → 1 XMR");
  expect(
    known.querySelector(
      '[data-testid="swap-details-open-11111111-1111-1111-1111-111111111111"]',
    ),
  ).not.toBeNull();

  await act(async () => {
    store.dispatch(
      engineEvent({
        channelName: "ApolloStatus",
        event: {
          swaps: [
            {
              swap_id: "11111111-1111-1111-1111-111111111111",
              state: ApolloSwapState.Confirmed,
            },
            {
              swap_id: "22222222-2222-2222-2222-222222222222",
              state: ApolloSwapState.Confirmed,
            },
          ],
        },
      }),
    );
  });
  await act(async () => section("overview").click());
  expect(overviewRow("Backups")).toBe("Backups2 confirmed");
});

it("shows the last dial error of the subscribed maker", async () => {
  const store = await render();
  await act(async () => section("maker").click());
  const lastError = () =>
    container.querySelector('[data-testid="maker-last-error"]')!.textContent;

  expect(lastError()).toContain("None");

  await act(async () => {
    store.dispatch(
      engineEvent({
        channelName: "MakerSubscribed",
        event: {
          maker: deploymentMaker(BUILD_NETWORK).address,
          peer_id: "maker-peer",
        },
      }),
    );
    store.dispatch(dialError("other-peer", "not the maker", 0));
    store.dispatch(
      dialError(
        "maker-peer",
        "Could not read the CAPTCHA control length: broken pipe",
        Date.now() - 5 * 60_000,
      ),
    );
  });

  expect(lastError()).toContain(
    "Could not read the CAPTCHA control length: broken pipe",
  );
  expect(lastError()).toContain(relative(-5, "minute"));
  expect(lastError()).not.toContain("not the maker");
});

it("never shows a dial error that arrives between two ticks as in the future", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  try {
    vi.setSystemTime(100_000);
    const store = await render();
    await act(async () => section("maker").click());
    const lastError = () =>
      container.querySelector('[data-testid="maker-last-error"]')!.textContent;
    await act(async () => {
      store.dispatch(
        engineEvent({
          channelName: "MakerSubscribed",
          event: {
            maker: deploymentMaker(BUILD_NETWORK).address,
            peer_id: "maker-peer",
          },
        }),
      );
    });

    vi.setSystemTime(100_600);
    await act(async () => {
      store.dispatch(dialError("maker-peer", "connection refused", Date.now()));
    });
    expect(lastError()).toContain("just now");
    expect(lastError()).not.toContain(relative(1, "second"));

    await act(async () => vi.advanceTimersByTime(2_000));
    expect(lastError()).toContain(relative(-2, "second"));
  } finally {
    vi.useRealTimers();
  }
});

it("starts the Maker clock only for a shown dial error age", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const store = await render();
    await act(async () => section("maker").click());
    await act(async () => {
      store.dispatch(
        engineEvent({
          channelName: "MakerSubscribed",
          event: {
            maker: deploymentMaker(BUILD_NETWORK).address,
            peer_id: "maker-peer",
          },
        }),
      );
    });
    expect(vi.getTimerCount()).toBe(0);

    await act(async () => {
      store.dispatch(dialError("maker-peer", "connection refused", Date.now()));
    });
    expect(vi.getTimerCount()).toBe(1);

    await act(async () => section("overview").click());
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("shows Synced only when the wallet and the server have each change", async () => {
  const store = await render();
  const cases = [
    [{ type: "Applied" }, 0, {}, "Syncing"],
    [{ type: "Downloading" }, 1, {}, "Syncing"],
    [{ type: "Applied" }, 1, {}, "Synced"],
    [{ type: "Skipped" }, 0, {}, "Synced"],
    [
      { type: "Applied" },
      1,
      { quota_exceeded: true, whitelist_pending: false },
      "Needs attention",
    ],
    [
      { type: "Applied" },
      1,
      { quota_exceeded: false, whitelist_pending: true },
      "Needs attention",
    ],
  ] as const;

  for (const [local, confirmed_targets, flags, expected] of cases) {
    await act(async () => {
      store.dispatch(
        engineEvent({
          channelName: "SyncSummary",
          event: {
            type: "Configured",
            content: {
              servers: [{ health: { type: "Healthy" }, ...flags }],
              rows: [
                {
                  local,
                  replicas: { confirmed_targets, configured_targets: 1 },
                },
              ],
            },
          } as unknown as SyncSummary,
        }),
      );
    });
    expect(overviewRow("Sync")).toBe(`Sync${expected}`);
  }
});

it("shows a whitelist refusal before the first swap as normal, and every other refusal as needing attention", async () => {
  const store = await render();
  const calm = {
    health: { type: "Healthy" },
    quota_exceeded: false,
    whitelist_pending: true,
  };
  const fine = { ...calm, whitelist_pending: false };
  const summary = (servers: object[]) =>
    engineEvent({
      channelName: "SyncSummary",
      event: {
        type: "Configured",
        content: {
          servers,
          rows: [
            {
              local: { type: "Applied" },
              replicas: { confirmed_targets: 0, configured_targets: 1 },
            },
          ],
        },
      } as unknown as SyncSummary,
    });
  await act(async () => {
    store.dispatch(engineEvent({ channelName: "ResumableSwaps", event: [] }));
    store.dispatch(
      engineEvent({ channelName: "WalletTransactions", event: [] }),
    );
  });

  const cases = [
    [[calm], "info", "Waiting for first swap"],
    [[fine, calm], "info", "Waiting for first swap"],
    [[{ ...fine, quota_exceeded: true }], "warning", "Needs attention"],
    [[{ ...calm, quota_exceeded: true }], "warning", "Needs attention"],
    [
      [calm, { ...fine, health: { type: "Unavailable" } }],
      "warning",
      "Needs attention",
    ],
  ] as const;
  for (const [servers, tone, expected] of cases) {
    await act(async () => store.dispatch(summary([...servers])));
    expect(overviewRow("Sync")).toBe(`Sync${expected}`);
    expect(section("sync").getAttribute("data-tone")).toBe(tone);
  }

  await act(async () => {
    store.dispatch(summary([calm]));
    store.dispatch(
      engineEvent({
        channelName: "ResumableSwaps",
        event: [
          {
            type: "Ready",
            content: {
              swap_id: "11111111-1111-1111-1111-111111111111",
              btc_amount: 2_490_000,
              xmr_amount: 1_000_000_000_000,
              maker_peer_id: "maker",
              btc_lock_fee: 10_000,
              cancel_timelock: 72,
              punish_timelock: 144,
              state_name: "BtcLocked",
              updated_at: "2026-11-03T00:00:00Z",
              warnings: [],
            },
          },
        ],
      }),
    );
  });
  expect(overviewRow("Sync")).toBe("SyncNeeds attention");
  expect(section("sync").getAttribute("data-tone")).toBe("warning");
});

it("shows what the release check last found in the Build section", async () => {
  const store = await render();
  await act(async () => section("build").click());
  const latest = () =>
    container.querySelector('[data-testid="moksha-latest-release"]')
      ?.textContent;
  expect(latest()).toBe("Not checked");

  await act(async () =>
    store.dispatch(releaseRead({ version: "1.3.0", newer: true })),
  );
  expect(latest()).toBe("1.3.0");

  await act(async () => store.dispatch(releaseReadFailed("NetworkError")));
  expect(latest()).toBe("Check failed: NetworkError");
});

function dialError(peerId: string, error: string, atMs: number) {
  const event = engineEvent({
    channelName: "PeerConnection",
    event: { peer_id: peerId, change: { type: "DialError", content: error } },
  });
  return { ...event, meta: { receivedAtMs: atMs } };
}

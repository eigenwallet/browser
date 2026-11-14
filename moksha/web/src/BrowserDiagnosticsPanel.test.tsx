// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { ApolloSwapState, type SyncSummary } from "gui-shared/models";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import browserTakerReducer, {
  apolloStatusReceived,
  dialErrorReceived,
  makerSubscribed,
  resumableSwapsReceived,
  syncSummaryReceived,
} from "./browserTakerSlice";
import browserSwapsReducer from "./browserSwapsSlice";
import { ratesReducer, settingsReducer } from "gui-shared/store";
import BrowserDiagnosticsPanel from "./BrowserDiagnosticsPanel";
import { deploymentMaker } from "./siteMaker";

vi.mock("./store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("./engine", () => ({
  requestApolloStatus: vi.fn(),
  requestMemoryUsage: vi.fn(),
  requestMoneroScannerWorkload: vi.fn(),
  requestSyncSummary: vi.fn(),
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
      browserTaker: browserTakerReducer,
      browserSwaps: browserSwapsReducer,
      rates: ratesReducer,
      settings: settingsReducer,
      rpc: () => ({ state: { approvalRequests: {} } }),
    },
  });
  await act(async () =>
    root.render(
      <Provider store={store}>
        <BrowserDiagnosticsPanel maker={offline} faucet={null} />
      </Provider>,
    ),
  );
  return store;
}

const section = (id: string) =>
  container.querySelector<HTMLElement>(
    `[data-testid="diagnostics-section-${id}"]`,
  )!;

it("lists each on-chain backup with its state", async () => {
  const store = await render();

  expect(section("backups").textContent).toContain("Not read yet");

  await act(async () => section("backups").click());
  expect(container.textContent).toContain("Reading the on-chain backups");

  await act(async () => {
    store.dispatch(
      apolloStatusReceived({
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
      }),
    );
  });

  const rows = container.querySelectorAll('[data-testid="backup-row"]');
  expect(rows).toHaveLength(2);
  expect(rows[0].getAttribute("data-backup-state")).toBe("Published");
  expect(rows[0].getAttribute("data-swap-id")).toBe(
    "11111111-1111-1111-1111-111111111111",
  );
  expect(rows[0].textContent).toContain("Swap: 11111");
  expect(rows[0].textContent).toContain("Published, not confirmed");
  expect(rows[1].textContent).toContain("Confirmed");
  expect(section("backups").textContent).toContain("1 in progress");
  expect(rows[0].textContent).not.toContain("sats");
  expect(
    rows[0].querySelector('[data-testid^="swap-details-open-"]'),
  ).toBeNull();

  await act(async () => {
    store.dispatch(
      resumableSwapsReceived([
        {
          type: "Ready",
          content: {
            swap_id: "11111111-1111-1111-1111-111111111111",
            btc_amount: 2_490_000,
            xmr_amount: 1_000_000_000_000,
            btc_lock_fee: 10_000,
            cancel_timelock: 72,
            punish_timelock: 144,
            state_name: "BtcLocked",
            updated_at: "2026-11-03T00:00:00Z",
            warnings: [],
          },
        },
      ]),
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
      apolloStatusReceived({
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
      }),
    );
  });
  expect(section("backups").textContent).toContain("2 confirmed");
});

it("shows the last dial error of the subscribed maker", async () => {
  const store = await render();
  await act(async () => section("maker").click());
  const lastError = () =>
    container.querySelector('[data-testid="maker-last-error"]')!.textContent;

  expect(lastError()).toContain("None");

  await act(async () => {
    store.dispatch(
      makerSubscribed({
        maker: deploymentMaker(store.getState().browserTaker.network).address,
        peer_id: "maker-peer",
      }),
    );
    store.dispatch(
      dialErrorReceived({
        peer_id: "other-peer",
        error: "not the maker",
        at_ms: 0,
      }),
    );
    store.dispatch(
      dialErrorReceived({
        peer_id: "maker-peer",
        error: "Could not read the CAPTCHA control length: broken pipe",
        at_ms: Date.now() - 5 * 60_000,
      }),
    );
  });

  expect(lastError()).toContain(
    "Could not read the CAPTCHA control length: broken pipe",
  );
  expect(lastError()).toContain("5 minutes ago");
  expect(lastError()).not.toContain("not the maker");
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
        syncSummaryReceived({
          type: "Configured",
          content: {
            servers: [{ health: { type: "Healthy" }, ...flags }],
            rows: [
              { local, replicas: { confirmed_targets, configured_targets: 1 } },
            ],
          },
        } as unknown as SyncSummary),
      );
    });
    expect(section("sync").textContent).toContain(expected);
  }
});

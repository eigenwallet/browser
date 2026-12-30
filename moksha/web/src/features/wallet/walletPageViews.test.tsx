// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { SnackbarProvider } from "notistack";
import { rpcReducer } from "gui-shared/store";
import { WalletOperationKind } from "gui-shared/models";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { EngineState } from "@/engine-client/useEngine";
import { engineEvent } from "@/protocol/engineEvent";
import { walletReady, walletSlice } from "@/state/walletSlice";
import { WalletSettings, WalletScreen } from "./walletPageViews";

vi.mock("@/engine-client/engine", () => ({}));
vi.mock("gui-shared/components", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import("@/shared/test/testSupport")).displayComponents,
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
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

function openWallet() {
  const store = configureStore({
    reducer: { rpc: rpcReducer, wallet: walletSlice.reducer },
  });
  store.dispatch(
    walletReady({
      fingerprint: "7f3a91c2",
      address: "tb1qwallet",
      network: "testnet",
      peer_id: "p",
    }),
  );
  store.dispatch(
    engineEvent({
      channelName: "BitcoinWalletStatus",
      event: {
        confirmed_sats: 1_000,
        pending_sats: 0,
        max_giveable_sats: 900,
        max_giveable_fee_sats: 100,
        chain_height: 905_112,
        address: "tb1qwallet",
      },
    }),
  );
  return store;
}

const engineWith = (
  activeWalletOperation: WalletOperationKind | null,
  run: EngineState["run"] = vi.fn(async () => {}),
): EngineState =>
  ({
    walletOpen: true,
    activeWalletOperation,
    lifecycle: { phase: "ready" },
    run,
  }) as EngineState;

const renderTab = (engine: EngineState, store = openWallet()) =>
  act(async () =>
    root.render(
      <Provider store={store}>
        <SnackbarProvider>
          <WalletScreen engine={engine} />
        </SnackbarProvider>
      </Provider>,
    ),
  );
const item = (testId: string) =>
  container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const refresh = () => item("wallet-refresh") as HTMLButtonElement;
const refreshState = () => {
  if (refresh().disabled) return "disabled";
  return refresh().getAttribute("aria-disabled") === "true" ? "busy" : "ready";
};
const shownText = () => {
  const copy = document.body.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[role="status"]').forEach((status) => status.remove());
  return copy.textContent;
};
const syncSpinner = () =>
  item("bitcoin-balance")?.querySelector('[aria-label="Syncing"]');

it("refreshes the wallet with the fast sync, and shows no message when it ends", async () => {
  let finish!: () => void;
  const run = vi.fn(
    () => new Promise<void>((resolve) => (finish = resolve)),
  );
  const store = openWallet();
  await renderTab(engineWith(null, run), store);
  expect(refresh().getAttribute("aria-label")).toBe("Refresh the wallet");
  expect(refreshState()).toBe("ready");
  const text = shownText();

  await act(async () => refresh().click());
  expect(run).toHaveBeenCalledOnce();
  expect(run).toHaveBeenCalledWith({ cmd: "sync_wallet" });
  expect(refreshState()).toBe("busy");
  expect(refresh().querySelector('[role="progressbar"]')).toBeNull();

  await renderTab(engineWith(WalletOperationKind.Sync, run), store);
  expect(syncSpinner()).not.toBeNull();
  await act(async () => finish());
  await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
  await renderTab(engineWith(null, run), store);

  expect(syncSpinner()).toBeNull();
  expect(refreshState()).toBe("ready");
  expect(shownText()).toBe(text);
});

it.each([WalletOperationKind.Sync, WalletOperationKind.Setup])(
  "shows a spinner after the balance and disables the refresh while a %s runs",
  async (operation) => {
    await renderTab(engineWith(operation));
    const balance = item("bitcoin-balance")!;
    expect(balance.textContent).toBe("1000 sats");
    expect(balance.lastElementChild).toBe(syncSpinner());
    expect(refreshState()).toBe("busy");
  },
);

it("shows no spinner after the balance while the wallet is idle", async () => {
  await renderTab(engineWith(null));
  expect(syncSpinner()).toBeNull();
  expect(refreshState()).toBe("ready");
});

it("shows the error of a refresh that the engine refuses", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await renderTab(
    engineWith(null, async () => {
      throw new Error("The wallet is busy");
    }),
  );
  await act(async () => refresh().click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
  expect(document.body.textContent).toContain("The wallet is busy");
});

it("opens the Withdraw screen from the withdraw card", async () => {
  await renderTab(engineWith(null));
  expect(container.textContent).toContain(
    "Withdraw your Bitcoin to another wallet.",
  );
  const open = item("wallet-withdraw-open")!;
  expect(open.textContent).toBe("Withdraw Bitcoin");
  expect(open.getAttribute("href")).toBe("#withdraw");
});

it("opens the seed phrase page from the seed phrase card", async () => {
  await renderTab(engineWith(null));
  expect(container.textContent).toContain(
    "The words that restore this wallet. Keep a copy offline.",
  );
  const open = item("wallet-recovery-open")!;
  expect(open.textContent).toBe("View seed phrase");
  expect(open.getAttribute("href")).toBe("#recovery");
});

it("shows the sync, the backup file and the actions in Settings, and no seed phrase", async () => {
  await act(async () =>
    root.render(
      <Provider store={openWallet()}>
        <SnackbarProvider>
          <WalletSettings
            engine={engineWith(null)}
            actions={<span data-testid="test-actions">actions</span>}
          />
        </SnackbarProvider>
      </Provider>,
    ),
  );
  expect(item("wallet-recovery-open")).toBeNull();
  expect(container.textContent).not.toContain("View seed phrase");
  expect(item("wallet-backup-download")).not.toBeNull();
  expect(item("wallet-fast-sync")?.textContent).toBe("Fast sync");
  expect(item("wallet-sync")?.textContent).toBe("Full scan");
  expect(container.textContent).not.toContain("Chain height");
  expect(container.textContent).toContain(
    "Holds the seed phrase. Keep it as safe as the phrase itself.",
  );
  expect(
    [...container.querySelectorAll("section h2")].map((title) => title.textContent),
  ).toEqual(["Bitcoin wallet", "Download backup file"]);
  expect(item("test-actions")).not.toBeNull();
});

it("does not say Synced after a failed sync or when the wallet closes during a sync", async () => {
  const store = openWallet();
  const status = () =>
    item("bitcoin-balance")
      ?.closest(".MuiPaper-root")
      ?.querySelector('[role="status"]')?.textContent;
  await renderTab(engineWith(WalletOperationKind.Sync), store);
  expect(status()).toBe("Syncing the wallet");
  await act(async () => {
    store.dispatch(
      engineEvent({
        channelName: "WalletOperationFinished",
        event: {
          operation: WalletOperationKind.Sync,
          outcome: { type: "Failed", content: { error: "Chain scan failed" } },
        },
      }),
    );
  });
  await renderTab(engineWith(null), store);
  expect(status()).toBe("");

  await renderTab(engineWith(WalletOperationKind.Sync), store);
  expect(status()).toBe("Syncing the wallet");
  await renderTab({ ...engineWith(null), walletOpen: false }, store);
  expect(status()).toBe("");
});

it("says Syncing and Synced to screen readers, and names its cards with headings", async () => {
  const store = openWallet();
  await renderTab(engineWith(null), store);
  const status = () =>
    item("bitcoin-balance")
      ?.closest(".MuiPaper-root")
      ?.querySelector('[role="status"]')?.textContent;
  expect(status()).toBe("");

  await renderTab(engineWith(WalletOperationKind.Sync), store);
  expect(status()).toBe("Syncing the wallet");
  await renderTab(engineWith(null), store);
  expect(status()).toBe("Wallet synced");

  expect(
    [...document.querySelectorAll("h2")].map((heading) => heading.textContent),
  ).toEqual(
    expect.arrayContaining([
      "Bitcoin balance",
      "Your Bitcoin address",
      "Seed phrase",
    ]),
  );
});

it("stops showing a cached balance as syncing when the first scan fails", async () => {
  const store = openWallet();
  store.dispatch(walletReady(store.getState().wallet.wallet!));
  await renderTab(engineWith(WalletOperationKind.Setup), store);
  expect(item("bitcoin-balance")?.textContent).toBe("1000 sats");
  expect(syncSpinner()).not.toBeNull();

  await act(async () => {
    store.dispatch(
      engineEvent({
        channelName: "WalletOperationFinished",
        event: {
          operation: WalletOperationKind.Setup,
          outcome: { type: "Failed", content: { error: "Chain check failed" } },
        },
      }),
    );
  });
  await renderTab(engineWith(null), store);
  expect(syncSpinner()).toBeNull();
  expect(item("bitcoin-balance")?.textContent).toBe("—");
  expect(refreshState()).toBe("ready");

  await renderTab(engineWith(WalletOperationKind.Sync), store);
  expect(syncSpinner()).not.toBeNull();
  expect(item("bitcoin-balance")?.textContent).toBe("1000 sats");
});

// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineState } from "@/engine-client/useEngine";
import { walletReady, walletSlice } from "@/state/walletSlice";
import { widgetSlice } from "@/state/widgetSlice";
import {
  DEPOSIT_AUTO_SYNC_INTERVAL_MS as DEPOSIT,
  FORM_AUTO_SYNC_INTERVAL_MS as FORM,
  nextAutoSyncDelay,
  type AutoSyncInput,
  useWalletAutoSync,
} from "./useWalletAutoSync";

vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));

const idleForm: AutoSyncInput = {
  depositOpen: false,
  walletReady: true,
  engineDied: false,
  operationInFlight: false,
  swapRunning: false,
  sinceLastSyncMs: null,
};

const idleDeposit: AutoSyncInput = { ...idleForm, depositOpen: true };

describe("nextAutoSyncDelay", () => {
  it.each<[string, AutoSyncInput, number | null]>([
    ["form right after a sync", { ...idleForm, sinceLastSyncMs: 0 }, FORM],
    [
      "deposit right after a sync",
      { ...idleDeposit, sinceLastSyncMs: 0 },
      DEPOSIT,
    ],
    ["deposit opened with no sync behind it", idleDeposit, 0],
    ["form with no sync yet", idleForm, FORM],
    [
      "form, elapsed time counts",
      { ...idleForm, sinceLastSyncMs: 60_000 },
      FORM - 60_000,
    ],
    [
      "deposit, elapsed time counts",
      { ...idleDeposit, sinceLastSyncMs: 30_000 },
      DEPOSIT - 30_000,
    ],
    [
      "deposit after a manual sync",
      { ...idleDeposit, sinceLastSyncMs: 5_000 },
      DEPOSIT - 5_000,
    ],
    ["form past its interval", { ...idleForm, sinceLastSyncMs: FORM + 1 }, 0],
    [
      "deposit at its interval",
      { ...idleDeposit, sinceLastSyncMs: DEPOSIT },
      0,
    ],
    [
      "deposit during a wallet operation",
      { ...idleDeposit, operationInFlight: true },
      null,
    ],
    [
      "overdue form during a wallet operation",
      { ...idleForm, operationInFlight: true, sinceLastSyncMs: FORM * 2 },
      null,
    ],
    ["deposit without a wallet", { ...idleDeposit, walletReady: false }, null],
    [
      "deposit after the engine died",
      { ...idleDeposit, engineDied: true },
      null,
    ],
    ["deposit during a swap", { ...idleDeposit, swapRunning: true }, null],
    ["form during a swap", { ...idleForm, swapRunning: true }, null],
  ])("%s", (_, input, delay) => {
    expect(nextAutoSyncDelay(input)).toBe(delay);
  });
});

describe("useWalletAutoSync", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("starts the timer again when another wallet opens", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const store = configureStore({
      reducer: { wallet: walletSlice.reducer, widget: widgetSlice.reducer },
    });
    const open = (fingerprint: string) =>
      walletReady({
        fingerprint,
        address: "address",
        network: "testnet",
        peer_id: "peer",
      });
    const run = vi.fn(async () => {});
    const engine = {
      activeWalletOperation: null,
      lifecycle: { phase: "ready" },
      run,
    } as unknown as EngineState;
    function Form() {
      useWalletAutoSync({ engine, depositOpen: false, swapRunning: false });
      return null;
    }
    store.dispatch(open("a"));
    const root = createRoot(document.createElement("div"));
    await act(async () =>
      root.render(
        createElement(Provider, { store, children: createElement(Form) }),
      ),
    );

    await act(async () => vi.advanceTimersByTime(FORM - 1_000));
    await act(async () => store.dispatch(open("b")));
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(run).not.toHaveBeenCalled();

    await act(async () => vi.advanceTimersByTime(FORM - 1_000));
    expect(run).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledWith({ cmd: "sync_wallet" });
    act(() => root.unmount());
  });

  it("keeps the timer when a scan ends before any state update shows it", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const store = configureStore({
      reducer: { wallet: walletSlice.reducer, widget: widgetSlice.reducer },
    });
    store.dispatch(
      walletReady({
        fingerprint: "a",
        address: "address",
        network: "testnet",
        peer_id: "peer",
      }),
    );
    const run = vi.fn(async () => {});
    const engine = {
      activeWalletOperation: null,
      lifecycle: { phase: "ready" },
      run,
    } as unknown as EngineState;
    function Form() {
      useWalletAutoSync({ engine, depositOpen: false, swapRunning: false });
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () =>
      root.render(
        createElement(Provider, { store, children: createElement(Form) }),
      ),
    );

    await act(async () => vi.advanceTimersByTime(FORM));
    expect(run).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTime(FORM));
    expect(run).toHaveBeenCalledTimes(2);
    act(() => root.unmount());
  });
});

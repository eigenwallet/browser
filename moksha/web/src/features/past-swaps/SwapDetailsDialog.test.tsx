// @vitest-environment jsdom
import {
  BobStateName,
  type LockBitcoinDetails,
  type WalletTransactionSwap,
} from "gui-shared/models";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SnackbarProvider } from "notistack";
import { configureHost, type Host } from "gui-shared/host";
import { expect, it, vi } from "vitest";
import { MonospaceCopy, runningSwapPrivateDetails } from "./SwapDetailsDialog";

const stored = {
  monero_receive_address: "4stored",
  states: [BobStateName.Started, BobStateName.BtcLocked].map(
    (state_name, index) => ({ state_name, entered_at_micros: 1_000 + index }),
  ),
} as WalletTransactionSwap;
const approved = {
  swap_id: "swap",
  monero_receive_pool: [{ address: "4approved", percentage: 1, label: "" }],
} as LockBitcoinDetails;

it("takes the private details from the wallet only", () => {
  expect(runningSwapPrivateDetails(approved, null)).toEqual({
    moneroReceiveAddress: "4approved",
  });
  expect(runningSwapPrivateDetails(null, stored)).toEqual({
    moneroReceiveAddress: "4stored",
    progress: { states: stored.states, running: true },
  });
  expect(runningSwapPrivateDetails(null, null)).toEqual({
    moneroReceiveAddress: null,
  });
  expect(
    runningSwapPrivateDetails(null, { ...stored, finished_at_micros: 9 })
      .progress?.running,
  ).toBe(false);
  expect(() =>
    runningSwapPrivateDetails({ ...approved, monero_receive_pool: [] }, null),
  ).toThrow("0 Monero receive addresses, not one");
});

it("copies the whole value from a named button, and gives a shortened value whole to screen readers", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const copyToClipboard = vi.fn(async (_content: string) => {});
  configureHost({ copyToClipboard } as unknown as Host);
  const txid = "ab".repeat(32);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <SnackbarProvider>
        <MonospaceCopy value={txid} copyLabel="Copy transaction ID" short />
      </SnackbarProvider>,
    ),
  );
  try {
    const button = container.querySelector("button")!;
    expect(button.getAttribute("aria-label")).toBe("Copy transaction ID");
    const shown = container.querySelector('[aria-hidden="true"]');
    expect(shown?.textContent).toBe(`${txid.slice(0, 8)}…${txid.slice(-8)}`);
    expect(shown?.nextElementSibling?.textContent).toBe(txid);

    await act(async () => button.click());
    expect(copyToClipboard.mock.calls).toEqual([[txid]]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

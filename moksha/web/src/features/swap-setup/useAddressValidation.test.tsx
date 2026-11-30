// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { BitcoinNetwork } from "gui-shared/models";
import useAddressValidation from "./useAddressValidation";

it("keeps an address check through status renders and ignores an obsolete reply", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const replies: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const run = vi.fn(
    () =>
      new Promise<void>((resolve, reject) => replies.push({ resolve, reject })),
  );
  const container = document.createElement("div");
  const root = createRoot(container);
  const state = () => JSON.parse(container.textContent!);
  function Probe({ address, status }: { address: string; status: number }) {
    const engine = { run, status };
    const result = useAddressValidation(
      engine.run,
      "validate_monero_address",
      address,
      BitcoinNetwork.Mainnet,
    );
    return <output>{JSON.stringify(result)}</output>;
  }
  try {
    await act(async () => root.render(<Probe address="first" status={0} />));
    for (let status = 1; status <= 5; status++)
      await act(async () =>
        root.render(<Probe address="first" status={status} />),
      );
    expect(run).toHaveBeenCalledTimes(1);
    expect(state().pending).toBe(true);
    await act(async () => root.render(<Probe address="second" status={6} />));
    await act(async () => replies[0].resolve());
    expect(state().pending).toBe(true);
    await act(async () =>
      replies[1].reject(new Error("The wallet connection closed")),
    );
    expect(state()).toEqual({
      valid: false,
      pending: false,
      error: "The wallet connection closed",
    });
    await act(async () => root.render(<Probe address="third" status={7} />));
    await act(async () => replies[2].resolve());
    expect(state()).toEqual({ valid: true, pending: false, error: null });
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("checks only the latest edited address after a slow check finishes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const replies: (() => void)[] = [];
  const run = vi.fn(() => new Promise<void>((resolve) => replies.push(resolve)));
  const container = document.createElement("div");
  const root = createRoot(container);
  function Probe({ address }: { address: string }) {
    const result = useAddressValidation(
      run,
      "validate_monero_address",
      address,
      BitcoinNetwork.Testnet,
    );
    return <output>{JSON.stringify(result)}</output>;
  }
  try {
    await act(async () => root.render(<Probe address="a" />));
    for (let length = 2; length <= 95; length++) {
      await act(async () => root.render(<Probe address={"a".repeat(length)} />));
    }
    expect(run).toHaveBeenCalledTimes(1);
    await act(async () => replies[0]());
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith({
      cmd: "validate_monero_address",
      args: { address: "a".repeat(95), network: BitcoinNetwork.Testnet },
    });
    expect(JSON.parse(container.textContent!).pending).toBe(true);
    await act(async () => replies[1]());
    expect(JSON.parse(container.textContent!)).toEqual({
      valid: true, pending: false, error: null,
    });
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

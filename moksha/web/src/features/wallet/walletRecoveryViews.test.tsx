// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { SnackbarProvider } from "notistack";
import { rpcReducer } from "gui-shared/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getSeedPhrase } from "@/engine-client/engine";
import type { EngineState } from "@/engine-client/useEngine";
import { WalletRecoveryView } from "./walletRecoveryViews";

const SEED =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

vi.mock("@/engine-client/engine", () => ({ getSeedPhrase: vi.fn() }));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(getSeedPhrase)
    .mockReset()
    .mockImplementation(async () => SEED);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function engine(fingerprint: string): EngineState {
  return {
    wallet: { fingerprint, address: "tb1q", network: "testnet", peer_id: "p" },
    activeWalletOperation: null,
    lifecycle: { phase: "ready" },
    run: vi.fn(),
  } as unknown as EngineState;
}

const store = configureStore({ reducer: { rpc: rpcReducer } });
const view = (fingerprint: string) => (
  <Provider store={store}>
    <SnackbarProvider>
      <WalletRecoveryView engine={engine(fingerprint)} onDone={vi.fn()} />
    </SnackbarProvider>
  </Provider>
);
const reveal = () =>
  container.querySelector<HTMLButtonElement>(
    '[data-testid="wallet-recovery-reveal"]',
  );

it("asks the engine for the seed of the shown wallet once, when the user reveals it", async () => {
  await act(async () => root.render(view("wallet-a")));
  expect(getSeedPhrase).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain("abandon");

  await act(async () => reveal()!.click());

  expect(getSeedPhrase).toHaveBeenCalledOnce();
  expect(getSeedPhrase).toHaveBeenCalledWith("wallet-a");
  expect(
    container.querySelector('[data-testid="seed-words"]')?.textContent,
  ).toContain("about");
  expect(reveal()).toBeNull();
});

it("drops the words when another wallet opens", async () => {
  await act(async () => root.render(view("wallet-a")));
  await act(async () => reveal()!.click());
  expect(container.textContent).toContain("about");

  await act(async () => root.render(view("wallet-b")));

  expect(container.textContent).not.toContain("about");
  expect(reveal()).not.toBeNull();
});

it("shows the error when the engine refuses the seed", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(getSeedPhrase).mockRejectedValueOnce(
    new Error("The wallet wallet-a is not the open wallet"),
  );
  await act(async () => root.render(view("wallet-a")));

  await act(async () => reveal()!.click());

  expect(document.body.textContent).toContain(
    "The wallet wallet-a is not the open wallet",
  );
  expect(container.querySelector('[data-testid="seed-words"]')).toBeNull();
  expect(reveal()).not.toBeNull();
});

it("shows no words that arrive after another wallet replaced the view", async () => {
  let reply!: (seed: string) => void;
  vi.mocked(getSeedPhrase).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        reply = resolve;
      }),
  );
  await act(async () => root.render(view("wallet-a")));
  await act(async () => reveal()!.click());
  await act(async () => root.render(view("wallet-b")));

  await act(async () => reply(SEED));

  expect(document.body.textContent).not.toContain("about");
  expect(reveal()).not.toBeNull();
});

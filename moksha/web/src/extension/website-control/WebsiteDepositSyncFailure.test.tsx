// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import { WalletOperationKind } from "gui-shared/models";
import {
  p2pReducer,
  ratesReducer,
  rpcReducer,
  settingsReducer,
} from "gui-shared/store";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SYNC_FAILURE_NOTICE_MS } from "@/features/wallet/useSyncFailureNotice";
import { engineEvent } from "@/protocol/engineEvent";
import { writeClipboard } from "@/shared/lib/clipboard";
import { browserSettingsSlice } from "@/state/browserSettingsSlice";
import { walletSlice } from "@/state/walletSlice";
import { SwapDepositPane } from "./websiteStartViews";

vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("@/shared/lib/clipboard", () => ({
  writeClipboard: vi.fn(async () => {}),
}));
const enqueueSnackbar = vi.fn();
const closeSnackbar = vi.fn();
vi.mock("notistack", async (original) => ({
  ...(await original<typeof import("notistack")>()),
  useSnackbar: () => ({ enqueueSnackbar, closeSnackbar }),
}));

const ERROR =
  "Esplora did not answer a chain sync within 180s, and no other backend is left to ask (https://blockstream.info/testnet/api)";
const KEY = "deposit-sync-failure-1";

let container: HTMLDivElement;
let root: Root;
let snackbar: Root;
let snackbarElement: HTMLDivElement;
let store: ReturnType<typeof shop>;

function shop() {
  return configureStore({
    reducer: {
      wallet: walletSlice.reducer,
      browserSettings: browserSettingsSlice.reducer,
      settings: settingsReducer,
      rates: ratesReducer,
      rpc: rpcReducer,
      p2p: p2pReducer,
    },
  });
}

const deposit = {
  depositSats: 810_000,
  balanceSats: 0,
  pendingSats: 0,
  lockSats: 800_000,
  feeSats: 10_000,
  address: "bcrt1qnotarealaddressatallbutlongenough0000",
  canContinue: false,
};

const engine = {
  walletOpen: true,
  activeWalletOperation: null,
  lifecycle: { phase: "ready" },
  run: async () => undefined,
} as never;

async function show(): Promise<void> {
  await act(async () =>
    root.render(
      <Provider store={store}>
        <SwapDepositPane
          engine={engine}
          origin="https://example.com"
          onBack={() => {}}
          onClose={() => {}}
          deposit={deposit}
        />
      </Provider>,
    ),
  );
}

async function scanEnds(outcome: {
  type: string;
  content?: { error: string };
}): Promise<void> {
  await act(async () => {
    store.dispatch(
      engineEvent({
        channelName: "WalletOperationStarted",
        event: { operation: WalletOperationKind.Sync },
      } as never),
    );
  });
  await act(async () => {
    store.dispatch(
      engineEvent({
        channelName: "WalletOperationFinished",
        event: { operation: WalletOperationKind.Sync, outcome },
      } as never),
    );
  });
}

const failed = () => scanEnds({ type: "Failed", content: { error: ERROR } });
const succeeded = () => scanEnds({ type: "Completed" });

async function openSnackbar(): Promise<void> {
  const [message, options] = enqueueSnackbar.mock.calls.at(-1) as [
    ReactNode,
    { action: ReactNode },
  ];
  await act(async () =>
    snackbar.render(
      <>
        {message}
        {options.action}
      </>,
    ),
  );
}

const lastOptions = () =>
  enqueueSnackbar.mock.calls.at(-1)![1] as {
    key: string;
    variant: string;
    autoHideDuration: number;
  };
const message = () =>
  snackbarElement.querySelector<HTMLElement>(
    '[data-testid="swap-deposit-sync-failed"]',
  );
const closeButton = () =>
  snackbarElement.querySelector<HTMLElement>(
    '[data-testid="swap-deposit-sync-failed-close"]',
  );

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  enqueueSnackbar.mockClear();
  closeSnackbar.mockClear();
  vi.mocked(writeClipboard).mockClear();
  store = shop();
  container = document.createElement("div");
  snackbarElement = document.createElement("div");
  document.body.append(container, snackbarElement);
  root = createRoot(container);
  snackbar = createRoot(snackbarElement);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
    snackbar.unmount();
  });
  container.remove();
  snackbarElement.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("says in a snackbar that the Bitcoin scan failed", async () => {
  await show();
  expect(enqueueSnackbar).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Waiting for deposit");

  await failed();
  await openSnackbar();

  expect(message()!.textContent).toContain("Could not scan for the deposit");
  expect(lastOptions()).toMatchObject({
    key: KEY,
    variant: "warning",
    autoHideDuration: SYNC_FAILURE_NOTICE_MS,
  });
  expect(
    container.querySelector('[data-testid="swap-deposit-amount"]'),
  ).not.toBeNull();
  expect(
    container.querySelector('[data-testid="swap-deposit-address"]'),
  ).not.toBeNull();
});

it("keeps the error short", async () => {
  await show();
  await failed();
  await openSnackbar();

  const shown = message()!.textContent!;
  expect(shown).toContain("Esplora did not answer a chain sync within 180s");
  expect(shown).toContain("…");
  expect(shown).not.toContain("https://blockstream.info/testnet/api");
});

it("copies the whole error and closes when the user clicks it", async () => {
  await show();
  await failed();
  await openSnackbar();

  await act(async () => message()!.click());

  expect(vi.mocked(writeClipboard).mock.calls).toEqual([[ERROR]]);
  expect(closeSnackbar).toHaveBeenCalledWith(KEY);
});

it("closes on the close button, and copies nothing", async () => {
  await show();
  await failed();
  await openSnackbar();

  await act(async () => closeButton()!.click());

  expect(closeSnackbar).toHaveBeenCalledWith(KEY);
  expect(writeClipboard).not.toHaveBeenCalled();
});

it("closes it after the wait, and shows a later failure again", async () => {
  await show();
  await failed();
  expect(closeSnackbar).not.toHaveBeenCalled();

  await act(async () => {
    vi.advanceTimersByTime(SYNC_FAILURE_NOTICE_MS);
  });
  expect(closeSnackbar).toHaveBeenCalledWith(KEY);

  await failed();
  expect(enqueueSnackbar).toHaveBeenCalledTimes(2);
  expect(lastOptions().key).toBe("deposit-sync-failure-2");
});

it("closes it as soon as a Bitcoin scan succeeds", async () => {
  await show();
  await failed();
  expect(closeSnackbar).not.toHaveBeenCalled();

  await succeeded();

  expect(closeSnackbar).toHaveBeenCalledWith(KEY);
});

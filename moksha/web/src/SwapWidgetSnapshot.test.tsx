// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SwapWidget } from "@/SwapWidget";
import { installEngineConnection } from "@/engine-client/engine";
import type { WidgetChannel } from "@/engine-client/engineConnection";
import { store } from "@/state/store";
import type { WidgetSnapshot } from "@/state/widgetSnapshot";

vi.hoisted(() =>
  vi.stubGlobal("browser", {
    storage: {
      session: {
        get: async () => ({}),
        set: async () => undefined,
        remove: async () => undefined,
      },
    },
  }),
);

class FakeTransport implements WidgetChannel {
  readonly kind = "widget";
  send = vi.fn();
  fail = vi.fn();
  private handler: ((data: string) => void) | null = null;

  onMessage(handler: (data: string) => void): void {
    this.handler = handler;
  }

  receive(message: object): void {
    this.handler!(JSON.stringify(message));
  }
}

vi.mock("@/extension/platform/extensionRole", async (original) => ({
  ...(await original<typeof import("@/extension/platform/extensionRole")>()),
  isWidget: true,
}));
const CONNECTED = vi.hoisted(() => ({ state: "connected" as const }));
vi.mock("@/widgetTransport", () => ({
  cancelWidgetSetup: vi.fn(),
  openWallet: vi.fn(),
  reportWidgetHeight: vi.fn(),
  subscribeWidgetConnection: () => () => {},
  verifyWidget: vi.fn(),
  widgetConnectionSnapshot: () => CONNECTED,
  subscribeWidgetVerifying: () => () => {},
  widgetVerifyingSnapshot: () => false,
  widgetSite: () => ({ captchaUrl: "https://site.test/captcha.html" }),
}));

const MAKER =
  "/dns4/maker.test/tcp/443/wss/p2p/12D3KooWDtaNYVx22f9ZdqxMMDV9G2irvXocLpcnGTN4y84uQDSP";

function snapshot(wallet: string | null): WidgetSnapshot {
  return {
    engine: { phase: "ready" },
    captcha: {
      captchaChallenges: [],
      captchaError: null,
      captchaErrorRequest: null,
      captchaRetryFailures: 0,
      captchaRequest: { type: "idle" },
    },
    maker: { quotes: {}, nextRedialAttemptAtMs: {} },
    wallet: {
      wallet,
      bitcoin:
        wallet === null
          ? null
          : {
              revision: 1,
              max_giveable_sats: 199_000,
              max_giveable_fee_sats: 1_000,
            },
      activeWalletOperation: null,
    },
    engineQueries: { swapDrivers: { type: "idle" } },
    swaps: {
      progress: {},
      drivers: {},
      startFlows: {},
    },
  };
}

let unmount = () => {};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubEnv("VITE_MAKER_ADDRESS", MAKER);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(async () => {
  await act(async () => unmount());
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("shows the swap form for a wallet token, subscribes again for a new token, and asks for a wallet without one", async () => {
  const transport = new FakeTransport();
  installEngineConnection(transport);
  const receive = (wallet: string | null) =>
    act(async () => transport.receive({ widgetSnapshot: snapshot(wallet) }));
  const subscriptions = () =>
    transport.send.mock.calls.filter(
      ([request]) => request.command.cmd === "subscribe_maker",
    );
  const notice = () =>
    document.querySelector('[data-testid="widget-notice"]')?.textContent;

  await receive("wallet-a");
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <SwapWidget />
      </Provider>,
    ),
  );
  unmount = () => {
    root.unmount();
    element.remove();
  };

  expect(notice()).toBeUndefined();
  expect(subscriptions()).toHaveLength(1);

  await receive("wallet-b");
  expect(subscriptions()).toHaveLength(2);

  await receive(null);
  expect(notice()).toContain("Wallet required");
  expect(store.getState().wallet.wallet).toBeNull();
});

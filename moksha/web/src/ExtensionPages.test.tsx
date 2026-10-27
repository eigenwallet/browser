import packageJson from "../package.json";
import { renderToStaticMarkup } from "react-dom/server";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { expect, it, vi } from "vitest";
import browserTakerReducer, {
  walletReady,
  walletSetupStepReceived,
} from "./browserTakerSlice";
import browserSwapsReducer from "./browserSwapsSlice";
import ExtensionHome from "./ExtensionHome";
vi.stubEnv("VITE_SITE_URL", "https://demo-mainnet.eigenwallet.org/");
import { ExtensionConnectPage } from "./ExtensionNotice";
import WalletSetupWizard from "./WalletSetupWizard";
vi.mock("./engine", () => ({ resolveSetup: vi.fn() }));
vi.mock("./store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
function render(node: React.ReactNode, prompting = false, ready = true) {
  const store = configureStore({
    reducer: {
      browserTaker: browserTakerReducer,
      browserSwaps: browserSwapsReducer,
      rpc: () => ({ status: null, state: { approvalRequests: {} } }),
    },
  });
  if (ready)
    store.dispatch(
      walletReady({
        fingerprint: "test-wallet",
        address: "test-address",
        network: "testnet",
        peer_id: "test-peer",
      }),
    );
  if (prompting)
    store.dispatch(
      walletSetupStepReceived({
        request_id: "setup",
        answered: false,
        step: { type: "ChooseSeed", content: { wallets: [] } },
      }),
    );
  return renderToStaticMarkup(<Provider store={store}>{node}</Provider>);
}
it("explains the extension and links sites instead of offering a new swap form", () => {
  const html = render(
    <ExtensionHome
      balance={<span>0 BTC</span>}
      swaps={null}
      setup={<button>Set up wallet</button>}
    />,
  );
  expect(html).toContain("Open settings");
  expect(html).not.toContain("Choose another site");
  expect(html).not.toContain("How the extension works");
  expect(html).not.toContain(">Start new swap<");
  expect(html).not.toContain("Ready to swap");
  expect(html).not.toContain("No sites have requested access yet.");
  expect(html).not.toContain("Your wallet extension");
  expect(html).not.toContain("Another swap site");
  expect(html).not.toContain("Swap sites communicate with this extension");
  expect(html).not.toContain("swap-start");
});
it("provides the matching signed package and installation instructions before connection", () => {
  const html = render(<ExtensionConnectPage died={null} />);
  expect(html).toContain("Install extension");
  expect(html).toContain(`eigenwallet-testnet-${packageJson.version}.xpi`);
  expect(html).not.toContain("-unsigned.xpi");
  expect(html).toContain("Install Eigenwallet extension");
  expect(html).not.toContain("Firefox Developer Edition");
  expect(html).toContain("extension-install-wizard");
  expect(html).toContain('alt="Eigenwallet"');
  expect(html).not.toContain("Unsigned development");
  expect(html).not.toContain("Swap offer");
  expect(html).not.toContain("MyExchange");
});
it("keeps the wallet setup entry inside a homepage widget", () => {
  const html = render(
    <WalletSetupWizard idle={<button>Set up wallet</button>} />,
  );
  expect(html).toContain('data-testid="wallet-setup-widget"');
  expect(html).not.toContain("In your extension");
  expect(html).toContain("Set up wallet");
  expect(html).not.toContain('role="dialog"');
});

it.each([false, true])(
  "hides the diagram during wallet prompts (wallet ready: %s)",
  (ready) => {
    const html = render(
      <ExtensionHome
        balance={<span>0 BTC</span>}
        swaps={null}
        setup={<span>Wallet setup here</span>}
      />,
      true,
      ready,
    );
    expect(html).not.toContain('data-testid="extension-dashboard"');
    expect(html).toContain("Wallet setup here");
  },
);
it("hides the diagram before wallet setup starts", () => {
  const html = render(
    <ExtensionHome
      balance={<span>0 BTC</span>}
      swaps={null}
      setup={<span>Set up wallet</span>}
    />,
    false,
    false,
  );
  expect(html).not.toContain('data-testid="extension-dashboard"');
  expect(html).toContain("Set up wallet");
});

it.each(["mainnet", "testnet"])("requires the unsigned flag for %s, even in development", (network) => {
  vi.stubEnv("VITE_EXTENSION_DEVELOPMENT", "true");
  const store = configureStore({
    reducer: {
      browserTaker: browserTakerReducer,
      browserSwaps: browserSwapsReducer,
      rpc: () => ({ state: { approvalRequests: {} } }),
    },
  });
  const initial = store.getState();
  const networkStore = configureStore({
    reducer: () => ({
      ...initial,
      browserTaker: { ...initial.browserTaker, network },
    }),
  });
  const page = () => renderToStaticMarkup(
    <Provider store={networkStore}><ExtensionConnectPage died={null} /></Provider>,
  );
  try {
    vi.stubEnv("VITE_ALLOW_UNSIGNED_EXTENSION", "0");
    expect(page()).toContain(`eigenwallet-${network}-${packageJson.version}.xpi`);
    expect(page()).not.toContain("-unsigned.xpi");
    vi.stubEnv("VITE_ALLOW_UNSIGNED_EXTENSION", "1");
    const html = page();
    expect(html).toContain(`moksha-${network}-${packageJson.version}-unsigned.xpi`);
    expect(html).toContain("Firefox Developer Edition");
    expect(html).not.toContain(`eigenwallet-${network}-${packageJson.version}.xpi`);
  } finally {
    vi.unstubAllEnvs();
    vi.stubEnv("VITE_SITE_URL", "https://demo-mainnet.eigenwallet.org/");
  }
});

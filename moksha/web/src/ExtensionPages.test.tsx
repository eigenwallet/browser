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
  expect(html).toContain("How the extension works");
  expect(html).toContain("Start new swap");
  expect(html).not.toContain("No sites have requested access yet.");
  expect(html).not.toContain("Your wallet extension");
  expect(html).not.toContain("Another swap site");
  expect(html).not.toContain("Swap sites communicate with this extension");
  expect(html).not.toContain("swap-start");
});
it("provides the matching unsigned package and installation instructions before connection", () => {
  const html = render(<ExtensionConnectPage died={null} />);
  expect(html).toContain("Download extension");
  expect(html).toContain(`moksha-testnet-${packageJson.version}-unsigned.xpi`);
  expect(html).toContain("about:debugging#/runtime/this-firefox");
  expect(html).toContain("Load Temporary Add-on");
  expect(html).toContain("Install permanently");
  expect(html).toContain("xpinstall.signatures.required");
  expect(html).toContain('alt="Eigenwallet"');
  expect(html).not.toContain("Unsigned development");
  expect(html).toContain("about:addons");
  expect(html).toContain("Tor Browser or private windows");
  expect(html).not.toContain("Swap offer");
  expect(html).not.toContain("MyExchange");
});
it("keeps the wallet setup entry inside a homepage widget", () => {
  const html = render(
    <WalletSetupWizard idle={<button>Set up wallet</button>} />,
  );
  expect(html).toContain('data-testid="wallet-setup-widget"');
  expect(html).toContain("In your extension");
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

it("uses the matching unsigned package for a local mainnet development build", () => {
  vi.stubEnv("VITE_NETWORK", "mainnet");
  vi.stubEnv("VITE_EXTENSION_DEVELOPMENT", "true");
  try {
    const store = configureStore({
      reducer: {
        browserTaker: browserTakerReducer,
        browserSwaps: browserSwapsReducer,
        rpc: () => ({ state: { approvalRequests: {} } }),
      },
    });
    const initial = store.getState();
    const mainnet = configureStore({
      reducer: () => ({
        ...initial,
        browserTaker: { ...initial.browserTaker, network: "mainnet" },
      }),
    });
    const html = renderToStaticMarkup(
      <Provider store={mainnet}>
        <ExtensionConnectPage died={null} />
      </Provider>,
    );
    expect(html).toContain(
      `moksha-mainnet-${packageJson.version}-unsigned.xpi`,
    );
    expect(html).not.toContain(
      `eigenwallet-mainnet-${packageJson.version}.xpi`,
    );
    expect(html).toContain("Load Temporary Add-on");
  } finally {
    vi.unstubAllEnvs();
    vi.stubEnv("VITE_SITE_URL", "https://demo-mainnet.eigenwallet.org/");
  }
});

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
import { ExtensionConnectPage } from "./ExtensionNotice";
import { ExtensionCaptcha } from "./ExtensionCaptcha";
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
    <ExtensionHome swaps={null} setup={<button>Set up wallet</button>} />,
  );
  expect(html).toContain("Browser Extension");
  expect(html).toContain("How the extension works");
  expect(html).toContain("No sites have requested access yet.");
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
it("embeds only the configured CAPTCHA helper", () => {
  vi.stubEnv("VITE_CAPTCHA_FRAME_URL", "https://captcha.example/captcha.html");
  const html = render(
    <ExtensionCaptcha
      challenge={{
        request_id: "request",
        site_key: "key",
        timeout_secs: 120,
        required: true,
      }}
      onToken={() => {}}
    />,
  );
  expect(html).toContain("<iframe");
  expect(html).toContain("https://captcha.example/captcha.html#");
  expect(html).not.toContain("Open CAPTCHA");
  vi.unstubAllEnvs();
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
      <ExtensionHome swaps={null} setup={<span>Wallet setup here</span>} />,
      true,
      ready,
    );
    expect(html).not.toContain('data-testid="extension-diagram"');
    expect(html).toContain("Wallet setup here");
  },
);
it("hides the diagram before wallet setup starts", () => {
  const html = render(
    <ExtensionHome swaps={null} setup={<span>Set up wallet</span>} />,
    false,
    false,
  );
  expect(html).not.toContain('data-testid="extension-diagram"');
  expect(html).toContain("Set up wallet");
});

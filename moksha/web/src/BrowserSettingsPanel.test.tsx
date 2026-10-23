import { deploymentMaker } from "./siteMaker";
import { renderToStaticMarkup } from "react-dom/server";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { rpcReducer } from "gui-shared/store";
import { describe, expect, it, vi } from "vitest";
import BrowserSettingsPanel from "./BrowserSettingsPanel";
import browserTakerReducer from "./browserTakerSlice";
import MakerRouteList from "./MakerRouteList";

vi.mock("./engine", () => ({ getSeedPhrase: vi.fn() }));

vi.mock("./store", async () => {
  const { useSelector } = await import("react-redux");
  return { useBrowserSelector: useSelector };
});

describe("BrowserSettingsPanel", () => {
  it("keeps network settings but does not render maker selection or routes", () => {
    const store = configureStore({
      reducer: { browserTaker: browserTakerReducer, rpc: rpcReducer },
    });
    const markup = renderToStaticMarkup(
      <Provider store={store}>
        <BrowserSettingsPanel />
      </Provider>,
    );

    expect(markup).toContain('data-testid="esplora-url"');
    expect(markup).toContain('data-testid="sync-server-urls"');
    expect(markup).toContain('data-testid="xmr-node"');
    expect(markup).toContain("Monero lock confirmations");
    expect(markup).not.toContain('data-testid="maker-addr"');
    expect(markup).not.toContain('data-testid="maker-relay-routes"');
    expect(markup).not.toContain(
      deploymentMaker(store.getState().browserTaker.network).address,
    );
  });
});

describe("MakerRouteList", () => {
  it("shows every address that is added to the swarm", () => {
    const addresses = [
      "/dns4/guard.example/tcp/443/wss/relay1",
      "/dns4/guard.example/tcp/443/wss/relay2",
      "/dns4/guard.example/tcp/443/wss/relay3",
    ];
    const markup = renderToStaticMarkup(
      <MakerRouteList
        maker={{ label: "maker", address: addresses[0], addresses }}
      />,
    );

    expect(markup).toContain("All 3 relay routes are added to the swarm");
    addresses.forEach((address, index) => {
      expect(markup).toContain(`data-testid="maker-relay-route-${index + 1}"`);
      expect(markup).toContain(address);
    });
  });
});

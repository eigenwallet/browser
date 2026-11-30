import { BitcoinNetwork } from "gui-shared/models";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it.each([BitcoinNetwork.Mainnet, BitcoinNetwork.Testnet])(
  "uses the deployment's default maker on %s as immutable deployment configuration",
  async (network) => {
    const address =
      "/dns4/asb.example.org/tcp/443/wss/p2p/12D3KooWGAWDhDe68B89EScNMAR8XNzVSt8uMMWn8pwse6T2U68K";
    vi.stubEnv("VITE_MAKER_ADDRESS", address);
    vi.stubEnv("VITE_NETWORK", network);
    vi.resetModules();
    const { BUILD_NETWORK } = await import("@/shared/lib/buildNetwork");
    const { browserSettingsSlice, selectEndpoints } = await import(
      "./browserSettingsSlice"
    );
    const reducer = browserSettingsSlice.reducer;
    const state = reducer(undefined, { type: "init" });
    expect(BUILD_NETWORK).toBe(network);
    expect(selectEndpoints({ browserSettings: state }).maker).toBe(address);
    expect(state.endpoints[network]).not.toHaveProperty("maker");
    const selected = address.replace("asb.example.org", "other.example.org");
    const stale = {
      ...state,
      endpoints: {
        ...state.endpoints,
        [network]: { ...state.endpoints[network], maker: selected },
      },
    };
    expect(selectEndpoints({ browserSettings: stale }).maker).toBe(address);
    expect(
      selectEndpoints({
        browserSettings: reducer(state, {
          type: "browserSettings/setMaker",
          payload: selected,
        }),
      }).maker,
    ).toBe(address);
  },
);

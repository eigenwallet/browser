import { BitcoinNetwork } from "gui-shared/models";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it.each([BitcoinNetwork.Mainnet, BitcoinNetwork.Testnet])(
  "uses the deployment's default maker on %s without preventing user selection",
  async (network) => {
    const address =
      "/dns4/asb.example.org/tcp/443/wss/p2p/12D3KooWGAWDhDe68B89EScNMAR8XNzVSt8uMMWn8pwse6T2U68K";
    vi.stubEnv("VITE_MAKER_ADDRESS", address);
    vi.stubEnv("VITE_NETWORK", network);
    vi.resetModules();
    const { default: reducer, setMaker } = await import("./browserTakerSlice");
    const state = reducer(undefined, { type: "init" });
    expect(state.network).toBe(network);
    expect(state.endpoints[network].maker).toBe(address);
    const selected = address.replace("asb.example.org", "other.example.org");
    expect(reducer(state, setMaker(selected)).endpoints[network].maker).toBe(selected);
  },
);

it("keeps the known-maker defaults for local builds without an override", async () => {
  vi.stubEnv("VITE_MAKER_ADDRESS", undefined);
  vi.resetModules();
  const { default: reducer, KNOWN_MAKERS } = await import("./browserTakerSlice");
  const state = reducer(undefined, { type: "init" });
  for (const network of [BitcoinNetwork.Mainnet, BitcoinNetwork.Testnet]) {
    expect(state.endpoints[network].maker).toBe(KNOWN_MAKERS[network][0].address);
  }
});

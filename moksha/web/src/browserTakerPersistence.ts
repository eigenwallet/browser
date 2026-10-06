import { BitcoinNetwork } from "gui-shared/models";
import type { PersistedState } from "redux-persist";
import { KNOWN_MAKERS, type NetworkEndpoints } from "./browserTakerSlice";

export const PREVIOUS_DEFAULT_MAINNET_MAKERS = [
  "/dns4/relay.mikaswap.com/tcp/443/wss/p2p/12D3KooWJPgHZHL7v4GWvNkv5SuGA9ToBiACwetFrmtLPJysiZF5",
  "/dns4/swap.0xhaha.com/tcp/443/wss/p2p/12D3KooWR7p9R73VEBRPYtWa17Nvm95unfSbSjZPZ9oZJm8ui7v4",
];

export const RETIRED_UNGUARDED_TESTNET_MAKER =
  "/dns4/testnet-asb-local.eigenwallet.org/tcp/443/wss/p2p/12D3KooWAX3BiUknQQpSKAEN4NQWnz6ikD1JSEnRidcn1NaUm6Vd";

export const RETIRED_DIRECT_TESTNET_MAKER =
  "/dns4/testnet-asb-local.eigenwallet.org/tcp/443/x-parity-wss/%2F.well-known%2Fmoksha-captcha%2Fv1/p2p/12D3KooWAX3BiUknQQpSKAEN4NQWnz6ikD1JSEnRidcn1NaUm6Vd";

export const RETIRED_RELAY_TESTNET_MAKER =
  "/dns4/testnet-asb-relay-1.eigenwallet.org/tcp/443/x-parity-wss/%2F.well-known%2Fmoksha-captcha%2Fv1/p2p/12D3KooWPzWxJGK7gXoADesLHbxMzzGyPmNJnLCsXjScWiNice5f/p2p-circuit/p2p/12D3KooWAX3BiUknQQpSKAEN4NQWnz6ikD1JSEnRidcn1NaUm6Vd";

export const RETIRED_SHARED_TUNNEL_RELAY_TESTNET_MAKER =
  "/dns4/hermes.eigenwallet.org/tcp/443/x-parity-wss/%2Frelay1/p2p/12D3KooWPzWxJGK7gXoADesLHbxMzzGyPmNJnLCsXjScWiNice5f/p2p-circuit/p2p/12D3KooWAX3BiUknQQpSKAEN4NQWnz6ikD1JSEnRidcn1NaUm6Vd";

export const RETIRED_SEPARATE_HOST_TESTNET_MAKER =
  "/dns4/testnet-asb-local.eigenwallet.org/tcp/443/x-parity-wss/%2F.well-known%2Fmoksha-captcha%2Fv1/p2p/12D3KooWGAWDhDe68B89EScNMAR8XNzVSt8uMMWn8pwse6T2U68K";

export const RETIRED_RELAY_TESTNET_MAKERS = [
  RETIRED_RELAY_TESTNET_MAKER,
  "/dns4/testnet-asb-relay-2.eigenwallet.org/tcp/443/x-parity-wss/%2F.well-known%2Fmoksha-captcha%2Fv1/p2p/12D3KooWGnuxjDR5fueAwPz6QFngWextNcmeiNLbKZJuejZcqwzh/p2p-circuit/p2p/12D3KooWAX3BiUknQQpSKAEN4NQWnz6ikD1JSEnRidcn1NaUm6Vd",
  "/dns4/testnet-asb-relay-3.eigenwallet.org/tcp/443/x-parity-wss/%2F.well-known%2Fmoksha-captcha%2Fv1/p2p/12D3KooWSARxg28aJgYbms7JUhyy9yHUmSvvzYDRnXKDC1nrFQ5n/p2p-circuit/p2p/12D3KooWAX3BiUknQQpSKAEN4NQWnz6ikD1JSEnRidcn1NaUm6Vd",
];

type PersistedBrowserTakerState = NonNullable<PersistedState> & {
  endpoints?: Partial<Record<BitcoinNetwork, NetworkEndpoints>>;
};

export function migrateDefaultMakers(state: PersistedState): PersistedState {
  if (state == null) return state;

  const persisted = state as PersistedBrowserTakerState;
  const mainnet = persisted.endpoints?.[BitcoinNetwork.Mainnet];
  const testnet = persisted.endpoints?.[BitcoinNetwork.Testnet];
  const replaceMainnet = PREVIOUS_DEFAULT_MAINNET_MAKERS.includes(
    mainnet?.maker ?? "",
  );
  const replaceTestnet = [
    RETIRED_UNGUARDED_TESTNET_MAKER,
    RETIRED_DIRECT_TESTNET_MAKER,
    ...RETIRED_RELAY_TESTNET_MAKERS,
    RETIRED_SHARED_TUNNEL_RELAY_TESTNET_MAKER,
    RETIRED_SEPARATE_HOST_TESTNET_MAKER,
  ].includes(testnet?.maker ?? "");
  if (!replaceMainnet && !replaceTestnet) {
    return state;
  }

  return {
    ...persisted,
    endpoints: {
      ...persisted.endpoints,
      ...(replaceMainnet
        ? {
            [BitcoinNetwork.Mainnet]: {
              ...mainnet,
              maker: KNOWN_MAKERS[BitcoinNetwork.Mainnet][0].address,
            },
          }
        : {}),
      ...(replaceTestnet
        ? {
            [BitcoinNetwork.Testnet]: {
              ...testnet,
              maker: KNOWN_MAKERS[BitcoinNetwork.Testnet][0].address,
            },
          }
        : {}),
    },
  } as PersistedState;
}

import { BitcoinNetwork } from "gui-shared/models";
import type { PersistedState } from "redux-persist";
import { describe, expect, it } from "vitest";
import {
  RETIRED_DIRECT_TESTNET_MAKER,
  RETIRED_RELAY_TESTNET_MAKER,
  RETIRED_SHARED_TUNNEL_RELAY_TESTNET_MAKER,
  RETIRED_SEPARATE_HOST_TESTNET_MAKER,
  RETIRED_RELAY_TESTNET_MAKERS,
  RETIRED_UNGUARDED_TESTNET_MAKER,
  PREVIOUS_DEFAULT_MAINNET_MAKERS,
  migrateDefaultMakers,
} from "./browserTakerPersistence";
import browserTakerReducer, { KNOWN_MAKERS } from "./browserTakerSlice";

function persistedWithMaker(
  network: BitcoinNetwork,
  maker: string,
): PersistedState {
  const initial = browserTakerReducer(undefined, { type: "initial" });
  return {
    endpoints: {
      ...initial.endpoints,
      [network]: {
        ...initial.endpoints[network],
        maker,
      },
    },
    syncServers: initial.syncServers,
    _persist: { version: -1, rehydrated: false },
  } as PersistedState;
}

const persistedWithTestnetMaker = (maker: string) =>
  persistedWithMaker(BitcoinNetwork.Testnet, maker);

describe("browser taker persistence migrations", () => {
  it("moves the retired unguarded default onto the current default", () => {
    const state = persistedWithTestnetMaker(RETIRED_UNGUARDED_TESTNET_MAKER);
    const migrated = migrateDefaultMakers(
      state,
    ) as NonNullable<PersistedState> & {
      endpoints: Record<BitcoinNetwork, { maker: string }>;
    };

    expect(migrated.endpoints[BitcoinNetwork.Testnet].maker).toBe(
      KNOWN_MAKERS[BitcoinNetwork.Testnet][0].address,
    );
    expect(migrated.endpoints[BitcoinNetwork.Mainnet]).toBe(
      (state as typeof migrated).endpoints[BitcoinNetwork.Mainnet],
    );
  });

  it("moves the retired guarded direct address onto the current default", () => {
    const state = persistedWithTestnetMaker(RETIRED_DIRECT_TESTNET_MAKER);
    const migrated = migrateDefaultMakers(
      state,
    ) as NonNullable<PersistedState> & {
      endpoints: Record<BitcoinNetwork, { maker: string }>;
    };

    expect(migrated.endpoints[BitcoinNetwork.Testnet].maker).toBe(
      KNOWN_MAKERS[BitcoinNetwork.Testnet][0].address,
    );
  });

  it("moves the retired separate-host guard address onto the current default", () => {
    const state = persistedWithTestnetMaker(
      RETIRED_SEPARATE_HOST_TESTNET_MAKER,
    );
    const migrated = migrateDefaultMakers(
      state,
    ) as NonNullable<PersistedState> & {
      endpoints: Record<BitcoinNetwork, { maker: string }>;
    };

    expect(migrated.endpoints[BitcoinNetwork.Testnet].maker).toBe(
      KNOWN_MAKERS[BitcoinNetwork.Testnet][0].address,
    );
  });

  it("moves the retired circuit relay route onto the current default", () => {
    const state = persistedWithTestnetMaker(RETIRED_RELAY_TESTNET_MAKER);
    const migrated = migrateDefaultMakers(
      state,
    ) as NonNullable<PersistedState> & {
      endpoints: Record<BitcoinNetwork, { maker: string }>;
    };

    expect(migrated.endpoints[BitcoinNetwork.Testnet].maker).toBe(
      KNOWN_MAKERS[BitcoinNetwork.Testnet][0].address,
    );
  });

  it("moves the retired shared-tunnel relay route onto the current default", () => {
    const state = persistedWithTestnetMaker(
      RETIRED_SHARED_TUNNEL_RELAY_TESTNET_MAKER,
    );
    const migrated = migrateDefaultMakers(
      state,
    ) as NonNullable<PersistedState> & {
      endpoints: Record<BitcoinNetwork, { maker: string }>;
    };

    expect(migrated.endpoints[BitcoinNetwork.Testnet].maker).toBe(
      KNOWN_MAKERS[BitcoinNetwork.Testnet][0].address,
    );
  });

  it("moves every retired circuit relay route onto the current default", () => {
    for (const relay of RETIRED_RELAY_TESTNET_MAKERS) {
      const state = persistedWithTestnetMaker(relay);
      const migrated = migrateDefaultMakers(
        state,
      ) as NonNullable<PersistedState> & {
        endpoints: Record<BitcoinNetwork, { maker: string }>;
      };

      expect(migrated.endpoints[BitcoinNetwork.Testnet].maker).toBe(
        KNOWN_MAKERS[BitcoinNetwork.Testnet][0].address,
      );
    }
  });

  it("preserves a custom testnet maker", () => {
    const state = persistedWithTestnetMaker(
      "/dns4/custom.example/tcp/443/wss/p2p/custom",
    );

    expect(migrateDefaultMakers(state)).toBe(state);
  });

  it.each(PREVIOUS_DEFAULT_MAINNET_MAKERS)(
    "moves the previous mainnet default %s to the current default",
    (previous) => {
      const state = persistedWithMaker(
        BitcoinNetwork.Mainnet,
        previous,
      ) as NonNullable<PersistedState> & {
        endpoints: Record<BitcoinNetwork, { maker: string }>;
      };

      const migrated = migrateDefaultMakers(state) as typeof state;

      expect(migrated.endpoints[BitcoinNetwork.Mainnet].maker).toBe(
        KNOWN_MAKERS[BitcoinNetwork.Mainnet][0].address,
      );
      expect(migrated.endpoints[BitcoinNetwork.Testnet]).toBe(
        state.endpoints[BitcoinNetwork.Testnet],
      );
    },
  );

  it("preserves a custom mainnet maker", () => {
    const state = persistedWithMaker(
      BitcoinNetwork.Mainnet,
      "/dns4/custom.example/tcp/443/wss/p2p/custom",
    );

    expect(migrateDefaultMakers(state)).toBe(state);
  });
});

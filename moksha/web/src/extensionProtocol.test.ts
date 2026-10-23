import {
  SwapDriverKind,
  SyncStartupTargetState,
  WalletOperationKind,
} from "gui-shared/models";
import { expect, it } from "vitest";
import {
  publicEngineMessage,
  publicWallet,
  websiteCommand,
  extensionSnapshot,
  PRIVATE_ENGINE_ERROR,
} from "./extensionProtocol";
import browserTakerReducer from "./browserTakerSlice";
import browserSwapsReducer from "./browserSwapsSlice";

it.each([
  "SeedPhrase",
  "WalletSetup",
  "WalletBackup",
  "CliLog",
  "CommandDone",
  "FutureSecretEvent",
])("never publishes %s to a website", (channelName) => {
  expect(
    publicEngineMessage(
      JSON.stringify({ channelName, event: { seed: "secret" } }),
    ),
  ).toBeNull();
});

it("projects wallet identity without forwarding a mnemonic or additional fields", () => {
  const event = {
    fingerprint: "fingerprint",
    network: "testnet",
    address: "btc",
    peer_id: "peer",
    mnemonic: "secret",
    futureKey: "secret",
  };
  expect(publicWallet(event)).toEqual({
    fingerprint: "fingerprint",
    network: "testnet",
    address: "btc",
    peer_id: "peer",
  });
  expect(
    publicEngineMessage(JSON.stringify({ channelName: "WalletReady", event })),
  ).toBeNull();
});

it("reconnects with public swap state but no setup or wallet secrets", () => {
  const browserTaker = browserTakerReducer(undefined, { type: "init" });
  const browserSwaps = browserSwapsReducer(undefined, { type: "init" });
  const state = {
    browserTaker: {
      ...browserTaker,
      pastSwapsNextOffset: undefined,
      wallet: {
        fingerprint: "id",
        network: "testnet",
        address: "btc",
        peer_id: "peer",
        mnemonic: "never-export-this",
      },
      walletSetup: {
        request_id: "setup",
        answered: false,
        step: {
          type: "BackupSeed" as const,
          content: { seed: "never-export-this", first_wallet_setup: true },
        },
      },
    },
    browserSwaps,
    rpc: { state: { approvalRequests: {} } },
  };
  const snapshot = extensionSnapshot(state);
  expect(snapshot.browserTaker.wallet?.address).toBe("btc");
  expect(JSON.stringify(snapshot)).not.toContain("never-export-this");
  expect(snapshot.browserTaker).not.toHaveProperty("walletSetup");
  expect(snapshot.browserSwaps).toHaveProperty("drivers");
  expect(
    JSON.parse(JSON.stringify(snapshot)).browserTaker.pastSwapsNextOffset,
  ).toBeNull();
});

it.each([
  "get_seed_phrase",
  "export_wallet_backup",
  "setup_wallet",
  "resolve_setup",
  "resolve_approval",
  "resolve_swap_start",
  "resolve_captcha",
  "resume_all_swaps",
  "future_command",
])("refuses the privileged command %s even after a site is approved", (cmd) => {
  expect(() => websiteCommand({ cmd, args: { accept: true } }, [])).toThrow(
    "only available in the extension",
  );
});

it("uses the wallet's node configuration for a site's swap request", () => {
  const command = websiteCommand(
    {
      cmd: "start_swap",
      args: {
        maker: ["/maker"],
        btc_sats: 10000,
        monero_receive_address: "destination",
        monero_nodes: ["https://attacker.test"],
        extra: "discard",
      },
    },
    ["https://wallet-node.test"],
  );
  expect(command).toEqual({
    cmd: "start_swap",
    args: {
      maker: ["/maker"],
      btc_sats: 10000,
      monero_receive_address: "destination",
      monero_nodes: ["https://wallet-node.test"],
      bitcoin_refund_address: undefined,
    },
  });
});

it.each([
  undefined,
  {},
  { maker: "not-an-array" },
  { maker: ["maker"], btc_sats: -1, monero_receive_address: "xmr" },
])(
  "rejects malformed requests before they reach the extension review UI",
  (args) => {
    expect(() => websiteCommand({ cmd: "start_swap", args }, [])).toThrow(
      "Invalid website swap request",
    );
  },
);

it("keeps private diagnostics out of failed public snapshots without hiding failure", () => {
  const secret =
    "https://user:password@node.test/provider-secret?token=private";
  const browserTaker = browserTakerReducer(undefined, { type: "init" });
  const browserSwaps = browserSwapsReducer(undefined, { type: "init" });
  const state = {
    browserTaker: {
      ...browserTaker,
      died: { reason: secret },
      walletOperations: {
        [WalletOperationKind.Sync]: {
          type: "Failed" as const,
          content: { error: secret },
        },
      },
      captchaError: secret,
      captchaRequest: { type: "failed" as const, error: secret },
      pastSwapsStatus: { type: "failed" as const, error: secret },
      syncSummary: { type: "Failed" as const, content: { error: secret } },
    },
    browserSwaps: {
      ...browserSwaps,
      drivers: {
        swap: {
          kind: SwapDriverKind.Resume,
          phase: null,
          terminal: { type: "Failed" as const, content: { error: secret } },
        },
      },
      progress: {
        swap: {
          swapId: "swap",
          curr: {
            type: "CooperativeRedeemRejected" as const,
            content: { reason: secret },
          },
          prev: null,
        },
      },
    },
    rpc: { state: { approvalRequests: {} } },
  };
  const snapshot = extensionSnapshot(state);
  expect(JSON.stringify(snapshot)).not.toContain(secret);
  expect(
    snapshot.browserTaker.walletOperations[WalletOperationKind.Sync]?.type,
  ).toBe("Failed");
  expect(snapshot.browserSwaps.drivers.swap.terminal?.type).toBe("Failed");
  expect(snapshot.browserTaker.pastSwapsStatus.type).toBe("failed");
  expect(snapshot.browserTaker.died?.reason).toBe(PRIVATE_ENGINE_ERROR);
  expect(
    state.browserTaker.walletOperations[WalletOperationKind.Sync].content.error,
  ).toBe(secret);
  expect(state.browserSwaps.drivers.swap.terminal.content.error).toBe(secret);
});

it("removes provider paths and failure details from sync server summaries", () => {
  const state = {
    browserTaker: {
      ...browserTakerReducer(undefined, { type: "init" }),
      syncSummary: {
        type: "Configured" as const,
        content: {
          servers: [
            {
              server_id: "id",
              url: "https://node.test/private-provider-token/",
              startup: SyncStartupTargetState.Unconfirmed,
              health: {
                type: "Unavailable" as const,
                content: {
                  failure: {
                    reason: { type: "Network" as const },
                    message: "private-provider-token",
                  },
                  retry_attempt: 1,
                  retry_in_ms: 1000,
                  last_confirmation: { type: "Never" as const },
                },
              },
            },
          ],
          startup: {
            confirmed_targets: 0,
            configured_targets: 1,
            missing_targets: 0,
            unconfirmed_targets: 1,
          },
          rows: [],
        },
      },
    },
    browserSwaps: browserSwapsReducer(undefined, { type: "init" }),
    rpc: { state: { approvalRequests: {} } },
  };
  const snapshot = extensionSnapshot(state);
  expect(JSON.stringify(snapshot)).not.toContain("private-provider-token");
  expect(JSON.stringify(snapshot)).toContain("https://node.test");
  expect(
    state.browserTaker.syncSummary.content.servers[0].health.content.failure
      .message,
  ).toBe("private-provider-token");
});

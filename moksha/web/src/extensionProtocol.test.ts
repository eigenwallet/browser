import {
  SwapDriverKind,
  SwapTransactionKind,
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
  publicEngineError,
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

it("keeps the wallet's transactions from a site", () => {
  expect(() =>
    websiteCommand({ cmd: "list_wallet_transactions" }, []),
  ).toThrow();

  const browserTaker = browserTakerReducer(undefined, { type: "init" });
  const snapshot = extensionSnapshot({
    browserTaker: {
      ...browserTaker,
      pastSwaps: [
        {
          swap_id: "swap",
          btc_amount: 1,
          xmr_amount: 1,
          state_name: "done",
          finished_at_micros: 1,
          transactions: [
            { kind: SwapTransactionKind.BitcoinLock, txid: "private-txid" },
          ],
        },
      ],
    },
    browserSwaps: browserSwapsReducer(undefined, { type: "init" }),
    rpc: { state: { approvalRequests: {} } },
  } as never);

  expect(snapshot.browserTaker).not.toHaveProperty("walletTransactions");
  expect(JSON.stringify(snapshot)).not.toContain("private-txid");
});

it.each([
  "The maker is unavailable after CAPTCHA authorization",
  "The maker did not finish CAPTCHA verification in time",
  "The maker connection closed before CAPTCHA verification finished",
])("tells a site the maker's fixed error: %s", (message) => {
  expect(publicEngineError(`Could not connect: ${message}: ${message}`)).toBe(
    message,
  );
});

it("keeps every other engine error from a site", () => {
  expect(publicEngineError("Could not open /Users/me/wallet.db")).toBe(
    PRIVATE_ENGINE_ERROR,
  );
});

it("keeps dial errors from a site but not the connection state", () => {
  const message = (change: object) =>
    JSON.stringify({
      channelName: "PeerConnection",
      event: { peer_id: "peer", change },
    });

  expect(
    publicEngineMessage(
      message({ type: "DialError", content: "/dns4/private.example failed" }),
    ),
  ).toBeNull();
  const connection = message({ type: "Connection", content: "Connected" });
  expect(publicEngineMessage(connection)).toBe(connection);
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

it("sends the addresses that the review shows and the engine uses", () => {
  const command = websiteCommand(
    {
      cmd: "start_swap",
      args: {
        maker: ["/maker"],
        btc_sats: 10000,
        monero_receive_address: " destination\n",
        bitcoin_refund_address: "   ",
      },
    },
    [],
  );
  expect(command).toMatchObject({
    args: {
      monero_receive_address: "destination",
      bitcoin_refund_address: undefined,
    },
  });
});

it.each([
  undefined,
  {},
  { maker: "not-an-array" },
  { maker: ["maker"], btc_sats: -1, monero_receive_address: "xmr" },
  { maker: ["maker"], btc_sats: 1, monero_receive_address: "  " },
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
          quote: null,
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

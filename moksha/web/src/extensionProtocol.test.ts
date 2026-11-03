import {
  ApolloSwapState,
  type BidQuote,
  SwapDriverKind,
  SwapTransactionKind,
  SyncStartupTargetState,
  WalletOperationKind,
} from "gui-shared/models";
import { expect, it } from "vitest";
import {
  checkMakerAmount,
  publicEngineMessage,
  publicWallet,
  websiteCommand,
  extensionSnapshot,
  PRIVATE_ENGINE_ERROR,
  publicEngineError,
} from "./extensionProtocol";
import browserTakerReducer, { apolloStatusReceived } from "./browserTakerSlice";
import browserSwapsReducer from "./browserSwapsSlice";
import { WebsiteRequestRefused } from "./websiteControl";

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

it("keeps the on-chain backup status from a site", () => {
  expect(() => websiteCommand({ cmd: "apollo_status" }, [])).toThrow();

  const browserTaker = browserTakerReducer(
    undefined,
    apolloStatusReceived({
      swaps: [{ swap_id: "swap", state: ApolloSwapState.Confirmed }],
    }),
  );
  const snapshot = extensionSnapshot({
    browserTaker: { ...browserTaker, pastSwapsNextOffset: undefined },
    browserSwaps: browserSwapsReducer(undefined, { type: "init" }),
    rpc: { state: { approvalRequests: {} } },
  });
  expect(snapshot.browserTaker).not.toHaveProperty("apolloStatus");
  expect(snapshot.browserTaker).not.toHaveProperty("apolloStatusStatus");
  expect(JSON.stringify(snapshot)).not.toContain("swap");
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

it("keeps the origin and the refund address of a swap from every site", () => {
  const snapshot = extensionSnapshot({
    browserTaker: browserTakerReducer(undefined, { type: "init" }),
    browserSwaps: {
      ...browserSwapsReducer(undefined, { type: "init" }),
      startFlows: {
        flow: {
          swap_id: "swap",
          request: {
            flow_id: "flow",
            request_id: "request",
            answered: false,
            step: {
              type: "Approve",
              content: {
                details: { swap_id: "swap" } as never,
                context: {
                  website_origin: "https://other-site.test",
                  bitcoin_refund_address: "private-refund-address",
                },
                expiration_ts: 1,
              },
            },
          },
        },
      },
    },
    rpc: { state: { approvalRequests: {} } },
  } as never);

  const text = JSON.stringify(snapshot);
  expect(text).not.toContain("other-site.test");
  expect(text).not.toContain("private-refund-address");
  expect(snapshot.browserSwaps.startFlows.flow.request.step.type).toBe(
    "Approve",
  );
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
      monero_nodes: ["https://wallet-node.test"],
    },
  });
});

it.each([
  { monero_receive_address: "attacker" },
  { bitcoin_refund_address: "attacker" },
  { monero_receive_address: "" },
])("refuses a website that chooses a swap address: %j", (address) => {
  expect(() =>
    websiteCommand(
      {
        cmd: "start_swap",
        args: { maker: ["/maker"], btc_sats: 10000, ...address },
      },
      [],
    ),
  ).toThrow(WebsiteRequestRefused);
});

it.each([
  ["below", 999],
  ["above", 2_001],
])("refuses an amount %s the maker's quote", (_, sats) => {
  const quotes = {
    peer: { price: 1, min_quantity: 1_000, max_quantity: 2_000 },
  } as unknown as Record<string, BidQuote>;
  expect(() =>
    checkMakerAmount(["/dns4/maker/p2p/peer"], sats, quotes),
  ).toThrow(`The maker accepts between 1000 and 2000 sats, not ${sats}.`);
  expect(() =>
    checkMakerAmount(["/dns4/maker/p2p/peer"], 1_500, quotes),
  ).not.toThrow();
});

it("refuses an amount with no quote to check it against", () => {
  expect(() => checkMakerAmount(["/dns4/maker/p2p/peer"], 1, {})).toThrow(
    WebsiteRequestRefused,
  );
});

it.each([
  undefined,
  {},
  { maker: "not-an-array" },
  { maker: ["maker"], btc_sats: -1 },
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
              whitelist_pending: true,
              quota_exceeded: false,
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
    snapshot.browserTaker.syncSummary?.type === "Configured" &&
      snapshot.browserTaker.syncSummary.content.servers[0].whitelist_pending,
  ).toBe(true);
  expect(
    state.browserTaker.syncSummary.content.servers[0].health.content.failure
      .message,
  ).toBe("private-provider-token");
});

it("gives a website none of the swap's addresses", () => {
  const monero = "monero-address-of-the-person";
  const refund = "bitcoin-refund-of-the-person";
  const pool = [{ address: monero, percentage: 1, label: "user address" }];
  const details = {
    btc_lock_amount: 10_000,
    btc_network_fee: 100,
    xmr_receive_amount: 1_000_000,
    monero_receive_pool: pool,
    swap_id: "swap",
    btc_amnesty_amount: 0,
    has_full_refund_signature: true,
    cancel_timelock: 20,
    punish_timelock: 40,
  };
  const browserTaker = browserTakerReducer(undefined, { type: "init" });
  const browserSwaps = browserSwapsReducer(undefined, { type: "init" });
  const snapshot = extensionSnapshot({
    browserTaker: {
      ...browserTaker,
      endpoints: {
        ...browserTaker.endpoints,
        [browserTaker.network]: {
          ...browserTaker.endpoints[browserTaker.network],
          moneroAddress: monero,
          bitcoinRefundAddress: refund,
        },
      },
    },
    browserSwaps: {
      ...browserSwaps,
      approvedDetails: { swap: details },
      startFlows: {
        flow: {
          swap_id: "swap",
          request: {
            flow_id: "flow",
            answered: false,
            step: {
              type: "Approve",
              content: {
                details,
                context: {
                  website_origin: "https://site.test",
                  bitcoin_refund_address: refund,
                },
                expiration_ts: 1,
              },
            },
          },
        },
      },
      progress: {
        swap: {
          curr: {
            type: "XmrRedeemed",
            content: { xmr_redeem_txids: ["tx"], xmr_receive_pool: pool },
          },
          prev: {
            type: "XmrRedeemPublished",
            content: {
              xmr_redeem_txids: ["tx"],
              xmr_receive_pool: pool,
              xmr_redeem_tx_hex: "00",
            },
          },
        },
      },
    } as unknown as typeof browserSwaps,
    rpc: {
      state: {
        approvalRequests: {
          offer: {
            request_id: "offer",
            request: { type: "LockBitcoin", content: details },
            request_status: { state: "Pending", content: { expiration_ts: 1 } },
          },
        },
      },
    },
  });

  const sent = JSON.stringify(snapshot);
  expect(sent).not.toContain(monero);
  expect(sent).not.toContain(refund);
  expect(snapshot.approvals.offer.request.content).toMatchObject({
    xmr_receive_amount: 1_000_000,
    monero_receive_pool: [],
  });
});

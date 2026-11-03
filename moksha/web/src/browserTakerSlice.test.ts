import { deploymentMaker } from "./siteMaker";
import {
  BitcoinLockEstimatePurpose,
  BitcoinNetwork,
  ConnectionStatus,
  StorageIssueReason,
  StorageKeyClass,
  type PastSwap,
  type ResumableSwap,
  type SyncSummary,
  WalletOperationKind,
  type WalletSetupRequest,
  ApolloSwapState,
} from "gui-shared/models";
import { describe, expect, it } from "vitest";
import defaultMoneroNodes from "../../default-monero-nodes.json";
import browserTakerReducer, {
  PERSISTED_BROWSER_TAKER_FIELDS,
  bitcoinLockEstimateReceived,
  bitcoinLockEstimateRequested,
  bitcoinWalletStatusReceived,
  setBitcoinAmountInput,
  captchaAvailableReceived,
  captchaChallengeReceived,
  captchaFinished,
  captchaRequestSettled,
  makerDialAddresses,
  makerQuoteReceived,
  makerSubscribed,
  makerSubscriptionCommandCompleted,
  makerSubscriptionFailed,
  makerSubscriptionRequested,
  makerSubscriptionRetryRequested,
  peerConnectionStatusReceived,
  pastSwapsFailed,
  pastSwapsReceived,
  pastSwapsRequested,
  pastSwapsSucceeded,
  resumableSwapsFailed,
  resumableSwapsReceived,
  resumableSwapsRequested,
  resumableSwapsSucceeded,
  resetSettings,
  engineQueriesStopped,
  apolloStatusRequested,
  apolloStatusReceived,
  setOnChainBackup,
  syncSummaryReceived,
  setSyncServers,
  setMoneroAddress,
  setBitcoinRefundAddress,
  swapTutorialFinished,
  swapTutorialPostponed,
  redialScheduledReceived,
  walletOperationStarted,
  walletOperationFinished,
  walletReady,
  walletSetupStepReceived,
  activeWalletCleared,
  activeWalletMissing,
  setupWalletCommand,
} from "./browserTakerSlice";
import browserSwapsReducer from "./browserSwapsSlice";
import { SWAP_TUTORIAL_POSTPONE_MS } from "./swapTutorial";
import { selectMakerOfferView } from "./makerOffer";
import type { BrowserRootState } from "./store";

describe("browserTakerReducer storage decisions", () => {
  it("initializes mainnet with all eight shared HTTPS Monero defaults", () => {
    const state = browserTakerReducer(undefined, { type: "init" });
    const nodes =
      state.endpoints[BitcoinNetwork.Mainnet].moneroNode.split("\n");

    expect(nodes).toEqual(defaultMoneroNodes.mainnet);
    expect(new Set(nodes).size).toBe(8);
    const operatorDomains = new Set(
      nodes.map((node) =>
        new URL(node).hostname.split(".").slice(-2).join("."),
      ),
    );
    expect(operatorDomains.size).toBeGreaterThanOrEqual(6);
    expect(nodes.every((node) => new URL(node).protocol === "https:")).toBe(
      true,
    );
  });

  it("uses only the deployment maker's routes", () => {
    for (const network of [BitcoinNetwork.Mainnet, BitcoinNetwork.Testnet]) {
      const state = browserTakerReducer(undefined, { type: "init" });
      expect(state.endpoints[network]).not.toHaveProperty("maker");
      expect(makerDialAddresses(network)).toEqual([
        deploymentMaker(network).address,
      ]);
    }
  });

  it("keeps an active CAPTCHA open when an HTTP offer arrives", () => {
    let state = readyWalletState();
    state = browserTakerReducer(
      state,
      makerSubscribed({
        maker: deploymentMaker(state.network).address,
        peer_id: "maker-peer",
      }),
    );
    const challenge = {
      request_id: "still-solving",
      site_key: "site-key",
      timeout_secs: 120,
      required: true,
      received_at_ms: 1_000,
    };
    state = browserTakerReducer(state, captchaChallengeReceived(challenge));
    state = browserTakerReducer(
      state,
      makerQuoteReceived({
        peer_id: "maker-peer",
        quote: {
          price: 0.005,
          min_quantity: 10_000,
          max_quantity: 1_000_000,
          refund_policy: { type: "FullRefund" },
        },
      }),
    );
    expect(state.captchaChallenges).toEqual([challenge]);
    state = browserTakerReducer(
      state,
      captchaFinished({
        request_id: challenge.request_id,
        resolution: {
          type: "Failed",
          content: "hCaptcha rejected the response",
        },
      }),
    );
    expect(state.captchaError).toBe("hCaptcha rejected the response");
  });

  it("finishes verified and cancelled parallel CAPTCHA dials independently", () => {
    let state = readyWalletState();
    const maker = deploymentMaker(state.network).address;
    state = browserTakerReducer(
      state,
      makerSubscribed({ maker, peer_id: "maker-peer" }),
    );
    state = browserTakerReducer(
      state,
      captchaChallengeReceived({
        request_id: "relay-1",
        site_key: "site-key",
        timeout_secs: 120,
        required: true,
        received_at_ms: 1_000,
      }),
    );
    state = browserTakerReducer(
      state,
      captchaChallengeReceived({
        request_id: "relay-2",
        site_key: "site-key",
        timeout_secs: 120,
        required: true,
        received_at_ms: 2_000,
      }),
    );
    state = browserTakerReducer(
      state,
      makerQuoteReceived({
        peer_id: "maker-peer",
        quote: {
          price: 0.005,
          min_quantity: 10_000,
          max_quantity: 1_000_000,
          refund_policy: { type: "FullRefund" },
        },
      }),
    );
    expect(state.captchaChallenges).toHaveLength(2);
    state = browserTakerReducer(
      state,
      captchaFinished({
        request_id: "relay-1",
        resolution: { type: "Verified" },
      }),
    );
    state = browserTakerReducer(
      state,
      captchaFinished({
        request_id: "relay-2",
        resolution: { type: "Cancelled" },
      }),
    );

    expect(state.captchaChallenges).toEqual([]);
    expect(state.captchaError).toBeNull();
  });

  it("does not let a late cancellation erase another CAPTCHA failure", () => {
    let state = readyWalletState();
    const challenge = {
      request_id: "required-captcha",
      site_key: "site-key",
      timeout_secs: 120,
      required: true,
      received_at_ms: 1_000,
    };
    state = browserTakerReducer(state, captchaChallengeReceived(challenge));
    state = browserTakerReducer(
      state,
      captchaFinished({
        request_id: challenge.request_id,
        resolution: { type: "Failed", content: "verification failed" },
      }),
    );
    state = browserTakerReducer(
      state,
      captchaFinished({
        request_id: challenge.request_id,
        resolution: { type: "Cancelled" },
      }),
    );
    expect(state.captchaError).toBe("verification failed");
  });

  it("queues concurrent CAPTCHA challenges and finishes only the addressed one", () => {
    let state = browserTakerReducer(
      undefined,
      captchaChallengeReceived({
        request_id: "captcha-1",
        site_key: "site-key",
        timeout_secs: 120,
        required: true,
        received_at_ms: 1_000,
      }),
    );
    state = browserTakerReducer(
      state,
      captchaChallengeReceived({
        request_id: "captcha-2",
        site_key: "site-key",
        timeout_secs: 120,
        required: true,
        received_at_ms: 2_000,
      }),
    );
    state = browserTakerReducer(
      state,
      captchaFinished({
        request_id: "captcha-1",
        resolution: { type: "Failed", content: "rejected" },
      }),
    );

    expect(state.captchaChallenges.map(({ request_id }) => request_id)).toEqual(
      ["captcha-2"],
    );
    expect(state.captchaError).toBe("rejected");
  });

  it("replaces a failed CAPTCHA when redialing produces a fresh challenge", () => {
    let state = browserTakerReducer(
      undefined,
      captchaChallengeReceived({
        request_id: "failed-captcha",
        site_key: "site-key",
        timeout_secs: 120,
        required: true,
        received_at_ms: 1_000,
      }),
    );
    state = browserTakerReducer(
      state,
      captchaFinished({
        request_id: "failed-captcha",
        resolution: { type: "Failed", content: "verification failed" },
      }),
    );
    state = browserTakerReducer(
      state,
      captchaChallengeReceived({
        request_id: "redial-captcha",
        site_key: "site-key",
        timeout_secs: 120,
        required: true,
        received_at_ms: 3_000,
      }),
    );

    expect(state.captchaError).toBeNull();
    expect(state.captchaChallenges).toEqual([
      {
        request_id: "redial-captcha",
        site_key: "site-key",
        timeout_secs: 120,
        required: true,
        received_at_ms: 3_000,
      },
    ]);
  });

  it("clears a CAPTCHA failure and maker subscription for an immediate retry", () => {
    let state = readyWalletState();
    const maker = deploymentMaker(state.network).address;
    state = browserTakerReducer(
      state,
      makerSubscribed({ maker, peer_id: "maker-peer" }),
    );
    state = browserTakerReducer(
      state,
      captchaFinished({
        request_id: "captcha",
        resolution: { type: "Failed", content: "connection closed" },
      }),
    );

    state = browserTakerReducer(state, makerSubscriptionRetryRequested());

    expect(state.captchaError).toBeNull();
    expect(state.makerSubscription).toBeNull();
  });

  it("ignores a Bitcoin fee estimate superseded by a newer query", () => {
    let state = browserTakerReducer(
      undefined,
      bitcoinLockEstimateRequested({
        purpose: BitcoinLockEstimatePurpose.Entered,
        request_id: "new-query",
      }),
    );
    state = browserTakerReducer(
      state,
      bitcoinLockEstimateReceived({
        query_id: "old-query",
        purpose: BitcoinLockEstimatePurpose.Entered,
        entered_sats: 100_000,
        lock_sats: 99_000,
        fee_sats: 1_000,
      }),
    );

    expect(
      state.bitcoinLockEstimates[BitcoinLockEstimatePurpose.Entered],
    ).toBeUndefined();
    expect(
      state.bitcoinLockEstimateStatus[BitcoinLockEstimatePurpose.Entered],
    ).toMatchObject({ type: "pending", request_id: "new-query" });
  });

  it("keeps sync servers persisted and scoped to the selected network", () => {
    const initial = browserTakerReducer(undefined, { type: "initial" });
    const selected = initial.network;
    const other =
      selected === BitcoinNetwork.Mainnet
        ? BitcoinNetwork.Testnet
        : BitcoinNetwork.Mainnet;
    const otherServers = initial.syncServers[other];

    const state = browserTakerReducer(
      initial,
      setSyncServers("https://one.example\nhttps://two.example"),
    );

    expect(state.syncServers[selected]).toBe(
      "https://one.example\nhttps://two.example",
    );
    expect(state.syncServers[other]).toBe(otherServers);
    expect(PERSISTED_BROWSER_TAKER_FIELDS).toEqual([
      "endpoints",
      "syncServers",
      "lastKnownBalance",
      "swapTutorial",
      "moneroLockConfirmations",
      "onChainBackup",
      "preferredSwapSite",
      "activeWallet",
    ]);
  });

  it("resets the selected network's settings without touching wallet or swap inputs", () => {
    const initial = browserTakerReducer(undefined, { type: "initial" });
    const network = initial.network;
    const other =
      network === BitcoinNetwork.Mainnet
        ? BitcoinNetwork.Testnet
        : BitcoinNetwork.Mainnet;
    const customized = {
      ...initial,
      bitcoinAmountInput: "0.123",
      moneroLockConfirmations: 10 as const,
      onChainBackup: true,
      captchaError: "old maker error",
      endpoints: {
        ...initial.endpoints,
        [network]: {
          ...initial.endpoints[network],
          esploraUrl: "https://custom.example/bitcoin",
          moneroNode: "https://custom.example/monero",
          moneroAddress: "keep payout address",
          bitcoinRefundAddress: "keep refund address",
        },
        [other]: {
          ...initial.endpoints[other],
          maker: "other custom maker",
        },
      },
      syncServers: {
        ...initial.syncServers,
        [network]: "https://custom.example/sync",
        [other]: "https://other.example/sync",
      },
    };

    const reset = browserTakerReducer(customized, resetSettings());

    expect(reset.endpoints[network]).toEqual({
      ...initial.endpoints[network],
      moneroAddress: "keep payout address",
      bitcoinRefundAddress: "keep refund address",
    });
    expect(reset.syncServers[network]).toBe(initial.syncServers[network]);
    expect(reset.endpoints[other]).toEqual(customized.endpoints[other]);
    expect(reset.syncServers[other]).toBe("https://other.example/sync");
    expect(reset.moneroLockConfirmations).toBe(initial.moneroLockConfirmations);
    expect(reset.onChainBackup).toBe(false);
    expect(reset.bitcoinAmountInput).toBe("0.123");
    expect(reset.wallet).toBe(customized.wallet);
    expect(reset.captchaError).toBe(customized.captchaError);
    expect(browserTakerReducer(reset, resetSettings())).toEqual(reset);
  });

  it("removes the white space of a pasted address", () => {
    const initial = browserTakerReducer(undefined, { type: "initial" });
    const withMonero = browserTakerReducer(
      initial,
      setMoneroAddress(" 53gEu GZUhP9\nJMEB\r\n "),
    );
    const withRefund = browserTakerReducer(
      withMonero,
      setBitcoinRefundAddress("tb1q6rz28 mcfaxtmd6v\n"),
    );

    expect(withRefund.endpoints[initial.network].moneroAddress).toBe(
      "53gEuGZUhP9JMEB",
    );
    expect(withRefund.endpoints[initial.network].bitcoinRefundAddress).toBe(
      "tb1q6rz28mcfaxtmd6v",
    );
  });

  it("owes the tutorial until it is postponed or finished", () => {
    const initial = browserTakerReducer(undefined, { type: "init" });
    expect(initial.swapTutorial).toEqual({ status: "pending" });

    const postponed = browserTakerReducer(
      initial,
      swapTutorialPostponed({ nowMs: 5_000 }),
    );
    expect(postponed.swapTutorial).toEqual({
      status: "postponed",
      showAfterMs: 5_000 + SWAP_TUTORIAL_POSTPONE_MS,
    });

    const finished = browserTakerReducer(postponed, swapTutorialFinished());
    expect(finished.swapTutorial).toEqual({ status: "finished" });
  });

  it("keeps ready and blocked resumable entries tagged", () => {
    const entries: ResumableSwap[] = [
      {
        type: "Ready",
        content: {
          swap_id: "ready-swap",
          btc_amount: 100_000,
          xmr_amount: 2_000_000_000_000,
          btc_lock_fee: 1_000,
          cancel_timelock: 20,
          punish_timelock: 40,
          state_name: "btc is locked",
          updated_at: "2026-08-10 12:00:00 UTC",
          warnings: [
            {
              key_class: StorageKeyClass.MakerPeer,
              reason: StorageIssueReason.ConcurrentValues,
            },
          ],
        },
      },
      {
        type: "Blocked",
        content: {
          swap_id: "blocked-swap",
          key_class: StorageKeyClass.MoneroAddress,
          reason: StorageIssueReason.ConcurrentValues,
        },
      },
    ];

    const state = browserTakerReducer(
      undefined,
      resumableSwapsReceived(entries),
    );

    expect(state.resumableSwaps).toEqual(entries);
    expect(state.resumableSwaps[0].type).toBe("Ready");
    expect(state.resumableSwaps[1].type).toBe("Blocked");
  });

  it("keeps local and replica synchronization state together", () => {
    const summary: SyncSummary = {
      type: "Configured",
      content: {
        servers: [],
        startup: {
          confirmed_targets: 1,
          configured_targets: 2,
          missing_targets: 1,
          unconfirmed_targets: 0,
        },
        rows: [
          {
            blob_id: "downloaded-blob",
            created_at_ms: 7,
            encrypted_size_bytes: 42,
            local: {
              type: "Applied",
              content: {
                authored_here: false,
                received_remotely: true,
              },
            },
            replicas: {
              confirmed_targets: 1,
              configured_targets: 2,
              missing_targets: 1,
              uploading_targets: 0,
              unconfirmed_targets: 0,
            },
            servers: [],
          },
        ],
      },
    };

    const state = browserTakerReducer(undefined, syncSummaryReceived(summary));

    expect(state.syncSummary).toEqual(summary);
    expect(state.syncSummary?.type).toBe("Configured");
    if (state.syncSummary?.type !== "Configured") {
      throw new Error("The configured synchronization summary was lost");
    }
    expect(state.syncSummary.content.rows[0].local.type).toBe("Applied");
    expect(state.syncSummary.content.rows[0].replicas.missing_targets).toBe(1);
  });

  it("records a rejected list instead of treating the empty list as success", () => {
    let state = browserTakerReducer(
      undefined,
      resumableSwapsRequested("request-1"),
    );
    state = browserTakerReducer(
      state,
      resumableSwapsFailed({
        request_id: "request-1",
        error: "database unavailable",
      }),
    );

    expect(state.resumableSwaps).toEqual([]);
    expect(state.resumableSwapsStatus).toEqual({
      type: "failed",
      error: "database unavailable",
    });
  });

  it("does not call a query ready until its data event arrived", () => {
    let state = browserTakerReducer(
      undefined,
      resumableSwapsRequested("request-1"),
    );
    state = browserTakerReducer(state, resumableSwapsSucceeded("request-1"));

    expect(state.resumableSwapsStatus).toEqual({
      type: "failed",
      error:
        "The engine completed the resumable-swap query without returning a list",
    });

    state = browserTakerReducer(state, resumableSwapsRequested("request-2"));
    state = browserTakerReducer(state, resumableSwapsReceived([]));
    state = browserTakerReducer(state, resumableSwapsSucceeded("request-2"));

    expect(state.resumableSwapsStatus).toEqual({ type: "ready" });
  });

  it("distinguishes unread history from a successfully read empty history", () => {
    let state = browserTakerReducer(undefined, { type: "initial" });
    expect(state.pastSwaps).toEqual([]);
    expect(state.pastSwapsStatus).toEqual({ type: "idle" });

    state = browserTakerReducer(state, pastSwapsRequested("history-1"));
    state = browserTakerReducer(
      state,
      pastSwapsReceived({ swaps: [], offset: 0 }),
    );
    state = browserTakerReducer(state, pastSwapsSucceeded("history-1"));

    expect(state.pastSwaps).toEqual([]);
    expect(state.pastSwapsStatus).toEqual({ type: "ready" });
  });

  it("retains a failed history query as a rendered retry state", () => {
    let state = browserTakerReducer(undefined, pastSwapsRequested("history-1"));
    state = browserTakerReducer(
      state,
      pastSwapsFailed({
        request_id: "history-1",
        error: "database unavailable",
      }),
    );

    expect(state.pastSwapsStatus).toEqual({
      type: "failed",
      error: "database unavailable",
    });
    expect(state.pastSwapsNextOffset).toBe(0);
  });

  it("appends paginated history through the oldest entry", () => {
    const newest = pastSwap("newest", 3);
    const middle = pastSwap("middle", 2);
    const oldest = pastSwap("oldest", 1);
    let state = browserTakerReducer(undefined, pastSwapsRequested("history-1"));
    state = browserTakerReducer(
      state,
      pastSwapsReceived({
        swaps: [newest, middle],
        offset: 0,
        next_offset: 2,
      }),
    );
    state = browserTakerReducer(state, pastSwapsSucceeded("history-1"));
    state = browserTakerReducer(state, pastSwapsRequested("history-2"));
    state = browserTakerReducer(
      state,
      pastSwapsReceived({
        swaps: [oldest],
        offset: 2,
      }),
    );
    state = browserTakerReducer(state, pastSwapsSucceeded("history-2"));

    expect(state.pastSwaps.map((swap) => swap.swap_id)).toEqual([
      "newest",
      "middle",
      "oldest",
    ]);
    expect(state.pastSwapsNextOffset).toBeUndefined();
    expect(state.pastSwapsStatus).toEqual({ type: "ready" });
  });

  it("invalidates wallet-scoped facts when Rust announces a new wallet", () => {
    let state = browserTakerReducer(
      undefined,
      bitcoinWalletStatusReceived({
        confirmed_sats: 10,
        pending_sats: 2,
        max_giveable_sats: 8,
        max_giveable_fee_sats: 2,
        chain_height: 42,
        address: "old-address",
      }),
    );
    state = browserTakerReducer(state, resumableSwapsReceived([]));
    state = browserTakerReducer(
      state,
      syncSummaryReceived({ type: "NotConfigured" }),
    );
    state = browserTakerReducer(
      state,
      apolloStatusReceived({
        swaps: [{ swap_id: "old-swap", state: ApolloSwapState.Published }],
      }),
    );
    state = browserTakerReducer(
      state,
      walletReady({
        mnemonic: "new seed",
        fingerprint: "new-wallet",
        address: "new-address",
        network: "testnet",
        peer_id: "new-peer",
      }),
    );

    expect(state.wallet?.address).toBe("new-address");
    expect(state.bitcoin).toBeNull();
    expect(state.resumableSwapsStatus).toEqual({ type: "idle" });
    expect(state.syncSummary).toBeNull();
    expect(state.syncSummaryStatus).toEqual({ type: "idle" });
    expect(state.apolloStatus).toBeNull();
    expect(state.apolloStatusStatus).toEqual({ type: "idle" });
  });

  it("fails a pending backup query when the engine stops", () => {
    let state = browserTakerReducer(undefined, apolloStatusRequested("query"));
    state = browserTakerReducer(state, engineQueriesStopped("engine gone"));

    expect(state.apolloStatusStatus.type).toBe("failed");
  });

  it("names a wallet in setup only when the background page reopens one", () => {
    const manual = setupWalletCommand(
      "https://esplora.test",
      "",
      BitcoinNetwork.Testnet,
      5,
      false,
      null,
    );
    expect(
      manual.cmd === "setup_wallet" && "remembered_wallet" in manual.args,
    ).toBe(false);
    expect(
      setupWalletCommand(
        "https://esplora.test",
        "",
        BitcoinNetwork.Testnet,
        5,
        false,
        "fingerprint",
      ),
    ).toMatchObject({ args: { remembered_wallet: "fingerprint" } });
  });

  it("sends the on-chain backup setting with the wallet setup", () => {
    expect(
      setupWalletCommand(
        "https://esplora.test",
        "",
        BitcoinNetwork.Testnet,
        5,
        true,
        null,
      ),
    ).toMatchObject({ args: { enable_apollo: true } });
    expect(
      setupWalletCommand(
        "https://esplora.test",
        "",
        BitcoinNetwork.Testnet,
        5,
        false,
        null,
      ),
    ).toMatchObject({ args: { enable_apollo: false } });

    const on = browserTakerReducer(undefined, setOnChainBackup(true));
    expect(on.onChainBackup).toBe(true);
    expect(browserTakerReducer(on, setOnChainBackup(false)).onChainBackup).toBe(
      false,
    );
  });

  it("selects the wallet that opened, and forgets it only when told", () => {
    let state = browserTakerReducer(
      undefined,
      walletReady({
        mnemonic: "seed",
        fingerprint: "opened",
        address: "address",
        network: "testnet",
        peer_id: "peer",
      }),
    );
    expect(state.activeWallet).toBe("opened");
    state = browserTakerReducer(state, resetSettings());
    expect(state.activeWallet).toBe("opened");
    state = browserTakerReducer(state, activeWalletCleared());
    expect(state.activeWallet).toBeNull();
    state = browserTakerReducer(
      { ...state, activeWallet: "gone" },
      activeWalletMissing("The wallet is no longer stored"),
    );
    expect(state.activeWallet).toBeNull();
    expect(state.walletSetupError).toBe("The wallet is no longer stored");
  });

  it("opens the local wallet while its initial chain sync continues", () => {
    const request = {
      request_id: "setup-request",
      answered: false,
      step: {
        type: "BackupSeed",
        content: { seed: "disposable test words", first_wallet_setup: true },
      },
    } satisfies WalletSetupRequest;
    let state = browserTakerReducer(
      undefined,
      walletSetupStepReceived(request),
    );

    state = browserTakerReducer(
      state,
      walletSetupStepReceived({ ...request, answered: true }),
    );

    expect(state.walletSetup).toBeNull();
    expect(state.walletSetupInProgress).toBe(true);
    state = browserTakerReducer(
      state,
      walletOperationStarted({ operation: WalletOperationKind.Setup }),
    );

    state = browserTakerReducer(
      state,
      walletReady({
        mnemonic: "disposable test words",
        fingerprint: "disposable-wallet",
        address: "wallet-address",
        network: "testnet",
        peer_id: "wallet-peer",
      }),
    );

    expect(state.walletSetupInProgress).toBe(false);
    expect(state.activeWalletOperation).toBe(WalletOperationKind.Setup);

    state = browserTakerReducer(
      state,
      walletOperationFinished({
        operation: WalletOperationKind.Setup,
        outcome: { type: "Completed" },
      }),
    );

    expect(state.walletSetupInProgress).toBe(false);
    expect(state.activeWalletOperation).toBeNull();
  });

  it("treats a post-open setup failure as a retryable synchronization failure", () => {
    let state = browserTakerReducer(
      readyWalletState(),
      walletOperationFinished({
        operation: WalletOperationKind.Setup,
        outcome: { type: "Failed", content: { error: "Chain scan failed" } },
      }),
    );
    expect(state.walletSetupError).toBeNull();
    expect(state.walletOperations[WalletOperationKind.Setup]).toEqual({
      type: "Failed",
      content: { error: "Chain scan failed" },
    });

    state = browserTakerReducer(
      state,
      walletOperationStarted({ operation: WalletOperationKind.Sync }),
    );
    expect(state.activeWalletOperation).toBe(WalletOperationKind.Sync);
    expect(state.walletOperations[WalletOperationKind.Setup]).toBeUndefined();

    state = browserTakerReducer(
      state,
      walletOperationFinished({
        operation: WalletOperationKind.Sync,
        outcome: { type: "Completed" },
      }),
    );
    expect(state.walletSetupError).toBeNull();
    expect(state.activeWalletOperation).toBeNull();
  });
});

function pastSwap(swapId: string, finishedAt: number): PastSwap {
  return {
    swap_id: swapId,
    btc_amount: 100_000,
    xmr_amount: 2_000_000_000_000,
    state_name: "xmr is redeemed",
    finished_at_micros: finishedAt,
    transactions: [],
  };
}

describe("maker subscription state", () => {
  it("offers a CAPTCHA only for the subscribed maker", () => {
    let state = readyWalletState();
    const maker = deploymentMaker(state.network).address;
    state = browserTakerReducer(
      state,
      makerSubscribed({ maker, peer_id: "maker-peer" }),
    );

    state = browserTakerReducer(state, captchaAvailableReceived("other-peer"));
    expect(state.captchaAvailable).toBe(false);

    state = browserTakerReducer(state, captchaAvailableReceived("maker-peer"));
    expect(state.captchaAvailable).toBe(true);
  });

  it("clears the CAPTCHA offer when the subscribed maker connects", () => {
    let state = readyWalletState();
    const maker = deploymentMaker(state.network).address;
    state = browserTakerReducer(
      state,
      makerSubscribed({ maker, peer_id: "maker-peer" }),
    );
    state = browserTakerReducer(state, captchaAvailableReceived("maker-peer"));
    state = browserTakerReducer(
      state,
      captchaFinished({
        request_id: "required",
        resolution: { type: "Failed", content: "lease rejected" },
      }),
    );

    state = browserTakerReducer(
      state,
      peerConnectionStatusReceived({
        peer_id: "maker-peer",
        status: ConnectionStatus.Connected,
      }),
    );

    expect(state.captchaAvailable).toBe(false);
    expect(state.captchaError).toBeNull();
  });

  it("settles an optional CAPTCHA request from the engine result", () => {
    let state = readyWalletState();
    const maker = deploymentMaker(state.network).address;
    state = browserTakerReducer(
      state,
      makerSubscribed({ maker, peer_id: "maker-peer" }),
    );
    state = browserTakerReducer(state, captchaAvailableReceived("maker-peer"));

    state = browserTakerReducer(
      state,
      captchaRequestSettled("could not reach the guard"),
    );
    expect(state.captchaRequest).toEqual({
      type: "failed",
      error: "could not reach the guard",
    });

    state = browserTakerReducer(state, captchaRequestSettled(null));
    expect(state.captchaRequest).toEqual({ type: "idle" });
    expect(state.captchaAvailable).toBe(false);
  });

  it("clears a scheduled deadline when its dial goes in flight", () => {
    let state = browserTakerReducer(
      undefined,
      redialScheduledReceived({
        peer_id: "maker-peer",
        next_attempt_at_ms: 43_000,
      }),
    );

    state = browserTakerReducer(
      state,
      peerConnectionStatusReceived({
        peer_id: "maker-peer",
        status: ConnectionStatus.Disconnected,
      }),
    );
    expect(state.nextRedialAttemptAtMs["maker-peer"]).toBe(43_000);

    state = browserTakerReducer(
      state,
      peerConnectionStatusReceived({
        peer_id: "maker-peer",
        status: ConnectionStatus.Dialing,
      }),
    );

    expect(state.nextRedialAttemptAtMs["maker-peer"]).toBeUndefined();
  });

  it("ignores stale failures and detects a completion without a peer event", () => {
    let state = readyWalletState();
    const maker = deploymentMaker(state.network).address;
    state = browserTakerReducer(
      state,
      makerSubscriptionRequested({ maker, request_id: "new" }),
    );
    state = browserTakerReducer(
      state,
      makerSubscriptionFailed({
        maker,
        request_id: "old",
        error: "old failure",
      }),
    );
    expect(state.makerSubscription).toEqual({
      type: "requested",
      maker,
      request_id: "new",
    });

    state = browserTakerReducer(
      state,
      makerSubscriptionCommandCompleted({ maker, request_id: "new" }),
    );
    expect(state.makerSubscription).toEqual({
      type: "failed",
      maker,
      error:
        "The engine completed the request without identifying the maker peer",
    });

    state = browserTakerReducer(state, makerSubscriptionRetryRequested());
    expect(state.makerSubscription).toBeNull();
  });

  it("falls back to the plain disconnected state without a scheduled redial", () => {
    let state = readyWalletState();
    expect(selectMakerOfferView(rootState(state))).toEqual({ type: "idle" });

    const maker = deploymentMaker(state.network).address;
    state = browserTakerReducer(
      state,
      makerSubscribed({ maker, peer_id: "maker-peer" }),
    );
    expect(
      selectMakerOfferView(
        rootState(state, {
          "maker-peer": ConnectionStatus.Disconnected,
        }),
      ),
    ).toEqual({ type: "disconnected", nextAttemptAtMs: null });
  });

  it("includes the scheduler-provided deadline for a disconnected maker", () => {
    let state = readyWalletState();
    const maker = deploymentMaker(state.network).address;
    state = browserTakerReducer(
      state,
      makerSubscribed({ maker, peer_id: "maker-peer" }),
    );

    expect(
      selectMakerOfferView(
        rootState(
          state,
          { "maker-peer": ConnectionStatus.Disconnected },
          { "maker-peer": 43_000 },
        ),
      ),
    ).toEqual({ type: "disconnected", nextAttemptAtMs: 43_000 });
  });
});

function readyWalletState() {
  return browserTakerReducer(
    undefined,
    walletReady({
      mnemonic: "seed words",
      fingerprint: "wallet-id",
      address: "wallet-address",
      network: "testnet",
      peer_id: "wallet-peer",
    }),
  );
}

function rootState(
  browserTaker: ReturnType<typeof browserTakerReducer>,
  connectionStatus: Record<string, ConnectionStatus> = {},
  nextRedialAttemptAtMs: Record<string, number> = {},
): BrowserRootState {
  browserTaker = { ...browserTaker, nextRedialAttemptAtMs };
  return {
    browserTaker,
    browserSwaps: browserSwapsReducer(undefined, { type: "initial" }),
    p2p: { connectionStatus, lastAddress: {}, quoteStatus: {} },
  } as unknown as BrowserRootState;
}

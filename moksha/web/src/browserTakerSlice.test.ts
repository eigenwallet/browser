import { deploymentMaker } from "./siteMaker";
import {
  BitcoinLockEstimatePurpose,
  BitcoinNetwork,
  ConnectionStatus,
  type PastSwapRow,
  WalletOperationKind,
  type WalletSetupRequest,
  ApolloSwapState,
} from "gui-shared/models";
import { describe, expect, it } from "vitest";
import browserTakerReducer, {
  bitcoinLockEstimateReceived,
  bitcoinLockEstimateRequested,
  bitcoinWalletStatusReceived,
  captchaChallengeReceived,
  captchaFinished,
  captchaRequestSettled,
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
  syncSummaryReceived,
  setSyncServers,
  setMoneroAddress,
  setBitcoinRefundAddress,
  redialScheduledReceived,
  walletOperationStarted,
  walletOperationFinished,
  walletReady,
  walletSetupStepReceived,
  activeWalletCleared,
  activeWalletMissing,
  setOnChainBackup,
  setupWalletCommand,
  swapTutorialFinished,
  swapTutorialPostponed,
} from "./browserTakerSlice";
import { SWAP_TUTORIAL_POSTPONE_MS } from "./swapTutorial";

describe("browserTakerReducer", () => {
  it("queues CAPTCHA challenges, keeps them open when an HTTP offer arrives, and finishes only the addressed one", () => {
    let state = readyWalletState();
    state = browserTakerReducer(
      state,
      makerSubscribed({
        maker: deploymentMaker(state.network).address,
        peer_id: "maker-peer",
      }),
    );
    const challenges = ["captcha-1", "captcha-2", "captcha-3"].map(
      (request_id, index) => ({
        request_id,
        site_key: "site-key",
        timeout_secs: 120,
        required: true,
        received_at_ms: 1_000 * (index + 1),
      }),
    );
    for (const challenge of challenges) {
      state = browserTakerReducer(
        state,
        captchaChallengeReceived({ ...challenge, other_methods_running: false }),
      );
    }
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
    expect(state.captchaChallenges).toEqual(challenges);

    state = browserTakerReducer(
      state,
      captchaFinished({
        request_id: "captcha-1",
        resolution: {
          type: "Failed",
          content: "hCaptcha rejected the response",
        },
      }),
    );
    expect(state.captchaChallenges.map(({ request_id }) => request_id)).toEqual(
      ["captcha-2", "captcha-3"],
    );
    expect(state.captchaError).toBe("hCaptcha rejected the response");

    state = browserTakerReducer(
      state,
      captchaFinished({
        request_id: "captcha-2",
        resolution: { type: "Verified" },
      }),
    );
    expect(state.captchaChallenges.map(({ request_id }) => request_id)).toEqual(
      ["captcha-3"],
    );
    state = browserTakerReducer(
      state,
      captchaFinished({
        request_id: "captcha-3",
        resolution: { type: "Cancelled" },
      }),
    );
    expect(state.captchaChallenges).toEqual([]);
    expect(state.captchaError).toBeNull();
  });

  it("keeps a CAPTCHA failure through a late cancellation until a redial brings a fresh challenge", () => {
    const challenge = {
      request_id: "failed-captcha",
      site_key: "site-key",
      timeout_secs: 120,
      required: true,
      other_methods_running: false,
      received_at_ms: 1_000,
    };
    let state = browserTakerReducer(
      readyWalletState(),
      captchaChallengeReceived(challenge),
    );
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

    const redial = {
      request_id: "redial-captcha",
      site_key: "site-key",
      timeout_secs: 120,
      required: true,
      received_at_ms: 3_000,
    };
    state = browserTakerReducer(
      state,
      captchaChallengeReceived({ ...redial, other_methods_running: false }),
    );

    expect(state.captchaError).toBeNull();
    expect(state.captchaChallenges).toEqual([redial]);
  });

  it("keeps the expiry of a CAPTCHA when the engine updates it", () => {
    const challenge = {
      request_id: "parallel-captcha",
      site_key: "site-key",
      timeout_secs: 120,
      required: true,
      received_at_ms: 1_000,
    };
    let state = browserTakerReducer(
      undefined,
      captchaChallengeReceived({ ...challenge, other_methods_running: true }),
    );
    expect(state.captchaOtherMethodsRunning).toEqual(["parallel-captcha"]);
    state = browserTakerReducer(
      state,
      captchaChallengeReceived({
        ...challenge,
        other_methods_running: false,
        received_at_ms: 5_000,
      }),
    );

    expect(state.captchaChallenges).toEqual([challenge]);
    expect(state.captchaOtherMethodsRunning).toEqual([]);
  });

  it("clears a CAPTCHA failure when the subscribed maker connects, and with the subscription for an immediate retry", () => {
    let state = readyWalletState();
    const maker = deploymentMaker(state.network).address;
    const makerPeer = maker.split("/p2p/").at(-1)!;
    state = browserTakerReducer(
      state,
      makerSubscribed({ maker, peer_id: makerPeer }),
    );
    const fail = (request_id: string) => {
      state = browserTakerReducer(
        state,
        captchaChallengeReceived({
          request_id,
          site_key: "site-key",
          timeout_secs: 120,
          required: true,
          other_methods_running: false,
          received_at_ms: 1_000,
        }),
      );
      state = browserTakerReducer(
        state,
        captchaFinished({
          request_id,
          resolution: { type: "Failed", content: "lease rejected" },
        }),
      );
      expect(state.captchaError).toBe("lease rejected");
    };

    fail("before-connect");
    state = browserTakerReducer(
      state,
      peerConnectionStatusReceived({
        peer_id: makerPeer,
        status: ConnectionStatus.Connected,
      }),
    );
    expect(state.captchaError).toBeNull();

    fail("before-retry");
    state = browserTakerReducer(state, makerSubscriptionRetryRequested());
    expect(state.captchaError).toBeNull();
    expect(state.makerSubscription).toBeNull();
  });

  it("clears a CAPTCHA failure when the maker connects without a subscription", () => {
    let state = readyWalletState();
    const makerPeer = deploymentMaker(state.network)
      .address.split("/p2p/")
      .at(-1)!;
    state = browserTakerReducer(
      state,
      captchaChallengeReceived({
        request_id: "timed-out",
        site_key: "site-key",
        timeout_secs: 120,
        required: true,
        other_methods_running: false,
        received_at_ms: 1_000,
      }),
    );
    state = browserTakerReducer(
      state,
      captchaFinished({
        request_id: "timed-out",
        resolution: { type: "Failed", content: "timeout elapsed" },
      }),
    );

    state = browserTakerReducer(
      state,
      peerConnectionStatusReceived({
        peer_id: "some-other-peer",
        status: ConnectionStatus.Connected,
      }),
    );
    expect(state.captchaError).not.toBeNull();

    state = browserTakerReducer(
      state,
      peerConnectionStatusReceived({
        peer_id: makerPeer,
        status: ConnectionStatus.Connected,
      }),
    );
    expect(state.captchaError).toBeNull();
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

  it("keeps sync servers scoped to the selected network", () => {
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
      onChainBackup: false,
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
    expect(reset.onChainBackup).toBe(true);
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

  it.each([
    {
      name: "resumable swaps",
      requested: resumableSwapsRequested("request-1"),
      failed: resumableSwapsFailed({
        request_id: "request-1",
        error: "database unavailable",
      }),
      statusKey: "resumableSwapsStatus" as const,
      dataKey: "resumableSwaps" as const,
      expectedData: [],
    },
    {
      name: "history",
      requested: pastSwapsRequested("history-1"),
      failed: pastSwapsFailed({
        request_id: "history-1",
        error: "database unavailable",
      }),
      statusKey: "pastSwapsStatus" as const,
      dataKey: "pastSwapsNextOffset" as const,
      expectedData: 0,
    },
  ])(
    "reports a failed $name query without marking it ready",
    ({ requested, failed, statusKey, dataKey, expectedData }) => {
      const pending = browserTakerReducer(undefined, requested);
      const state = browserTakerReducer(pending, failed);

      expect(state[statusKey]).toEqual({
        type: "failed",
        error: "database unavailable",
      });
      expect(state[dataKey]).toEqual(expectedData);
    },
  );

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

    expect(state.pastSwaps.map((row) => row.content.swap_id)).toEqual([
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

  it.each([true, false])(
    "sends the on-chain backup setting %s with the wallet setup",
    (enabled) => {
      const state = browserTakerReducer(
        browserTakerReducer(undefined, setOnChainBackup(!enabled)),
        setOnChainBackup(enabled),
      );
      expect(state.onChainBackup).toBe(enabled);
      expect(
        setupWalletCommand(
          "https://esplora.test",
          "",
          BitcoinNetwork.Testnet,
          5,
          state.onChainBackup,
          null,
        ),
      ).toMatchObject({ args: { enable_apollo: enabled } });
    },
  );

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
    expect(
      browserTakerReducer(postponed, swapTutorialFinished()).swapTutorial,
    ).toEqual({ status: "finished" });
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

function pastSwap(swapId: string, finishedAt: number): PastSwapRow {
  return {
    type: "Readable",
    content: {
      swap_id: swapId,
      btc_amount: 100_000,
      xmr_amount: 2_000_000_000_000,
      state_name: "xmr is redeemed",
      finished_at_micros: finishedAt,
      transactions: [],
      monero_receive_address: "4receive-address",
      states: [],
    },
  };
}

describe("maker subscription state", () => {
  it("settles an optional CAPTCHA request from the engine result", () => {
    let state = readyWalletState();
    const maker = deploymentMaker(state.network).address;
    state = browserTakerReducer(
      state,
      makerSubscribed({ maker, peer_id: "maker-peer" }),
    );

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

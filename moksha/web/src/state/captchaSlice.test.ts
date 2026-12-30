// @vitest-environment jsdom
import {
  type CaptchaChallenge,
  type CaptchaFinished,
  ConnectionStatus,
} from "gui-shared/models";
import { describe, expect, it } from "vitest";
import { engineEvent } from "@/protocol/engineEvent";
import { walletUiStateReceived } from "@/protocol/walletUiProtocol";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";
import { deploymentMaker } from "@/shared/lib/siteMaker";
import { engineDeathReceived, extensionReconnected } from "./engineSlice";
import {
  captchaFinished,
  captchaRequested,
  captchaRequestSettled,
  captchaSetAside,
  captchaSlice,
  delegatedChallengesChanged,
  websiteCaptchaDelivered,
  websiteCaptchaDismissed,
  websiteCaptchasCleared,
} from "./captchaSlice";
import { widgetSnapshot, widgetSnapshotReceived } from "./widgetSnapshot";
import { makerSubscriptionRetryRequested } from "./makerSlice";
import { store } from "./store";

const reduce = captchaSlice.reducer;

describe("captchaSlice", () => {
  it("queues CAPTCHA challenges, keeps them open when an HTTP offer arrives, and finishes only the addressed one", () => {
    let state = reduce(undefined, { type: "init" });
    const challenges = ["captcha-1", "captcha-2", "captcha-3"].map(
      (request_id, index) => ({
        request_id,
        site_key: "site-key",
        maker_address: deploymentMaker(BUILD_NETWORK).address,
        timeout_secs: 120,
        required: true,
        received_at_ms: 1_000 * (index + 1),
      }),
    );
    for (const challenge of challenges) {
      state = reduce(
        state,
        challengeEvent({
          ...challenge,
          other_methods_running: false,
        }),
      );
    }
    state = reduce(
      state,
      engineEvent({
        channelName: "MakerQuote",
        event: {
          peer_id: "maker-peer",
          quote: {
            price: 0.005,
            min_quantity: 10_000,
            max_quantity: 1_000_000,
            refund_policy: { type: "FullRefund" },
          },
        },
      }),
    );
    expect(state.captchaChallenges).toEqual(challenges);

    state = reduce(
      state,
      finishedEvent({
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

    state = reduce(
      state,
      finishedEvent({
        request_id: "captcha-2",
        resolution: { type: "Verified" },
      }),
    );
    expect(state.captchaChallenges.map(({ request_id }) => request_id)).toEqual(
      ["captcha-3"],
    );
    state = reduce(
      state,
      finishedEvent({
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
      maker_address: deploymentMaker(BUILD_NETWORK).address,
      timeout_secs: 120,
      required: true,
      other_methods_running: false,
      received_at_ms: 1_000,
    };
    let state = reduce(
      reduce(undefined, { type: "init" }),
      challengeEvent(challenge),
    );
    state = reduce(
      state,
      finishedEvent({
        request_id: challenge.request_id,
        resolution: { type: "Failed", content: "verification failed" },
      }),
    );
    state = reduce(
      state,
      finishedEvent({
        request_id: challenge.request_id,
        resolution: { type: "Cancelled" },
      }),
    );
    expect(state.captchaError).toBe("verification failed");

    const redial = {
      request_id: "redial-captcha",
      site_key: "site-key",
      maker_address: deploymentMaker(BUILD_NETWORK).address,
      timeout_secs: 120,
      required: true,
      received_at_ms: 3_000,
    };
    state = reduce(
      state,
      challengeEvent({ ...redial, other_methods_running: false }),
    );

    expect(state.captchaError).toBeNull();
    expect(state.captchaChallenges).toEqual([redial]);
  });

  it("keeps the expiry of a CAPTCHA when the engine updates it", () => {
    const challenge = {
      request_id: "parallel-captcha",
      site_key: "site-key",
      maker_address: deploymentMaker(BUILD_NETWORK).address,
      timeout_secs: 120,
      required: true,
      received_at_ms: 1_000,
    };
    let state = reduce(
      undefined,
      challengeEvent({ ...challenge, other_methods_running: true }),
    );
    expect(state.captchaOtherMethodsRunning).toEqual(["parallel-captcha"]);
    state = reduce(
      state,
      challengeEvent({
        ...challenge,
        other_methods_running: false,
        received_at_ms: 5_000,
      }),
    );

    expect(state.captchaChallenges).toEqual([challenge]);
    expect(state.captchaOtherMethodsRunning).toEqual([]);
  });

  it("clears a CAPTCHA failure when the subscribed maker connects, and with the subscription for an immediate retry", () => {
    let state = reduce(undefined, { type: "init" });
    const makerPeer = deploymentMaker(BUILD_NETWORK)
      .address.split("/p2p/")
      .at(-1)!;
    const fail = (request_id: string) => {
      state = reduce(
        state,
        challengeEvent({
          request_id,
          site_key: "site-key",
          maker_address: deploymentMaker(BUILD_NETWORK).address,
          timeout_secs: 120,
          required: true,
          other_methods_running: false,
          received_at_ms: 1_000,
        }),
      );
      state = reduce(
        state,
        finishedEvent({
          request_id,
          resolution: { type: "Failed", content: "lease rejected" },
        }),
      );
      expect(state.captchaError).toBe("lease rejected");
    };

    fail("before-connect");
    state = reduce(state, connected(makerPeer));
    expect(state.captchaError).toBeNull();

    fail("before-retry");
    state = reduce(state, makerSubscriptionRetryRequested());
    expect(state.captchaError).toBeNull();
  });

  it("clears a CAPTCHA failure when the maker connects without a subscription", () => {
    let state = reduce(undefined, { type: "init" });
    const makerPeer = deploymentMaker(BUILD_NETWORK)
      .address.split("/p2p/")
      .at(-1)!;
    state = reduce(
      state,
      challengeEvent({
        request_id: "timed-out",
        site_key: "site-key",
        maker_address: deploymentMaker(BUILD_NETWORK).address,
        timeout_secs: 120,
        required: true,
        other_methods_running: false,
        received_at_ms: 1_000,
      }),
    );
    state = reduce(
      state,
      finishedEvent({
        request_id: "timed-out",
        resolution: { type: "Failed", content: "timeout elapsed" },
      }),
    );

    state = reduce(state, connected("some-other-peer"));
    expect(state.captchaError).not.toBeNull();

    state = reduce(state, connected(makerPeer));
    expect(state.captchaError).toBeNull();
  });

  it("clears the failure of another maker's CAPTCHA only when that maker connects", () => {
    const buildPeer = deploymentMaker(BUILD_NETWORK)
      .address.split("/p2p/")
      .at(-1)!;
    const other = "/dns4/other.test/tcp/443/wss/p2p/12D3KooWOther";
    let state = reduce(
      undefined,
      challengeEvent({ ...challenge("site", 1_000), maker_address: other }),
    );
    state = reduce(
      state,
      finishedEvent({
        request_id: "site",
        resolution: { type: "Failed", content: "timeout elapsed" },
      }),
    );
    expect(state.captchaErrorMaker).toBe(other);

    state = reduce(state, connected(buildPeer));
    expect(state.captchaError).not.toBeNull();

    state = reduce(state, connected("12D3KooWOther"));
    expect(state.captchaError).toBeNull();
    expect(state.captchaErrorMaker).toBeNull();
  });

  it("keeps a failure through another maker's challenge and verification", () => {
    let state = reduce(undefined, challengeEvent(challenge("build", 1_000)));
    state = reduce(
      state,
      finishedEvent({
        request_id: "build",
        resolution: { type: "Failed", content: "timeout elapsed" },
      }),
    );
    state = reduce(
      state,
      challengeEvent({
        ...challenge("other", 2_000),
        maker_address: "/dns4/other.test/tcp/443/wss/p2p/12D3KooWOther",
        other_methods_running: true,
      }),
    );
    expect(state.captchaErrorRequest?.request_id).toBe("build");
    const aside = { request_id: "build", starts: [] };
    state = reduce(state, captchaSetAside(aside));
    state = reduce(
      state,
      finishedEvent({
        request_id: "other",
        resolution: { type: "Verified" },
      }),
    );
    expect(state.captchaErrorRequest?.request_id).toBe("build");
    expect(state.captchaAside).toEqual(aside);
  });

  it("keeps a failure when a request for another maker settles", () => {
    let state = reduce(undefined, challengeEvent(challenge("build", 1_000)));
    state = reduce(
      state,
      finishedEvent({
        request_id: "build",
        resolution: { type: "Failed", content: "timeout elapsed" },
      }),
    );
    expect(state.captchaRetryFailures).toBe(0);

    state = reduce(state, captchaRequested("12D3KooWOther"));
    expect(state.captchaRequest).toEqual({ type: "pending", retryOf: null });
    expect(state.captchaRetryFailures).toBe(0);
    state = reduce(state, settledEvent(undefined, "12D3KooWOther"));
    expect(state.captchaRetryFailures).toBe(0);
    expect(state.captchaError).toBe("timeout elapsed");
    expect(state.captchaRequest).toEqual({ type: "idle" });

    state = reduce(state, captchaRequested("12D3KooWOther"));
    state = reduce(state, settledEvent("offline", "12D3KooWOther"));
    expect(state.captchaRetryFailures).toBe(0);
    expect(state.captchaRequest).toEqual({ type: "idle" });

    state = reduce(state, captchaRequested(BUILD_PEER));
    state = reduce(state, settledEvent("offline"));
    expect(state.captchaRetryFailures).toBe(1);
    state = reduce(state, captchaRequested("12D3KooWOther"));
    expect(state.captchaRetryFailures).toBe(1);
    state = reduce(state, settledEvent("offline", "12D3KooWOther"));
    expect(state.captchaRetryFailures).toBe(1);
    expect(state.captchaError).toBe("offline");

    state = reduce(state, captchaRequested(BUILD_PEER));
    state = reduce(state, settledEvent(undefined));
    expect(state.captchaError).toBeNull();
  });

  it("does not clear a newer failure when an older retry succeeds", () => {
    let state = reduce(undefined, challengeEvent(challenge("first", 1_000)));
    state = reduce(state, captchaRequested(BUILD_PEER));
    state = reduce(
      state,
      finishedEvent({
        request_id: "first",
        resolution: { type: "Failed", content: "expired" },
      }),
    );
    state = reduce(state, settledEvent(undefined));
    expect(state.captchaError).toBe("expired");
    expect(state.captchaRetryFailures).toBe(0);
    state = reduce(state, captchaRequested(BUILD_PEER));
    state = reduce(state, settledEvent(undefined));
    expect(state.captchaError).toBeNull();
    expect(state.captchaErrorRequest).toBeNull();
  });

  it("settles an optional CAPTCHA request from the engine result", () => {
    const asked = reduce(undefined, captchaRequested(BUILD_PEER));
    const state = reduce(asked, settledEvent("could not reach the guard"));
    expect(state.captchaRequest).toEqual({ type: "idle" });
  });

  it("takes the page's own end of an expired CAPTCHA and its failed request", () => {
    let state = reduce(undefined, challengeEvent(challenge("expired", 1_000)));
    state = reduce(state, captchaRequested(BUILD_PEER));
    state = reduce(
      state,
      captchaFinished({
        request_id: "expired",
        resolution: { type: "Failed", content: "expired" },
      }),
    );
    state = reduce(state, captchaRequestSettled({
      makerPeer: BUILD_PEER,
      error: "the guard refused",
    }));

    expect(state.captchaChallenges).toEqual([]);
    expect(state.captchaError).toBe("expired");
    expect(state.captchaRequest).toEqual({ type: "idle" });
  });

  it("forgets the challenges when the engine dies, and the failure on a reconnect", () => {
    let state = reduce(
      undefined,
      challengeEvent({
        ...challenge("other", 1_000),
        other_methods_running: true,
      }),
    );
    state = reduce(state, challengeEvent(challenge("open", 2_000)));
    state = reduce(state, challengeEvent(challenge("failed", 3_000)));
    state = reduce(
      state,
      finishedEvent({
        request_id: "failed",
        resolution: { type: "Failed", content: "lease rejected" },
      }),
    );
    state = reduce(state, captchaRequested(BUILD_PEER));
    state = reduce(state, captchaSetAside({ request_id: "open", starts: [] }));

    const dead = reduce(state, engineDeathReceived({ reason: "trap" }));
    expect(dead).toEqual({
      ...reduce(undefined, { type: "init" }),
      captchaError: "lease rejected",
      captchaErrorRequest: { request_id: "failed", required: true },
      captchaErrorMaker: deploymentMaker(BUILD_NETWORK).address,
    });

    const reconnected = reduce(state, extensionReconnected());
    expect(reconnected).toEqual({
      ...reduce(undefined, { type: "init" }),
      captchaRequest: { type: "pending", retryOf: "failed" },
    });
  });
});

it("keeps what the extension delivered to a website until it takes it back", () => {
  const delivered = (requestId: string, nonce: string) => ({
    requestId,
    nonce,
    siteKey: "site-key",
    submitted: false,
    error: null,
  });
  let state = reduce(undefined, websiteCaptchaDelivered(delivered("a", "n-a")));
  state = reduce(state, websiteCaptchaDelivered(delivered("b", "n-b")));
  state = reduce(state, websiteCaptchaDismissed("n-a"));
  expect(state.deliveredChallenges).toEqual({ b: delivered("b", "n-b") });
  const cleared = reduce(state, websiteCaptchasCleared());
  expect(cleared.deliveredChallenges).toEqual({});
  expect(reduce(cleared, websiteCaptchasCleared())).toBe(cleared);

  const statuses = {
    a: { requestId: "a", siteKey: "site-key", submitted: true, error: null },
  };
  expect(
    reduce(undefined, delegatedChallengesChanged(statuses)).delegatedChallenges,
  ).toEqual(statuses);
});

it("gives a widget the open challenges, the failure and the request, and keeps its own choice", () => {
  store.dispatch(extensionReconnected());
  store.dispatch(captchaSetAside({ request_id: "site", starts: [] }));
  const snapshot = widgetSnapshot(
    {
      ...store.getState(),
      captcha: {
        captchaChallenges: [
          { ...challenge("open", 1_000), received_at_ms: 1_000 },
          { ...challenge("other", 2_000), received_at_ms: 2_000 },
        ].map(({ other_methods_running: _, ...open }) => open),
        captchaOtherMethodsRunning: ["other"],
        captchaError: "/home/user/secret failed",
        captchaErrorRequest: { request_id: "open", required: true },
        captchaErrorMaker: "/dns4/maker.test/tcp/443/wss/p2p/maker-peer",
        captchaRetryFailures: 2,
        captchaRequest: { type: "pending", retryOf: "open" },
        captchaAside: { request_id: "open", starts: ["flow"] },
        delegatedChallenges: {
          open: {
            requestId: "open",
            siteKey: "site-key",
            submitted: true,
            error: "/home/user/secret failed",
          },
        },
        deliveredChallenges: {
          open: {
            requestId: "open",
            siteKey: "site-key",
            submitted: false,
            error: null,
            nonce: "capability",
          },
        },
      },
    },
    {
      makerPeer: "maker-peer",
      ownsSwap: () => true,
      walletToken: () => "token",
      bitcoinRevision: () => 1,
    },
  );
  expect(snapshot.captcha).toEqual({
    captchaChallenges: [
      { request_id: "open", site_key: "site-key", required: true },
    ],
    captchaError:
      "The operation failed. Open the extension's logs for details.",
    captchaErrorRequest: { request_id: "open", required: true },
    captchaRetryFailures: 2,
    captchaRequest: { type: "pending", retryOf: "open" },
  });

  store.dispatch(widgetSnapshotReceived(snapshot));
  expect(store.getState().captcha).toEqual({
    ...snapshot.captcha,
    captchaErrorMaker: null,
    captchaOtherMethodsRunning: [],
    captchaAside: { request_id: "site", starts: [] },
    delegatedChallenges: {},
    deliveredChallenges: {},
  });
});

it("gives a wallet tab the background page's CAPTCHA state", () => {
  const owner = reduce(undefined, challengeEvent(challenge("open", 1_000)));

  store.dispatch(
    walletUiStateReceived({ captcha: JSON.parse(JSON.stringify(owner)) }),
  );

  expect(store.getState().captcha).toEqual(owner);
});

function challenge(requestId: string, receivedAtMs: number) {
  return {
    request_id: requestId,
    site_key: "site-key",
    maker_address: deploymentMaker(BUILD_NETWORK).address,
    timeout_secs: 120,
    required: true,
    other_methods_running: false,
    received_at_ms: receivedAtMs,
  };
}

function challengeEvent({
  received_at_ms,
  ...event
}: CaptchaChallenge & { received_at_ms: number }) {
  const action = engineEvent({ channelName: "CaptchaChallenge", event });
  return { ...action, meta: { receivedAtMs: received_at_ms } };
}

function finishedEvent(event: CaptchaFinished) {
  return engineEvent({ channelName: "CaptchaFinished", event });
}

const BUILD_PEER = deploymentMaker(BUILD_NETWORK).address.split("/p2p/").at(-1)!;

function settledEvent(error: string | undefined, maker_peer_id = BUILD_PEER) {
  return engineEvent({
    channelName: "CaptchaRequestSettled",
    event: error === undefined ? { maker_peer_id } : { maker_peer_id, error },
  });
}

function connected(peerId: string) {
  return engineEvent({
    channelName: "PeerConnection",
    event: {
      peer_id: peerId,
      change: { type: "Connection", content: ConnectionStatus.Connected },
    },
  });
}

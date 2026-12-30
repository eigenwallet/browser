import { approvalEventReceived } from "gui-shared/store";
import {
  SwapDriverKind,
  SwapSetupErrorKind,
  type ApprovalRequest,
} from "gui-shared/models";
import { describe, expect, it } from "vitest";
import { engineEvent } from "@/protocol/engineEvent";
import { store } from "./store";

function offer(requestId: string, swapId: string): ApprovalRequest {
  return {
    request_id: requestId,
    request: {
      type: "LockBitcoin",
      content: { swap_id: swapId },
    },
    request_status: { state: "Pending", content: { expiration_ts: 1 } },
  } as unknown as ApprovalRequest;
}

describe("the offer of a swap driver", () => {
  it("ends with its driver and leaves the offers of other swaps", () => {
    store.dispatch(approvalEventReceived(offer("ended", "swap-a")));
    store.dispatch(approvalEventReceived(offer("open", "swap-b")));

    store.dispatch(
      engineEvent({
        channelName: "SwapDriverTransition",
        event: {
          swap_id: "swap-a",
          run_id: "run",
          kind: SwapDriverKind.Start,
          transition: { type: "Stopping" },
        },
      }),
    );
    expect(Object.keys(store.getState().rpc.state.approvalRequests)).toEqual([
      "ended",
      "open",
    ]);

    store.dispatch(
      engineEvent({
        channelName: "SwapDriverTransition",
        event: {
          swap_id: "swap-a",
          run_id: "run",
          kind: SwapDriverKind.Start,
          transition: { type: "Cancelled" },
        },
      }),
    );
    expect(Object.keys(store.getState().rpc.state.approvalRequests)).toEqual([
      "open",
    ]);
  });

  it("removes a pending offer when its driver stops before lock", () => {
    store.dispatch(approvalEventReceived(offer("expired", "swap-c")));
    store.dispatch(
      engineEvent({
        channelName: "SwapDriverTransition",
        event: {
          swap_id: "swap-c",
          run_id: "run",
          kind: SwapDriverKind.Start,
          transition: {
            type: "StoppedBeforeLock",
            content: { kind: SwapSetupErrorKind.OfferExpired },
          },
        },
      }),
    );
    expect(store.getState().rpc.state.approvalRequests.expired).toBeUndefined();
  });
});

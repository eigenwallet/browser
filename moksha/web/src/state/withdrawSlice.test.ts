// @vitest-environment jsdom
import {
  BitcoinWithdrawDiscardReason,
  type BitcoinWithdrawStep,
} from "gui-shared/models";
import { describe, expect, it } from "vitest";
import { engineEvent } from "@/protocol/engineEvent";
import { engineDeathReceived } from "./engineSlice";
import { walletReady } from "./walletSlice";
import {
  selectShownWithdrawStep,
  withdrawDraftChanged,
  withdrawFinished,
  withdrawRefused,
  withdrawRequested,
  withdrawSlice,
  type WithdrawState,
} from "./withdrawSlice";

const reduce = withdrawSlice.reducer;

const details = {
  txid: "aa",
  address: "tb1qtarget",
  amount_sats: 50_000,
  fee_sats: 300,
};
const confirm: BitcoinWithdrawStep = {
  type: "Confirm",
  content: { request_id: "ask", details },
};

const step = (flowId: string, next: BitcoinWithdrawStep) =>
  engineEvent({
    channelName: "BitcoinWithdraw",
    event: { flow_id: flowId, step: next },
  });

function requested(
  state: WithdrawState = reduce(undefined, { type: "init" }),
): [WithdrawState, string] {
  const action = withdrawRequested("tb1qtarget", 50_000);
  return [reduce(state, action), action.payload.flowId];
}

describe("withdrawSlice", () => {
  it("keeps what the user types in the draft", () => {
    let state = reduce(undefined, withdrawDraftChanged({ address: "tb1q" }));
    state = reduce(state, withdrawDraftChanged({ amount: "0.5", all: true }));

    expect(state.draft).toEqual({ address: "tb1q", amount: "0.5", all: true });
  });

  it("shows a withdrawal as being built from the moment the user asks", () => {
    const [state, flowId] = requested();

    expect(state.shown).toEqual({ flowId, step: { type: "Building" } });
    expect(selectShownWithdrawStep({ withdraw: state })).toEqual({
      type: "Building",
    });
  });

  it("takes the steps of the shown withdrawal only", () => {
    const [one, first] = requested();
    const [two, second] = requested(one);

    expect(reduce(two, step(first, confirm))).toBe(two);
    expect(reduce(two, step("of-a-closed-wallet", confirm))).toBe(two);
    expect(reduce(two, step(second, confirm)).shown).toEqual({
      flowId: second,
      step: confirm,
    });
  });

  it("ends the withdrawal with the reason when the Wasm engine refuses the command", () => {
    const [asked, flowId] = requested();
    const refused = (of: string) =>
      reduce(
        asked,
        withdrawRefused({ flowId: of, error: "No wallet is open" }),
      );

    expect(refused("of-a-closed-wallet")).toBe(asked);
    expect(refused(flowId).shown?.step).toEqual({
      type: "Failed",
      content: {
        error: "The withdrawal did not start: No wallet is open",
        maybe_published: false,
      },
    });
  });

  it("forgets the shown withdrawal and empties the fields when the user is finished, but only after it ended", () => {
    const [asked, flowId] = requested(
      reduce(undefined, withdrawDraftChanged({ address: "tb1qtarget" })),
    );
    expect(reduce(asked, withdrawFinished())).toBe(asked);

    const ended = reduce(
      asked,
      step(flowId, { type: "Published", content: { details } }),
    );
    const state = reduce(ended, withdrawFinished());

    expect(state).toEqual(reduce(undefined, { type: "init" }));
  });

  it("finishes the withdrawal when the user rejects the transaction, and keeps it after a timeout", () => {
    const entered = { address: "tb1qtarget", amount: "0.0005", all: false };
    const [asked, flowId] = requested(
      reduce(undefined, withdrawDraftChanged(entered)),
    );
    const discarded = (reason: BitcoinWithdrawDiscardReason) =>
      reduce(asked, step(flowId, { type: "Discarded", content: { reason } }));

    expect(discarded(BitcoinWithdrawDiscardReason.Rejected)).toEqual(
      reduce(undefined, { type: "init" }),
    );

    const timedOut = discarded(BitcoinWithdrawDiscardReason.TimedOut);
    expect(timedOut.shown?.flowId).toBe(flowId);
    expect(timedOut.draft).toEqual(entered);
  });

  it("forgets the withdrawal and the draft of the previous wallet", () => {
    const [asked] = requested(
      reduce(undefined, withdrawDraftChanged({ address: "tb1q" })),
    );
    const state = reduce(
      asked,
      walletReady({
        fingerprint: "new-wallet",
        address: "new-address",
        network: "testnet",
        peer_id: "new-peer",
      }),
    );

    expect(state).toEqual(reduce(undefined, { type: "init" }));
  });

  it.each<[BitcoinWithdrawStep, boolean]>([
    [{ type: "Building" }, false],
    [confirm, false],
    [{ type: "Publishing", content: { details } }, true],
  ])(
    "ends a withdrawal at %o when the Wasm engine stops",
    (last, maybePublished) => {
      const [asked, flowId] = requested();
      const state = reduce(
        reduce(asked, step(flowId, last)),
        engineDeathReceived({ reason: "panicked" }),
      );

      expect(state.shown?.step).toMatchObject({
        type: "Failed",
        content: { maybe_published: maybePublished },
      });
    },
  );

  it("keeps a withdrawal that ended when the Wasm engine stops", () => {
    const [asked, flowId] = requested();
    const ended = reduce(
      asked,
      step(flowId, { type: "Published", content: { details } }),
    );

    expect(reduce(ended, engineDeathReceived({ reason: "panicked" }))).toBe(
      ended,
    );
  });
});

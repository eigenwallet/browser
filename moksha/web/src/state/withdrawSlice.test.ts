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

  it("keeps the draft of a withdrawal that still runs", () => {
    const typed = reduce(undefined, withdrawDraftChanged({ address: "tb1qa" }));
    const [running, flowId] = requested(typed);
    const edited = reduce(running, withdrawDraftChanged({ address: "tb1qb" }));
    expect(edited.draft.address).toBe("tb1qa");

    const ended = reduce(
      running,
      step(flowId, {
        type: "Failed",
        content: { error: "no", maybe_published: false },
      }),
    );
    expect(
      reduce(ended, withdrawDraftChanged({ address: "tb1qb" })).draft.address,
    ).toBe("tb1qb");
  });

  it("keeps a withdrawal that still runs when a second one is asked for", () => {
    const [state, flowId] = requested();
    const [second] = requested(state);
    expect(second.shown?.flowId).toBe(flowId);

    const ended = reduce(
      state,
      step(flowId, {
        type: "Failed",
        content: { error: "no", maybe_published: false },
      }),
    );
    const [next, nextId] = requested(ended);
    expect(next.shown).toEqual({ flowId: nextId, step: { type: "Building" } });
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

    expect(reduce(two, step(second, confirm))).toBe(two);
    expect(reduce(two, step("of-a-closed-wallet", confirm))).toBe(two);
    expect(reduce(two, step(first, confirm)).shown).toEqual({
      flowId: first,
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
    expect(reduce(asked, withdrawFinished(flowId))).toBe(asked);

    const ended = reduce(
      asked,
      step(flowId, { type: "Published", content: { details } }),
    );
    const state = reduce(ended, withdrawFinished(flowId));

    expect(state).toEqual(reduce(undefined, { type: "init" }));
  });

  it("ignores Done from a tab still showing the previous withdrawal", () => {
    const [asked, flowId] = requested();
    const published = reduce(
      asked,
      step(flowId, { type: "Published", content: { details } }),
    );
    const done = withdrawFinished(flowId);
    const [next, nextId] = requested(reduce(published, done));
    const receipt = reduce(
      next,
      step(nextId, { type: "Published", content: { details } }),
    );
    expect(reduce(receipt, done)).toBe(receipt);
    const failed = reduce(
      next,
      step(nextId, {
        type: "Failed",
        content: { error: "lost connection", maybe_published: true },
      }),
    );
    expect(reduce(failed, done)).toBe(failed);
  });

  it("keeps the published transaction until Done even when another tab submits", () => {
    const [asked, flowId] = requested();
    const published = reduce(
      asked,
      step(flowId, { type: "Published", content: { details } }),
    );
    expect(reduce(published, withdrawDraftChanged({ all: true }))).toBe(
      published,
    );
    expect(requested(published)[0]).toBe(published);
    const finished = reduce(published, withdrawFinished(flowId));
    expect(requested(finished)[0].shown?.step.type).toBe("Building");
  });

  it("keeps the publication warning when the command rejects after engine death", () => {
    const [asked, flowId] = requested();
    const publishing = reduce(
      asked,
      step(flowId, { type: "Publishing", content: { details } }),
    );
    const stopped = reduce(
      publishing,
      engineDeathReceived({ reason: "panicked" }),
    );
    const refused = withdrawRefused({ flowId, error: "engine stopped" });
    expect(reduce(stopped, refused)).toBe(stopped);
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

    expect(state).toEqual({
      ...reduce(undefined, { type: "init" }),
      fingerprint: "new-wallet",
    });
  });

  it("keeps the publication warning when the same wallet opens again", () => {
    const opened = (fingerprint: string) =>
      walletReady({ fingerprint, address: "a", network: "testnet", peer_id: "p" });
    const [asked, flowId] = requested(reduce(undefined, opened("wallet-a")));
    const publishing = reduce(
      asked,
      step(flowId, { type: "Publishing", content: { details } }),
    );
    for (const last of [publishing, reduce(publishing, engineDeathReceived({ reason: "x" }))]) {
      const again = reduce(last, opened("wallet-a"));
      expect(again.shown).toMatchObject({
        flowId,
        step: { type: "Failed", content: { maybe_published: true } },
      });
      expect(reduce(again, withdrawFinished(flowId)).shown).toBeNull();
      expect(reduce(last, opened("wallet-b")).shown).toBeNull();
    }
    expect(reduce(asked, opened("wallet-a")).shown).toBeNull();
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

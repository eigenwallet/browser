// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { SnackbarProvider } from "notistack";
import {
  BitcoinWithdrawDiscardReason,
  SwapDriverKind,
  type BitcoinWithdrawStep,
  type SwapDriverTransition,
} from "gui-shared/models";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openWaitingStep } from "@/engine-client/engine";
import type { EngineState } from "@/engine-client/useEngine";
import { engineEvent } from "@/protocol/engineEvent";
import { engineSlice } from "@/state/engineSlice";
import { swapsSlice } from "@/state/swapsSlice";
import {
  withdrawDraftChanged,
  withdrawRefused,
  withdrawRequested,
  withdrawSlice,
} from "@/state/withdrawSlice";
import { WithdrawScreen } from "./WithdrawScreen";

vi.mock("@/engine-client/engine", () => ({
  openWaitingStep: vi.fn(async () => {}),
}));

const TXID = "ab".repeat(32);
const details = {
  txid: TXID,
  address: "tb1qtarget",
  amount_sats: 50_000,
  fee_sats: 300,
};

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const newStore = () =>
  configureStore({
    reducer: {
      withdraw: withdrawSlice.reducer,
      swaps: swapsSlice.reducer,
      engine: engineSlice.reducer,
    },
  });
type Store = ReturnType<typeof newStore>;

const withdrawalOf = (address: string, amountSats: number | null) =>
  expect.objectContaining({
    type: withdrawRequested.type,
    payload: expect.objectContaining({ address, amountSats }),
  });

const engineWith = (
  run: EngineState["run"] = vi.fn(async () => {}),
): EngineState =>
  ({
    walletOpen: true,
    activeWalletOperation: null,
    lifecycle: { phase: "ready" },
    run,
  }) as EngineState;

const render = (store: Store, engine = engineWith()) =>
  act(async () =>
    root.render(
      <Provider store={store}>
        <SnackbarProvider>
          <WithdrawScreen engine={engine} />
        </SnackbarProvider>
      </Provider>,
    ),
  );

const item = (testId: string) =>
  container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const field = (name: string) => item(`withdraw-${name}`) as HTMLInputElement;
const greyed = (name: string) => field(name).dataset.greyed === "true";
const fact = (name: string) => item(`withdraw-${name}`)!.textContent;
const buttons = () =>
  [
    ...container.querySelectorAll<HTMLElement>(
      '[data-testid="withdraw-step"] button',
    ),
  ].map((button) => button.dataset.testid);
const acts = (name: string) => {
  const button = item(`withdraw-${name}`) as HTMLButtonElement;
  return !button.disabled && button.getAttribute("aria-disabled") !== "true";
};
const phase = () => item("withdraw-step")?.dataset.phase;

const type = (name: string, value: string) =>
  act(async () => {
    const input = field(name);
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

function withdrawalAt(store: Store, step: BitcoinWithdrawStep): string {
  const { flowId } = store.dispatch(
    withdrawRequested("tb1qtarget", 50_000),
  ).payload;
  store.dispatch(
    engineEvent({
      channelName: "BitcoinWithdraw",
      event: { flow_id: flowId, step },
    }),
  );
  return flowId;
}

it("says that a withdrawal stops a swap start until the user answered its offer, and its button brings the prompt window forward", async () => {
  const store = newStore();
  const driver = (transition: SwapDriverTransition["transition"]) =>
    act(async () => {
      store.dispatch(
        engineEvent({
          channelName: "SwapDriverTransition",
          event: {
            swap_id: "swap-1",
            run_id: "run",
            kind: SwapDriverKind.Start,
            flow_id: "flow-1",
            transition,
          },
        }),
      );
    });
  await render(store);
  expect(item("withdraw-swap-start")).toBeNull();

  await driver({ type: "Started" });
  expect(item("withdraw-swap-start")?.textContent).toContain(
    "A withdrawal of that Bitcoin stops the swap.",
  );
  await act(async () => item("withdraw-swap-start-open")!.click());
  expect(openWaitingStep).toHaveBeenCalledOnce();

  await driver({ type: "Running" });
  expect(item("withdraw-swap-start")).toBeNull();
});

it("shows two empty fields and only Construct transaction at first", async () => {
  await render(newStore());

  expect(phase()).toBe("details");
  expect(greyed("address")).toBe(false);
  expect(greyed("amount")).toBe(false);
  expect(item("withdraw-facts")).toBeNull();
  expect(buttons()).toEqual(["withdraw-construct"]);
  expect(acts("construct")).toBe(false);
  expect(item("withdraw-notice")).toBeNull();
});

it("asks for the transaction once the address and the amount are valid, and greys them", async () => {
  const store = newStore();
  const dispatch = vi.spyOn(store, "dispatch");
  const run = vi.fn(async () => {});
  await render(store, engineWith(run));

  await type("address", "tb1qtarget");
  await type("amount", "0.0005");
  await act(async () => {});
  expect(run).toHaveBeenCalledWith({
    cmd: "validate_bitcoin_address",
    args: { address: "tb1qtarget", network: "testnet" },
  });
  expect(acts("construct")).toBe(true);

  await act(async () => item("withdraw-construct")!.click());

  expect(dispatch).toHaveBeenCalledWith(withdrawalOf("tb1qtarget", 50_000));
  expect(phase()).toBe("constructing");
  expect(greyed("address")).toBe(true);
  expect(greyed("amount")).toBe(true);
  expect(field("address").readOnly).toBe(true);
  expect(field("address").value).toBe("tb1qtarget");
  expect(field("amount").value).toBe("0.0005");
  expect(item("withdraw-notice")?.textContent).toBe(
    "The wallet is constructing the transaction. Nothing is sent yet.",
  );
  expect(buttons()).toEqual(["withdraw-construct"]);
  expect(acts("construct")).toBe(false);
});

it("refuses an amount under the dust limit", async () => {
  const store = newStore();
  await render(store);

  await type("address", "tb1qtarget");
  await type("amount", "0.000001");
  await act(async () => {});

  expect(acts("construct")).toBe(false);
  expect(item("withdraw-notice")?.textContent).toBe(
    "Enter an amount in BTC of at least 0.00000547.",
  );
});

it("says in the place of the notice why the Wasm engine refuses the address", async () => {
  const run = vi.fn(async () => {
    throw new Error("Invalid Bitcoin address: nope is not a Bitcoin address");
  });
  await render(newStore(), engineWith(run));

  await type("address", "nope");
  await type("amount", "0.0005");
  await act(async () => {});

  expect(acts("construct")).toBe(false);
  expect(item("withdraw-notice")?.textContent).toBe(
    "Invalid Bitcoin address: nope is not a Bitcoin address",
  );
  expect(field("address").getAttribute("aria-invalid")).toBe("true");
});

it("asks for the whole balance without an amount", async () => {
  const store = newStore();
  store.dispatch(withdrawDraftChanged({ address: "tb1qtarget" }));
  const dispatch = vi.spyOn(store, "dispatch");
  await render(store);
  await act(async () => {});
  expect(acts("construct")).toBe(false);

  await act(async () => item("withdraw-all")!.click());

  expect(store.getState().withdraw.draft.all).toBe(true);
  expect(greyed("amount")).toBe(true);
  expect(field("amount").placeholder).toBe("Whole balance");
  await act(async () => item("withdraw-construct")!.click());

  expect(dispatch).toHaveBeenCalledWith(withdrawalOf("tb1qtarget", null));
});

it("shows the facts of the built transaction in place of the fields, and sends the answer of the user", async () => {
  const store = newStore();
  const run = vi.fn(async () => {});
  withdrawalAt(store, {
    type: "Confirm",
    content: { request_id: "ask-1", details },
  });
  await render(store, engineWith(run));

  expect(phase()).toBe("confirm");
  expect(item("withdraw-address")).toBeNull();
  expect(item("withdraw-amount")).toBeNull();
  expect(fact("to")).toBe("tb1qtarget");
  expect(fact("receives")).toBe("0.00050000");
  expect(fact("fee")).toBe("0.00000300");
  expect(fact("txid")).toBe(TXID);
  expect(item("withdraw-txid")!.tagName).toBe("SPAN");
  expect(buttons()).toEqual(["withdraw-discard", "withdraw-publish"]);
  expect(item("withdraw-notice")).toBeNull();

  await act(async () => item("withdraw-publish")!.click());
  expect(run).toHaveBeenLastCalledWith({
    cmd: "resolve_withdraw",
    args: { request_id: "ask-1", accept: true },
  });

  await act(async () => item("withdraw-discard")!.click());
  expect(run).toHaveBeenLastCalledWith({
    cmd: "resolve_withdraw",
    args: { request_id: "ask-1", accept: false },
  });
});

it("keeps the address, amounts and transaction hash readable in a narrow window", async () => {
  const store = newStore();
  withdrawalAt(store, {
    type: "Confirm",
    content: {
      request_id: "ask",
      details: {
        txid: "aa",
        address: "tb1qtarget",
        amount_sats: 50_000,
        fee_sats: 300,
      },
    },
  });
  await render(store);

  for (const name of ["to", "receives", "fee", "txid"]) {
    const value = item(`withdraw-${name}`)!.closest("dd")!;
    expect(getComputedStyle(value).textOverflow).not.toBe("ellipsis");
    expect(getComputedStyle(value).whiteSpace).not.toBe("nowrap");
  }
});

it("shows only a busy Publish while the wallet is publishing the transaction", async () => {
  const store = newStore();
  withdrawalAt(store, { type: "Publishing", content: { details } });
  await render(store);

  expect(phase()).toBe("publishing");
  expect(fact("txid")).toBe(TXID);
  expect(item("withdraw-notice")?.textContent).toBe(
    "The wallet is publishing the transaction.",
  );
  expect(buttons()).toEqual(["withdraw-publish"]);
  expect(acts("publish")).toBe(false);
});

it("shows the hash of the published transaction as a link, and the empty fields again when the user is done", async () => {
  const store = newStore();
  withdrawalAt(store, { type: "Published", content: { details } });
  await render(store);

  expect(phase()).toBe("published");
  const hash = item("withdraw-txid") as HTMLAnchorElement;
  expect(hash.textContent).toBe(TXID);
  expect(hash.href).toMatch(new RegExp(`/tx/${TXID}$`));
  expect(item("withdraw-notice")?.textContent).toBe(
    "The transaction is published.",
  );
  expect(buttons()).toEqual(["withdraw-done"]);

  await act(async () => item("withdraw-done")!.click());

  expect(phase()).toBe("details");
  expect(field("address").value).toBe("");
  expect(item("withdraw-facts")).toBeNull();
  expect(item("withdraw-notice")).toBeNull();
  expect(buttons()).toEqual(["withdraw-construct"]);
  expect(store.getState().withdraw.shown).toBeNull();
});

it("says that the wallet is constructing the transaction before the Wasm engine reported a step", async () => {
  const store = newStore();
  store.dispatch(withdrawRequested("tb1qtarget", 50_000));
  await render(store);

  expect(phase()).toBe("constructing");
  expect(item("withdraw-notice")?.textContent).toBe(
    "The wallet is constructing the transaction. Nothing is sent yet.",
  );
});

it("is as at first after the user discarded the transaction: empty fields, no fact and no notice", async () => {
  const store = newStore();
  store.dispatch(
    withdrawDraftChanged({ address: "tb1qtarget", amount: "0.0005" }),
  );
  const flowId = withdrawalAt(store, {
    type: "Confirm",
    content: { request_id: "ask-1", details },
  });
  await render(store);
  expect(phase()).toBe("confirm");

  await act(async () =>
    store.dispatch(
      engineEvent({
        channelName: "BitcoinWithdraw",
        event: {
          flow_id: flowId,
          step: {
            type: "Discarded",
            content: { reason: BitcoinWithdrawDiscardReason.Rejected },
          },
        },
      }),
    ),
  );

  expect(phase()).toBe("details");
  expect(item("withdraw-notice")).toBeNull();
  expect(greyed("address")).toBe(false);
  expect(field("address").value).toBe("");
  expect(field("amount").value).toBe("");
  expect(item("withdraw-facts")).toBeNull();
  expect(buttons()).toEqual(["withdraw-construct"]);
  expect(store.getState().withdraw.shown).toBeNull();
});

it("goes back to the fields when the Wasm engine refuses the command, and says why", async () => {
  const store = newStore();
  store.dispatch(
    withdrawDraftChanged({ address: "tb1qtarget", amount: "0.0005" }),
  );
  const { flowId } = store.dispatch(
    withdrawRequested("tb1qtarget", 50_000),
  ).payload;
  store.dispatch(withdrawRefused({ flowId, error: "No wallet is open" }));
  await render(store);

  expect(phase()).toBe("details");
  expect(item("withdraw-notice")?.textContent).toBe(
    "The withdrawal did not start: No wallet is open",
  );
  expect(greyed("address")).toBe(false);
});

it("keeps the warning of a possible publication when the Wasm engine stopped", async () => {
  const store = newStore();
  store.dispatch(
    withdrawDraftChanged({ address: "tb1qtarget", amount: "0.0005" }),
  );
  withdrawalAt(store, {
    type: "Failed",
    content: { error: "The engine stopped.", maybe_published: true },
  });
  const run = vi.fn(async () => {
    throw new Error("the engine has stopped");
  });
  await render(store, {
    ...engineWith(run),
    lifecycle: { phase: "dead" },
  } as EngineState);

  const warning = item("withdraw-publication-warning")!;
  expect(warning.textContent).toContain(
    "Check Transactions before withdrawing again.",
  );
  expect(item("withdraw-step")!.contains(warning)).toBe(false);
  expect(run).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain("the engine has stopped");
  expect(acts("construct")).toBe(false);
});

it.each([true, false])(
  "keeps the form mounted when the withdrawal fails (maybe published: %s)",
  async (maybe_published) => {
    const store = newStore();
    const flowId = withdrawalAt(store, { type: "Building" });
    await render(store);
    const address = field("address");
    await act(async () => {
      store.dispatch(
        engineEvent({
          channelName: "BitcoinWithdraw",
          event: {
            flow_id: flowId,
            step: {
              type: "Failed",
              content: { error: "Storage refused", maybe_published },
            },
          },
        }),
      );
    });
    expect(field("address")).toBe(address);
  },
);

it("shows a failure together with an error of the fields", async () => {
  const store = newStore();
  store.dispatch(withdrawDraftChanged({ address: "tb1qtarget", amount: "0" }));
  withdrawalAt(store, {
    type: "Failed",
    content: { error: "Storage refused", maybe_published: true },
  });
  await render(store);

  expect(container.textContent).toContain("Storage refused");
  expect(container.textContent).toContain("Enter an amount in BTC");
});

it.each<[BitcoinWithdrawStep, string]>([
  [
    {
      type: "Discarded",
      content: { reason: BitcoinWithdrawDiscardReason.TimedOut },
    },
    "Nobody confirmed the transaction in time. The wallet discarded it, and nothing was sent.",
  ],
  [
    {
      type: "Failed",
      content: { error: "Insufficient funds", maybe_published: false },
    },
    "Insufficient funds",
  ],
  [
    {
      type: "Failed",
      content: { error: "Storage refused", maybe_published: true },
    },
    "Storage refused",
  ],
])("goes back to the fields after %o and says why", async (step, notice) => {
  const store = newStore();
  store.dispatch(
    withdrawDraftChanged({ address: "tb1qtarget", amount: "0.0005" }),
  );
  withdrawalAt(store, step);
  await render(store);

  expect(phase()).toBe("details");
  expect(item("withdraw-notice")?.textContent).toBe(notice);
  expect(item("withdraw-publication-warning") !== null).toBe(
    step.type === "Failed" && step.content.maybe_published,
  );
  expect(greyed("address")).toBe(false);
  expect(field("address").value).toBe("tb1qtarget");
  expect(field("amount").value).toBe("0.0005");
  expect(item("withdraw-facts")).toBeNull();
  await act(async () => {});
  expect(buttons()).toEqual(["withdraw-construct"]);
  expect(acts("construct")).toBe(true);
});

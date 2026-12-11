// @vitest-environment jsdom
import { configureStore, type UnknownAction } from "@reduxjs/toolkit";
import {
  type PastSwapRow,
  type ResumableSwap,
  StorageIssueReason,
  StorageKeyClass,
  SwapDriverKind,
  SwapDriverPhase,
  SwapTransactionKind,
  type WalletTransaction,
} from "gui-shared/models";
import { describe, expect, it } from "vitest";
import { engineEvent } from "@/protocol/engineEvent";
import { widgetSnapshot } from "./widgetSnapshot";
import {
  historySlice,
  pastSwapsReloaded,
  selectNoSwapStarted,
} from "./historySlice";
import engineQueriesReducer, {
  engineQueriesStopped,
  engineQueryRequested,
} from "./engineQueriesSlice";
import { store } from "./store";
import { swapsSlice } from "./swapsSlice";
import { walletReady } from "./walletSlice";

const reduce = historySlice.reducer;

const resumable: ResumableSwap[] = [
  {
    type: "Blocked",
    content: {
      swap_id: "blocked",
      key_class: StorageKeyClass.DocumentKey,
      reason: StorageIssueReason.MalformedKey,
    },
  },
];

const transactions: WalletTransaction[] = [
  {
    txid: "secret-txid",
    received_sats: 1,
    sent_sats: 0,
    confirmation: { type: "Confirmed", content: { height: 1, time: 1 } },
  },
];

describe("historySlice", () => {
  it("appends paginated history through the oldest entry", () => {
    const newest = pastSwap("newest", 3);
    const middle = pastSwap("middle", 2);
    const oldest = pastSwap("oldest", 1);
    let state = reduce(
      undefined,
      engineEvent({
        channelName: "PastSwaps",
        event: {
          swaps: [newest, middle],
          offset: 0,
          next_offset: 2,
        },
      }),
    );
    state = reduce(
      state,
      engineEvent({
        channelName: "PastSwaps",
        event: {
          swaps: [oldest],
          offset: 2,
        },
      }),
    );

    expect(state.pastSwaps.map((row) => row.content.swap_id)).toEqual([
      "newest",
      "middle",
      "oldest",
    ]);
    expect(state.pastSwapsNextOffset).toBeUndefined();
  });

  it("takes the unfinished swaps and the transactions from their channels", () => {
    let state = reduce(
      undefined,
      engineEvent({ channelName: "ResumableSwaps", event: resumable }),
    );
    state = reduce(
      state,
      engineEvent({ channelName: "WalletTransactions", event: transactions }),
    );

    expect(state.resumableSwaps).toEqual(resumable);
    expect(state.walletTransactions).toEqual(transactions);
  });

  it("forgets the history of the previous wallet, and the pages on a reload", () => {
    let state = reduce(
      undefined,
      engineEvent({ channelName: "ResumableSwaps", event: resumable }),
    );
    state = reduce(
      state,
      engineEvent({
        channelName: "PastSwaps",
        event: { swaps: [pastSwap("old", 1)], offset: 0, next_offset: 1 },
      }),
    );

    const reloaded = reduce(state, pastSwapsReloaded());
    expect(reloaded.pastSwaps).toEqual([]);
    expect(reloaded.pastSwapsNextOffset).toBe(0);
    expect(reloaded.resumableSwaps).toEqual(resumable);

    expect(
      reduce(
        state,
        walletReady({
          fingerprint: "new-wallet",
          address: "new-address",
          network: "testnet",
          peer_id: "new-peer",
        }),
      ),
    ).toEqual(reduce(undefined, { type: "init" }));
  });
});

describe("selectNoSwapStarted", () => {
  const emptyLists = [
    engineEvent({ channelName: "ResumableSwaps", event: [] }),
    engineEvent({ channelName: "WalletTransactions", event: [] }),
  ];

  const noSwapStarted = (...actions: UnknownAction[]) => {
    const swapStore = configureStore({
      reducer: {
        history: historySlice.reducer,
        swaps: swapsSlice.reducer,
        engineQueries: engineQueriesReducer,
      },
    });
    for (const action of actions) swapStore.dispatch(action);
    return selectNoSwapStarted(swapStore.getState());
  };

  it("is true once both lists are read and have no swap", () => {
    expect(noSwapStarted(...emptyLists)).toBe(true);
    expect(
      noSwapStarted(
        ...emptyLists,
        engineQueryRequested({ key: "walletTransactions", requestId: "again" }),
      ),
    ).toBe(true);
    expect(
      noSwapStarted(
        ...emptyLists,
        engineEvent({ channelName: "WalletTransactions", event: transactions }),
      ),
    ).toBe(true);
  });

  it.each<[string, UnknownAction[]]>([
    ["no list is read", []],
    [
      "the first reads still run",
      [
        engineQueryRequested({ key: "resumableSwaps", requestId: "first" }),
        engineQueryRequested({ key: "walletTransactions", requestId: "first" }),
      ],
    ],
    ["only the unfinished swaps are read", [emptyLists[0]]],
    ["only the wallet transactions are read", [emptyLists[1]]],
    ["the reads failed", [...emptyLists, engineQueriesStopped("stopped")]],
    [
      "another wallet opened",
      [
        ...emptyLists,
        walletReady({
          fingerprint: "other-wallet",
          address: "other-address",
          network: "testnet",
          peer_id: "other-peer",
        }),
      ],
    ],
  ])("is false while %s", (_, actions) => {
    expect(noSwapStarted(...actions)).toBe(false);
  });

  it.each<[string, UnknownAction]>([
    [
      "an unfinished swap",
      engineEvent({ channelName: "ResumableSwaps", event: resumable }),
    ],
    [
      "a wallet transaction of a swap",
      engineEvent({
        channelName: "WalletTransactions",
        event: [{ ...transactions[0], swap: transactionSwap("finished") }],
      }),
    ],
    [
      "a live swap driver",
      engineEvent({
        channelName: "SwapDrivers",
        event: [
          {
            swap_id: "running",
            kind: SwapDriverKind.Resume,
            phase: SwapDriverPhase.Running,
          },
        ],
      }),
    ],
  ])("is false after %s", (_, action) => {
    expect(noSwapStarted(...emptyLists, action)).toBe(false);
  });
});

it("gives a widget its resumable swaps without the history or the wallet transactions", () => {
  store.dispatch(
    engineEvent({ channelName: "WalletTransactions", event: transactions }),
  );
  store.dispatch(
    engineEvent({
      channelName: "PastSwaps",
      event: { swaps: [pastSwap("swap", 1)], offset: 0 },
    }),
  );
  const snapshot = widgetSnapshot(store.getState(), {
    makerPeer: "maker-peer",
    ownsSwap: () => true,
    walletToken: () => "token",
    bitcoinRevision: () => 1,
  });
  expect(Object.keys(snapshot)).not.toContain("history");
  const text = JSON.stringify(snapshot);
  for (const secret of ["secret-txid", "4receive-address"])
    expect(text).not.toContain(secret);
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

function transactionSwap(
  swapId: string,
): NonNullable<WalletTransaction["swap"]> {
  return {
    swap_id: swapId,
    kind: SwapTransactionKind.BitcoinLock,
    btc_amount: 100_000,
    xmr_amount: 2_000_000_000_000,
    state_name: "xmr is redeemed",
    transactions: [],
    monero_receive_address: "4receive-address",
    states: [],
  };
}

import type {
  ReadyResumableSwap,
  ResumableSwap,
  WalletTransaction,
  WalletTransactionSwap,
} from "gui-shared/models";
import { useMemo } from "react";
import { parseStateTimestamp } from "@/features/swap/ResumableSwapRows";
import {
  selectResumableSwaps,
  selectWalletTransactions,
  type PagePastSwapRow,
} from "@/state/historySlice";
import { useBrowserSelector } from "@/state/store";
import { selectSwapDrivers, type BrowserSwapDriver } from "@/state/swapsSlice";

export interface InProgressSwap {
  swap_id: string;
  btc_amount: number;
  xmr_amount: number;
  state_name: string;
  updated_at_micros: number;
  running: boolean;
  record: WalletTransactionSwap | null;
}

function newest(
  swap: ReadyResumableSwap,
  records: Map<string, WalletTransactionSwap>,
) {
  const listed = parseStateTimestamp(swap.updated_at) * 1_000;
  const record = records.get(swap.swap_id);
  const last = record?.states.at(-1);
  if (record === undefined || last === undefined) {
    return { ...swap, updated_at_micros: listed };
  }
  return last.entered_at_micros >= listed
    ? {
        ...swap,
        state_name: record.state_name,
        updated_at_micros: last.entered_at_micros,
      }
    : { ...swap, updated_at_micros: listed };
}

export function inProgressSwaps({
  resumable,
  transactions,
  drivers,
  finished,
}: {
  resumable: ResumableSwap[];
  transactions: WalletTransaction[];
  drivers: Record<string, BrowserSwapDriver>;
  finished: PagePastSwapRow[];
}): InProgressSwap[] {
  const records = new Map(
    transactions.flatMap(({ swap }) =>
      swap === undefined ? [] : [[swap.swap_id, swap] as const],
    ),
  );
  const done = new Set(finished.map((row) => row.content.swap_id));
  for (const record of records.values())
    if (record.finished_at_micros !== undefined) done.add(record.swap_id);

  const listed = new Set(
    resumable.flatMap((entry) =>
      entry.content.swap_id === undefined ? [] : [entry.content.swap_id],
    ),
  );
  const swaps = [
    ...resumable.flatMap((entry) =>
      entry.type === "Ready" ? [newest(entry.content, records)] : [],
    ),
    ...[...records.values()].flatMap((record) => {
      const last = record.states.at(-1);
      if (listed.has(record.swap_id) || last === undefined) return [];
      return [{ ...record, updated_at_micros: last.entered_at_micros }];
    }),
  ];

  const shown = new Set<string>();
  return swaps
    .filter((swap) => !done.has(swap.swap_id))
    .sort((a, b) => b.updated_at_micros - a.updated_at_micros)
    .filter((swap) => {
      if (shown.has(swap.swap_id)) return false;
      shown.add(swap.swap_id);
      return true;
    })
    .map(
      ({ swap_id, btc_amount, xmr_amount, state_name, updated_at_micros }) => ({
        swap_id,
        btc_amount,
        xmr_amount,
        state_name,
        updated_at_micros,
        running: drivers[swap_id]?.phase != null,
        record: records.get(swap_id) ?? null,
      }),
    );
}

export function useInProgressSwaps(
  finished: PagePastSwapRow[],
): InProgressSwap[] {
  const resumable = useBrowserSelector(selectResumableSwaps);
  const transactions = useBrowserSelector(selectWalletTransactions);
  const drivers = useBrowserSelector(selectSwapDrivers);
  return useMemo(
    () => inProgressSwaps({ resumable, transactions, drivers, finished }),
    [resumable, transactions, drivers, finished],
  );
}

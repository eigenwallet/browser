import {
  Box,
  ButtonBase,
  IconButton,
  Skeleton,
  Tooltip,
  Typography,
} from "@mui/material";
import { ArrowOutward } from "@mui/icons-material";
import { alpha, type Theme } from "@mui/material/styles";
import { PiconeroAmount } from "gui-shared/components";
import {
  SwapTransactionKind,
  type WalletTransaction,
  type WalletTransactionSwap,
} from "gui-shared/models";
import {
  getBitcoinTxExplorerUrl,
  getMoneroTxExplorerUrl,
} from "gui-shared/utils";
import { useState, type ReactNode } from "react";
import type { EngineQueryStatus } from "./engineQuery";
import {
  exactAmount,
  SwapRecordDetailsDialog,
  VISUALLY_HIDDEN_SX,
} from "./pastSwapViews";
import SectionHeading from "./SectionHeading";
import { EngineQueryFailureAlert } from "./storageSyncViews";

type ActivityFilter = "all" | "deposits" | "swaps";

const FILTERS: { value: ActivityFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "deposits", label: "Deposits" },
  { value: "swaps", label: "Swaps" },
];

type Tile = "in" | "out" | "swap" | "refund";

const SWAP_ROW: Record<SwapTransactionKind, { title: string; tile: Tile }> = {
  [SwapTransactionKind.BitcoinLock]: {
    title: "Bitcoin locked for a swap",
    tile: "swap",
  },
  [SwapTransactionKind.BitcoinRefund]: {
    title: "Swap refunded",
    tile: "refund",
  },
  [SwapTransactionKind.BitcoinPartialRefund]: {
    title: "Swap partly refunded",
    tile: "refund",
  },
  [SwapTransactionKind.BitcoinEarlyRefund]: {
    title: "Swap refunded early",
    tile: "refund",
  },
  [SwapTransactionKind.BitcoinAmnesty]: {
    title: "Swap amnesty received",
    tile: "refund",
  },
  [SwapTransactionKind.BitcoinMercy]: {
    title: "Swap mercy received",
    tile: "refund",
  },
  [SwapTransactionKind.BitcoinCancel]: {
    title: "Swap cancelled",
    tile: "refund",
  },
  [SwapTransactionKind.BitcoinWithhold]: {
    title: "Swap deposit withheld",
    tile: "out",
  },
  [SwapTransactionKind.MoneroLock]: {
    title: "Monero locked for a swap",
    tile: "swap",
  },
  [SwapTransactionKind.MoneroRedeem]: {
    title: "Monero redeemed",
    tile: "swap",
  },
};

const AMBER = "#ffc043";

function tileSx(tile: Tile) {
  return (theme: Theme) => {
    switch (tile) {
      case "in":
        return {
          bgcolor: alpha(theme.palette.success.main, 0.14),
          color: "success.main",
        };
      case "out":
        return { bgcolor: "action.selected", color: "text.primary" };
      case "swap":
        return {
          bgcolor: alpha(theme.palette.primary.main, 0.16),
          color: "primary.main",
        };
      case "refund":
        return {
          bgcolor: alpha(AMBER, 0.16),
          color: theme.palette.mode === "dark" ? AMBER : "#8a5a00",
        };
    }
  };
}

const TILE_GLYPH: Record<Tile, string> = {
  in: "↓",
  out: "↑",
  swap: "⇄",
  refund: "↺",
};

function seenAt(transaction: WalletTransaction): number | undefined {
  return transaction.confirmation.type === "Confirmed"
    ? transaction.confirmation.content.time
    : transaction.confirmation.content.last_seen;
}

function shortAddress(address: string): string {
  return address.length <= 16
    ? address
    : `${address.slice(0, 8)}…${address.slice(-5)}`;
}

function signedBitcoin(sats: number): string {
  return `${sats < 0 ? "−" : "+"}${exactAmount(Math.abs(sats), 8)} BTC`;
}

const TESTNET = import.meta.env.VITE_NETWORK !== "mainnet";

type ActivityEntry = {
  txid: string;
  title: string;
  tile: Tile;
  detail: ReactNode;
  amount: ReactNode;
  credit: boolean;
  pending: boolean;
  seconds: number | undefined;
  swap: WalletTransactionSwap | undefined;
  explorerUrl: string;
};

function bitcoinEntry(transaction: WalletTransaction): ActivityEntry {
  const { swap, txid } = transaction;
  const spends = transaction.sent_sats > 0;
  const address =
    transaction.address === undefined
      ? null
      : spends
        ? `to ${shortAddress(transaction.address)}`
        : shortAddress(transaction.address);
  const net = transaction.received_sats - transaction.sent_sats;
  return {
    txid,
    ...(swap === undefined
      ? spends
        ? { title: "Sent", tile: "out" as const }
        : { title: "Received", tile: "in" as const }
      : SWAP_ROW[swap.kind]),
    detail:
      swap?.kind === SwapTransactionKind.BitcoinLock ? (
        <span>
          → <PiconeroAmount amount={swap.xmr_amount} />
        </span>
      ) : (
        address !== null && <span>{address}</span>
      ),
    amount: signedBitcoin(net),
    credit: net > 0,
    pending: transaction.confirmation.type === "Unconfirmed",
    seconds: seenAt(transaction),
    swap,
    explorerUrl: getBitcoinTxExplorerUrl(txid, TESTNET),
  };
}

function moneroRedeemEntry(
  swap: WalletTransactionSwap,
  txid: string,
): ActivityEntry {
  const finished = swap.finished_at_micros;
  return {
    txid,
    ...SWAP_ROW[SwapTransactionKind.MoneroRedeem],
    detail: null,
    amount: (
      <>
        +<PiconeroAmount amount={swap.xmr_amount} />
      </>
    ),
    credit: true,
    pending: finished === undefined,
    seconds:
      finished === undefined ? undefined : Math.floor(finished / 1_000_000),
    swap,
    explorerUrl: getMoneroTxExplorerUrl(txid, TESTNET),
  };
}

function activityEntries(transactions: WalletTransaction[]): ActivityEntry[] {
  const entries = transactions.map(bitcoinEntry);
  for (const { swap } of transactions) {
    const redeem = swap?.transactions.find(
      ({ kind }) => kind === SwapTransactionKind.MoneroRedeem,
    );
    if (
      swap === undefined ||
      redeem === undefined ||
      entries.some(({ txid }) => txid === redeem.txid)
    ) {
      continue;
    }
    const entry = moneroRedeemEntry(swap, redeem.txid);
    const { seconds } = entry;
    const older =
      seconds === undefined
        ? 0
        : entries.findIndex(
            (other) =>
              !other.pending &&
              other.seconds !== undefined &&
              other.seconds <= seconds,
          );
    entries.splice(older === -1 ? entries.length : older, 0, entry);
  }
  return entries;
}

function matchesFilter(entry: ActivityEntry, filter: ActivityFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "deposits":
      return entry.tile === "in";
    case "swaps":
      return entry.swap !== undefined;
  }
}

const dayFormat = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "long",
});
const dayWithYearFormat = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "long",
  year: "numeric",
});
const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });

function dateOf(seconds: number): Date {
  const date = new Date(seconds * 1_000);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid transaction timestamp: ${seconds}`);
  }
  return date;
}

function dayLabel(date: Date, now: Date): string {
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const daysAgo = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (daysAgo === 0) return "Today";
  if (daysAgo === 1) return "Yesterday";
  return date.getFullYear() === now.getFullYear()
    ? dayFormat.format(date)
    : dayWithYearFormat.format(date);
}

function groupByDay(
  entries: ActivityEntry[],
  now: Date,
): { label: string; entries: ActivityEntry[] }[] {
  const groups: { label: string; entries: ActivityEntry[] }[] = [];
  for (const entry of entries) {
    const label =
      entry.seconds === undefined
        ? "Pending"
        : dayLabel(dateOf(entry.seconds), now);
    const last = groups.at(-1);
    if (last?.label === label) last.entries.push(entry);
    else groups.push({ label, entries: [entry] });
  }
  return groups;
}

function Tag({ children, tone }: { children: ReactNode; tone: Tile }) {
  return (
    <Box
      component="span"
      sx={[
        tileSx(tone),
        {
          display: "inline-flex",
          alignItems: "center",
          borderRadius: 99,
          px: 1,
          py: "2px",
          fontSize: 11,
          fontWeight: 500,
          lineHeight: 1.4,
          whiteSpace: "nowrap",
        },
      ]}
    >
      {children}
    </Box>
  );
}

function ActivityRow({
  entry,
  onOpenSwap,
}: {
  entry: ActivityEntry;
  onOpenSwap: (swap: WalletTransactionSwap) => void;
}) {
  const { amount, credit, detail, pending, seconds, swap, tile, title, txid } =
    entry;

  const content = (
    <>
      <Box
        aria-hidden
        sx={[
          tileSx(tile),
          {
            width: 38,
            height: 38,
            flex: "none",
            display: "grid",
            placeItems: "center",
            borderRadius: 3,
            fontSize: 17,
          },
        ]}
      >
        {TILE_GLYPH[tile]}
      </Box>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography
          component="div"
          fontWeight={500}
          sx={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 0.75,
          }}
        >
          {title}
          {swap !== undefined && <Tag tone="swap">Swap</Tag>}
        </Typography>
        <Typography
          component="div"
          variant="body2"
          color="text.secondary"
          sx={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            columnGap: 0.75,
            overflowWrap: "anywhere",
          }}
        >
          {detail}
          {pending && <Tag tone="refund">Pending</Tag>}
        </Typography>
      </Box>
      <Box
        sx={{
          display: "grid",
          justifyItems: "end",
          gap: 0.25,
          textAlign: "right",
          whiteSpace: "nowrap",
        }}
      >
        <Typography
          component="span"
          fontWeight={600}
          data-testid="wallet-activity-amount"
          sx={{
            fontVariantNumeric: "tabular-nums",
            color: credit ? "success.main" : "text.primary",
          }}
        >
          {amount}
        </Typography>
        {seconds !== undefined && (
          <Typography variant="body2" color="text.secondary">
            {timeFormat.format(dateOf(seconds))}
            {swap !== undefined && " ›"}
          </Typography>
        )}
      </Box>
    </>
  );

  const rowSx = {
    flex: 1,
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: 1.5,
    px: 1.75,
    py: 1.5,
    textAlign: "left",
  } as const;

  return (
    <Box component="li" sx={{ display: "flex", alignItems: "center" }}>
      {swap === undefined ? (
        <Box data-testid={`wallet-activity-${txid}`} sx={rowSx}>
          {content}
        </Box>
      ) : (
        <ButtonBase
          component="div"
          data-testid={`wallet-activity-${txid}`}
          aria-label={`${title}: show swap details`}
          onClick={() => onOpenSwap(swap)}
          sx={[rowSx, { "&:hover": { bgcolor: "action.selected" } }]}
        >
          {content}
        </ButtonBase>
      )}
      <Tooltip title="Open in block explorer">
        <IconButton
          component="a"
          href={entry.explorerUrl}
          target="_blank"
          rel="noopener noreferrer"
          size="small"
          aria-label="Open in block explorer"
          data-testid="wallet-activity-explorer"
          sx={{ mr: 1, color: "text.secondary" }}
        >
          <ArrowOutward fontSize="small" />
        </IconButton>
      </Tooltip>
    </Box>
  );
}

function ActivityFilterControl({
  value,
  onChange,
}: {
  value: ActivityFilter;
  onChange: (filter: ActivityFilter) => void;
}) {
  return (
    <Box
      role="group"
      aria-label="Show"
      sx={{
        display: "inline-flex",
        gap: "2px",
        p: "3px",
        borderRadius: "10px",
        bgcolor: "action.hover",
      }}
    >
      {FILTERS.map((filter) => {
        const selected = filter.value === value;
        return (
          <ButtonBase
            key={filter.value}
            aria-pressed={selected}
            data-testid={`wallet-activity-filter-${filter.value}`}
            onClick={() => onChange(filter.value)}
            sx={{
              px: 1.5,
              py: 0.625,
              borderRadius: "8px",
              fontSize: 13,
              fontWeight: 500,
              color: selected ? "#000000" : "text.secondary",
              bgcolor: selected ? "#ffffff" : "transparent",
              boxShadow: selected ? "0 1px 3px rgba(0, 0, 0, 0.12)" : "none",
            }}
          >
            {filter.label}
          </ButtonBase>
        );
      })}
    </Box>
  );
}

function ActivitySkeleton() {
  return (
    <Box role="status" data-testid="wallet-activity-loading">
      <Typography component="span" sx={VISUALLY_HIDDEN_SX}>
        Loading transactions
      </Typography>
      <Box
        aria-hidden
        sx={{ borderRadius: 3.5, bgcolor: "action.hover", px: 1.75, py: 0.5 }}
      >
        {[0, 1, 2].map((index) => (
          <Box
            key={index}
            sx={{ display: "flex", alignItems: "center", gap: 1.5, py: 1 }}
          >
            <Skeleton variant="rounded" width={38} height={38} />
            <Box sx={{ flex: 1 }}>
              <Skeleton variant="text" sx={{ width: "8rem" }} />
              <Skeleton variant="text" sx={{ width: "10rem" }} />
            </Box>
            <Skeleton variant="text" sx={{ width: 110 }} />
          </Box>
        ))}
      </Box>
    </Box>
  );
}

const EMPTY_TEXT: Record<ActivityFilter, string> = {
  all: "No transactions yet. Bitcoin sent to the address above shows here.",
  deposits: "No deposits yet.",
  swaps: "No swap transactions yet.",
};

export function WalletActivity({
  transactions,
  status,
  onRetry,
  engineDied = false,
  now = new Date(),
}: {
  transactions: WalletTransaction[];
  status: EngineQueryStatus;
  onRetry: () => void;
  engineDied?: boolean;
  now?: Date;
}) {
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [openSwap, setOpenSwap] = useState<WalletTransactionSwap | null>(null);
  const shown = activityEntries(transactions).filter((entry) =>
    matchesFilter(entry, filter),
  );
  const loading = status.type === "pending" && transactions.length === 0;

  return (
    <Box
      data-testid="wallet-activity"
      sx={{ display: "flex", flexDirection: "column", gap: 1 }}
    >
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 1,
        }}
      >
        <SectionHeading>Activity</SectionHeading>
        <ActivityFilterControl value={filter} onChange={setFilter} />
      </Box>
      <EngineQueryFailureAlert
        status={status}
        title="Could not read the wallet transactions"
        onRetry={onRetry}
        engineDied={engineDied}
      />
      {loading && <ActivitySkeleton />}
      {!loading && status.type !== "failed" && shown.length === 0 && (
        <Typography variant="body2" color="text.secondary">
          {EMPTY_TEXT[filter]}
        </Typography>
      )}
      {groupByDay(shown, now).map((group, index) => (
        <Box key={`${index}-${group.label}`} component="section">
          <Typography
            component="h3"
            variant="caption"
            color="text.secondary"
            sx={{
              display: "block",
              mt: 1,
              mb: 0.75,
              textTransform: "uppercase",
              letterSpacing: "0.05em",
            }}
          >
            {group.label}
          </Typography>
          <Box
            component="ul"
            aria-label={group.label}
            sx={{
              listStyle: "none",
              m: 0,
              p: 0,
              overflow: "hidden",
              borderRadius: 3.5,
              bgcolor: "action.hover",
              "& > li + li": {
                borderTop: "1px solid rgba(127, 127, 127, 0.22)",
              },
            }}
          >
            {group.entries.map((entry) => (
              <ActivityRow
                key={entry.txid}
                entry={entry}
                onOpenSwap={setOpenSwap}
              />
            ))}
          </Box>
        </Box>
      ))}
      {openSwap !== null && (
        <SwapRecordDetailsDialog
          swap={openSwap}
          open
          onClose={() => setOpenSwap(null)}
        />
      )}
    </Box>
  );
}

import { Box, Button, IconButton, Tooltip, Typography } from "@mui/material";
import { ArrowOutward, InfoOutlined } from "@mui/icons-material";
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
import type { ReactNode } from "react";
import { ActivityTile } from "@/shared/ui/activityTiles";
import { DataTable, dateColumn, type DataColumn } from "@/shared/ui/DataTable";
import {
  DetailsDialogFrame,
  DetailsRow,
  MonospaceCopy,
} from "@/features/past-swaps/SwapDetailsDialog";
import type { EngineQueryStatus } from "@/protocol/engineQuery";
import {
  exactAmount,
  SwapRecordDetailsDialog,
} from "@/features/past-swaps/pastSwapViews";
import { EngineQueryFailureAlert } from "@/shared/ui/EngineQueryFailureAlert";
import { useRowDetails } from "@/shared/ui/useRowDetails";

type Tile = "in" | "out" | "swap" | "refund";

const SWAP_ROW: Record<SwapTransactionKind, { title: string; tile: Tile }> = {
  [SwapTransactionKind.BitcoinLock]: {
    title: "Bitcoin locked for a swap",
    tile: "swap",
  },
  [SwapTransactionKind.BitcoinApollo]: {
    title: "Swap data backed up on-chain",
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

function tileSx(tile: Tile) {
  return (theme: Theme) => {
    switch (tile) {
      case "in":
        return {
          bgcolor: alpha(theme.palette.success.main, 0.14),
          color: "success.tint",
        };
      case "out":
        return { bgcolor: "action.selected", color: "text.primary" };
      case "swap":
        return {
          bgcolor: alpha(theme.palette.primary.main, 0.16),
          color: "primary.tint",
        };
      case "refund":
        return {
          bgcolor: alpha(theme.palette.warning.tint!, 0.16),
          color: "warning.tint",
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
  details:
    | { type: "swap"; swap: WalletTransactionSwap }
    | { type: "transaction"; transaction: WalletTransaction };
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
    details:
      swap === undefined
        ? { type: "transaction", transaction }
        : { type: "swap", swap },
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
    details: { type: "swap", swap },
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

function dateOf(seconds: number | undefined): Date | undefined {
  if (seconds === undefined) return undefined;
  const date = new Date(seconds * 1_000);
  if (Number.isNaN(date.getTime())) {
    return undefined;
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

function dateText(entry: ActivityEntry, now: Date): string | null {
  const date = dateOf(entry.seconds);
  if (date !== undefined) {
    return `${dayLabel(date, now)}, ${timeFormat.format(date)}`;
  }
  return entry.pending ? null : "Date unknown";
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

function EntryCell({ entry }: { entry: ActivityEntry }) {
  const { detail, pending, swap, tile, title } = entry;
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
      <Box
        aria-hidden
        sx={[
          tileSx(tile),
          {
            width: 36,
            height: 36,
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
          {swap !== undefined && (
            <Tag tone="swap">Swap {swap.swap_id.slice(0, 5)}</Tag>
          )}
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
    </Box>
  );
}

function ExplorerButton({ url, row }: { url: string; row: string }) {
  return (
    <Tooltip title="Open in block explorer">
      <IconButton
        component="a"
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        size="small"
        aria-label={`Open in block explorer: ${row}`}
        data-testid="wallet-activity-explorer"
        sx={{ color: "text.secondary" }}
      >
        <ArrowOutward fontSize="small" />
      </IconButton>
    </Tooltip>
  );
}

function TransactionDetailsDialog({
  entry,
  transaction,
  date,
  open,
  onClose,
}: {
  entry: ActivityEntry;
  transaction: WalletTransaction;
  date: string | null;
  open: boolean;
  onClose: () => void;
}) {
  const { address, fee_sats: fee, txid } = transaction;
  const spends = transaction.sent_sats > 0;
  return (
    <DetailsDialogFrame
      title="Transaction details"
      titleId="wallet-transaction-details-title"
      testId={`wallet-transaction-details-dialog-${txid}`}
      open={open}
      onClose={onClose}
      actions={
        <Button
          component="a"
          href={entry.explorerUrl}
          target="_blank"
          rel="noopener noreferrer"
          variant="outlined"
          startIcon={<ArrowOutward />}
        >
          Open in block explorer
        </Button>
      }
    >
      <ActivityTile label="Transaction" component="div">
        <DetailsRow label="Type">{entry.title}</DetailsRow>
        <DetailsRow label={spends ? "Amount, fee included" : "Amount"}>
          {entry.amount}
        </DetailsRow>
        {spends && fee !== undefined && (
          <DetailsRow label="Of which network fee">
            {exactAmount(fee, 8)} BTC
          </DetailsRow>
        )}
        <DetailsRow label="Status">
          {entry.pending ? "Pending" : "Confirmed"}
        </DetailsRow>
        {date !== null && <DetailsRow label="Date">{date}</DetailsRow>}
        {address !== undefined && (
          <DetailsRow label={spends ? "First address paid" : "Received at"}>
            <MonospaceCopy value={address} copyLabel="Copy address" />
          </DetailsRow>
        )}
        <DetailsRow label="Transaction ID">
          <MonospaceCopy value={txid} copyLabel="Copy transaction ID" />
        </DetailsRow>
      </ActivityTile>
    </DetailsDialogFrame>
  );
}

function EntryDetailsDialog({
  entry,
  now,
  open,
  onClose,
}: {
  entry: ActivityEntry;
  now: Date;
  open: boolean;
  onClose: () => void;
}) {
  const { details } = entry;
  if (details.type === "swap") {
    return (
      <SwapRecordDetailsDialog
        swap={details.swap}
        open={open}
        onClose={onClose}
      />
    );
  }
  return (
    <TransactionDetailsDialog
      entry={entry}
      transaction={details.transaction}
      date={dateText(entry, now)}
      open={open}
      onClose={onClose}
    />
  );
}

function activityColumns(
  now: Date,
  onOpen: (entry: ActivityEntry) => void,
): DataColumn<ActivityEntry>[] {
  return [
    dateColumn((entry) => dateText(entry, now)),
    {
      key: "transaction",
      title: "Transaction",
      render: (entry) => <EntryCell entry={entry} />,
      narrow: { gridColumn: 1, gridRow: 1 },
    },
    {
      key: "amount",
      title: "Amount",
      align: "right",
      render: ({ amount, credit }) => (
        <Typography
          component="span"
          fontWeight={600}
          data-testid="wallet-activity-amount"
          sx={{
            whiteSpace: "nowrap",
            fontVariantNumeric: "tabular-nums",
            color: credit ? "success.main" : "text.primary",
          }}
        >
          {amount}
        </Typography>
      ),
      narrow: { gridColumn: 2, gridRow: 1, textAlign: "right" },
    },
    {
      key: "actions",
      title: "Actions",
      hideTitle: true,
      fit: true,
      render: (entry) => {
        const date = dateText(entry, now);
        const row = date === null ? entry.title : `${entry.title}, ${date}`;
        return (
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
            <Tooltip title="View details">
              <IconButton
                size="small"
                aria-label={`View details: ${row}`}
                data-testid={`wallet-activity-details-${entry.txid}`}
                onClick={() => onOpen(entry)}
                sx={{ color: "text.secondary" }}
              >
                <InfoOutlined fontSize="small" />
              </IconButton>
            </Tooltip>
            <ExplorerButton url={entry.explorerUrl} row={row} />
          </Box>
        );
      },
      narrow: { gridColumn: 3, gridRow: 1 },
    },
  ];
}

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
  const shown = activityEntries(transactions);
  const { show, details } = useRowDetails(shown, (entry) => entry.txid);
  const loading = status.type === "pending" && transactions.length === 0;
  const empty = !loading && status.type !== "failed" && shown.length === 0;

  return (
    <Box
      data-testid="wallet-activity"
      sx={{ display: "flex", flexDirection: "column", gap: 1 }}
    >
      <EngineQueryFailureAlert
        status={status}
        title="Could not read the wallet transactions"
        onRetry={onRetry}
        engineDied={engineDied}
      />
      {empty && (
        <Typography variant="body2" color="text.secondary">
          No transactions yet. Bitcoin sent to your wallet address shows here.
        </Typography>
      )}
      {(loading || shown.length > 0 || empty) && (
        <DataTable
          label="Transactions"
          columns={activityColumns(now, show)}
          rows={shown}
          rowKey={(entry) => entry.txid}
          rowTestId={(entry) => `wallet-activity-${entry.txid}`}
          rowAction={(entry) => () => show(entry)}
          loading={{
            rows: loading ? 3 : 0,
            label: "Loading transactions",
            testId: "wallet-activity-loading",
          }}
          emptyRows={3}
          narrowColumns="minmax(0, 1fr) auto auto"
        />
      )}
      {details && (
        <EntryDetailsDialog
          entry={details.row}
          now={now}
          open={details.open}
          onClose={details.onClose}
        />
      )}
    </Box>
  );
}

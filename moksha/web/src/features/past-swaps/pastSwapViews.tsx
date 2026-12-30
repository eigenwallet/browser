import ArrowForwardRoundedIcon from "@mui/icons-material/ArrowForwardRounded";
import CheckRoundedIcon from "@mui/icons-material/CheckRounded";
import ErrorOutlineRoundedIcon from "@mui/icons-material/ErrorOutlineRounded";
import InfoOutlined from "@mui/icons-material/InfoOutlined";
import PauseRoundedIcon from "@mui/icons-material/PauseRounded";
import SwapHorizIcon from "@mui/icons-material/SwapHoriz";
import UndoRoundedIcon from "@mui/icons-material/UndoRounded";
import {
  Box,
  Button,
  CircularProgress,
  IconButton,
  Tooltip,
  Typography,
} from "@mui/material";
import {
  BitcoinIcon,
  MoneroIcon,
  PiconeroAmount,
  SatsAmount,
} from "gui-shared/components";
import {
  BobStateName,
  bobStateNameToHumanReadable,
  SwapTransactionKind,
  type UnreadablePastSwap,
} from "gui-shared/models";
import {
  getBitcoinTxExplorerUrl,
  getMoneroTxExplorerUrl,
} from "gui-shared/utils";
import { useRef, useState, type ReactNode, type Ref } from "react";
import { ActivityTile } from "@/shared/ui/activityTiles";
import {
  DataTable,
  dateColumn,
  NARROW_INDENT,
  type DataColumn,
} from "@/shared/ui/DataTable";
import ExpandableErrorDetails from "@/shared/ui/ExpandableErrorDetails";
import ExplorerButton from "@/shared/ui/ExplorerButton";
import type { PagePastSwap, PagePastSwapRow } from "@/state/historySlice";
import type { EngineQueryStatus } from "@/protocol/engineQuery";
import {
  DetailsDialogFrame,
  DetailsRow,
  InformationIcon,
  MonospaceCopy,
  ReceiveAddressTile,
  SwapProgressTile,
} from "./SwapDetailsDialog";
import { EngineQueryFailureAlert } from "@/shared/ui/EngineQueryFailureAlert";
import { TESTNET } from "@/shared/lib/buildNetwork";
import { formatFinishedAt } from "@/shared/lib/formatTime";
import { HOME, routeHref } from "@/app/routes";
import { useInProgressSwaps, type InProgressSwap } from "./inProgressSwaps";

type PastSwapResult = "complete" | "refunded" | "other";

function resultTitle(stateName: string): string {
  const result = pastSwapResult(stateName);
  return result === "other"
    ? bobStateNameToHumanReadable(stateName as BobStateName)
    : RESULT_TITLE[result];
}

function pastSwapResult(stateName: string): PastSwapResult {
  switch (stateName) {
    case BobStateName.XmrRedeemed:
      return "complete";
    case BobStateName.BtcRefunded:
    case BobStateName.BtcEarlyRefunded:
    case BobStateName.BtcAmnestyReceived:
    case BobStateName.BtcMercyConfirmed:
      return "refunded";
    default:
      return "other";
  }
}

const REFUND_CONFIRMED_STATES = new Set<string>([
  BobStateName.BtcPartiallyRefunded,
  BobStateName.BtcAmnestyPublished,
  BobStateName.BtcWithholdPublished,
  BobStateName.BtcWithheld,
  BobStateName.BtcMercyPublished,
  BobStateName.WaitingForReclaimTimelockExpiration,
  BobStateName.ReclaimTimelockExpired,
]);

const RESULT_TITLE: Record<Exclude<PastSwapResult, "other">, string> = {
  complete: "Swap complete",
  refunded: "Bitcoin refunded",
};

function ResultIcon({ result }: { result: PastSwapResult }) {
  switch (result) {
    case "complete":
      return <CheckRoundedIcon fontSize="small" />;
    case "refunded":
      return <UndoRoundedIcon fontSize="small" />;
    case "other":
      return <SwapHorizIcon fontSize="small" />;
  }
}

export function exactAmount(base: number, decimals: number): string {
  const digits = base.toString().padStart(decimals + 1, "0");
  return `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`;
}

export const SWAP_TRANSACTION_LABEL: Record<SwapTransactionKind, string> = {
  [SwapTransactionKind.BitcoinLock]: "Bitcoin lock",
  [SwapTransactionKind.BitcoinApollo]: "On-chain backup",
  [SwapTransactionKind.MoneroLock]: "Monero lock",
  [SwapTransactionKind.MoneroRedeem]: "Monero redeem",
  [SwapTransactionKind.BitcoinCancel]: "Bitcoin cancel",
  [SwapTransactionKind.BitcoinRefund]: "Bitcoin refund",
  [SwapTransactionKind.BitcoinPartialRefund]: "Bitcoin partial refund",
  [SwapTransactionKind.BitcoinEarlyRefund]: "Bitcoin early refund",
  [SwapTransactionKind.BitcoinAmnesty]: "Bitcoin amnesty",
  [SwapTransactionKind.BitcoinWithhold]: "Bitcoin withhold",
  [SwapTransactionKind.BitcoinMercy]: "Bitcoin mercy",
};

const SWAP_TRANSACTION_EXPLORER_URL: Record<
  SwapTransactionKind,
  (txid: string, testnet: boolean) => string
> = {
  [SwapTransactionKind.BitcoinLock]: getBitcoinTxExplorerUrl,
  [SwapTransactionKind.BitcoinApollo]: getBitcoinTxExplorerUrl,
  [SwapTransactionKind.MoneroLock]: getMoneroTxExplorerUrl,
  [SwapTransactionKind.MoneroRedeem]: getMoneroTxExplorerUrl,
  [SwapTransactionKind.BitcoinCancel]: getBitcoinTxExplorerUrl,
  [SwapTransactionKind.BitcoinRefund]: getBitcoinTxExplorerUrl,
  [SwapTransactionKind.BitcoinPartialRefund]: getBitcoinTxExplorerUrl,
  [SwapTransactionKind.BitcoinEarlyRefund]: getBitcoinTxExplorerUrl,
  [SwapTransactionKind.BitcoinAmnesty]: getBitcoinTxExplorerUrl,
  [SwapTransactionKind.BitcoinWithhold]: getBitcoinTxExplorerUrl,
  [SwapTransactionKind.BitcoinMercy]: getBitcoinTxExplorerUrl,
};

export type SwapRecordDetails = Omit<PagePastSwap, "finished_at_micros"> & {
  finished_at_micros?: number;
};

export function PastSwapDetailsDialog({ swap }: { swap: PagePastSwap }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Tooltip title="Swap details">
        <IconButton
          size="small"
          aria-label="Show swap details"
          data-testid={`past-swap-details-open-${swap.swap_id}`}
          onClick={() => setOpen(true)}
        >
          <InformationIcon />
        </IconButton>
      </Tooltip>
      <SwapRecordDetailsDialog
        swap={swap}
        open={open}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

export function SwapRecordDetailsDialog({
  swap,
  open,
  onClose,
  onExited,
}: {
  swap: SwapRecordDetails | { swap_id: string; loading: true };
  open: boolean;
  onClose: () => void;
  onExited?: (node: HTMLElement) => void;
}) {
  return (
    <DetailsDialogFrame
      title="Swap details"
      titleId={`past-swap-details-title-${swap.swap_id}`}
      testId={`past-swap-details-dialog-${swap.swap_id}`}
      open={open}
      onClose={onClose}
      onExited={onExited}
    >
      {"loading" in swap ? (
        <Typography role="status">Loading swap details…</Typography>
      ) : (
        <SwapDetailTiles swap={swap} />
      )}
    </DetailsDialogFrame>
  );
}

function SwapDetailTiles({ swap }: { swap: SwapRecordDetails }) {
  const result = pastSwapResult(swap.state_name);
  const running = swap.finished_at_micros === undefined;
  const btc = `${exactAmount(swap.btc_amount, 8)} BTC`;
  const xmr = `${exactAmount(swap.xmr_amount, 12)} XMR`;
  const [lead, detail] =
    result === "complete"
      ? [xmr, `for ${btc}`]
      : running && !REFUND_CONFIRMED_STATES.has(swap.state_name)
        ? [btc, `→ ${xmr}`]
        : [btc, "locked"];

  return (
    <>
      <ActivityTile label="Result" component="div">
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, p: 1.75 }}>
          <ResultIcon result={result} />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography fontWeight={500}>
              {resultTitle(swap.state_name)}
            </Typography>
            {swap.finished_at_micros !== undefined && (
              <Typography variant="body2" color="text.secondary">
                {formatFinishedAt(swap.finished_at_micros)}
              </Typography>
            )}
          </Box>
          <Box sx={{ textAlign: "right" }}>
            <Typography fontWeight={500}>{lead}</Typography>
            <Typography variant="body2" color="text.secondary">
              {detail}
            </Typography>
          </Box>
        </Box>
      </ActivityTile>
      <ReceiveAddressTile address={swap.monero_receive_address} />
      <SwapProgressTile states={swap.states} running={running} />
      {swap.transactions.length > 0 && (
        <ActivityTile label="Transactions" component="div">
          {swap.transactions.map(({ kind, txid }) => (
            <DetailsRow
              key={`${kind}-${txid}`}
              label={SWAP_TRANSACTION_LABEL[kind]}
            >
              <Box
                sx={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 0.5,
                  my: -0.625,
                  mr: -0.625,
                }}
              >
                <MonospaceCopy
                  value={txid}
                  copyLabel={`Copy ${SWAP_TRANSACTION_LABEL[kind]} transaction ID`}
                  short
                />
                <ExplorerButton
                  url={SWAP_TRANSACTION_EXPLORER_URL[kind](txid, TESTNET)}
                  name={SWAP_TRANSACTION_LABEL[kind]}
                  testId="swap-transaction-explorer"
                />
              </Box>
            </DetailsRow>
          ))}
        </ActivityTile>
      )}
      <ActivityTile label="Swap" component="div">
        <DetailsRow label="Swap ID">
          <MonospaceCopy value={swap.swap_id} copyLabel="Copy swap ID" />
        </DetailsRow>
      </ActivityTile>
    </>
  );
}

const ROW_ICON_SX = {
  width: 36,
  height: 36,
  flex: "none",
  display: "grid",
  placeItems: "center",
  borderRadius: "50%",
  bgcolor: "action.hover",
} as const;

function ResultCell({
  icon,
  children,
}: {
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
      <Box aria-hidden sx={ROW_ICON_SX}>
        {icon}
      </Box>
      <Box sx={{ minWidth: 0 }}>{children}</Box>
    </Box>
  );
}

function UnreadableResult({ swap }: { swap: UnreadablePastSwap }) {
  return (
    <ResultCell icon={<ErrorOutlineRoundedIcon color="error" />}>
      <Typography fontWeight={500}>Could not read this swap</Typography>
      <MonospaceCopy value={swap.swap_id} copyLabel="Copy swap ID" short />
      <ExpandableErrorDetails error={swap.error} />
    </ResultCell>
  );
}

function PastSwapResult({ swap }: { swap: PagePastSwap }) {
  const result = pastSwapResult(swap.state_name);
  return (
    <ResultCell icon={<ResultIcon result={result} />}>
      <Typography fontWeight={500}>{resultTitle(swap.state_name)}</Typography>
    </ResultCell>
  );
}

function AmountCell({
  icon,
  lead,
  children,
}: {
  icon: ReactNode;
  lead: boolean;
  children: ReactNode;
}) {
  return (
    <Typography
      component="div"
      variant="body2"
      fontWeight={lead ? 500 : undefined}
      color={lead ? "text.primary" : "text.secondary"}
      sx={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 0.75,
        whiteSpace: "nowrap",
      }}
    >
      {icon}
      {children}
    </Typography>
  );
}

function BitcoinCell({ amount, lead }: { amount: number; lead: boolean }) {
  return (
    <AmountCell
      icon={<BitcoinIcon fontSize="small" sx={{ color: "#f7931a" }} />}
      lead={lead}
    >
      <SatsAmount amount={amount} />
    </AmountCell>
  );
}

function MoneroCell({ amount, lead }: { amount: number; lead: boolean }) {
  return (
    <AmountCell
      icon={<MoneroIcon fontSize="small" sx={{ color: "primary.main" }} />}
      lead={lead}
    >
      <PiconeroAmount amount={amount} />
    </AmountCell>
  );
}

function ViewDetailsButton({
  buttonRef,
  testId,
  row,
  onClick,
}: {
  buttonRef?: Ref<HTMLButtonElement>;
  testId: string;
  row: string;
  onClick: () => void;
}) {
  return (
    <Button
      size="small"
      variant="outlined"
      startIcon={<InfoOutlined />}
      aria-label={`View details: ${row}`}
      data-testid={testId}
      ref={buttonRef}
      onClick={onClick}
      sx={{ whiteSpace: "nowrap" }}
    >
      View details
    </Button>
  );
}

function InProgressResult({ swap }: { swap: InProgressSwap }) {
  return (
    <ResultCell
      icon={
        swap.running ? (
          <SwapHorizIcon fontSize="small" />
        ) : (
          <PauseRoundedIcon fontSize="small" />
        )
      }
    >
      <Typography fontWeight={500}>{inProgressTitle(swap)}</Typography>
    </ResultCell>
  );
}

function inProgressTitle(swap: InProgressSwap): string {
  return swap.running ? "In progress" : "Paused";
}

function inProgressDate(swap: InProgressSwap): string {
  return `Updated ${formatFinishedAt(swap.updated_at_micros)}`;
}

function InProgressDetails({
  swap,
  onShow,
}: {
  swap: InProgressSwap;
  onShow: (record: SwapRecordDetails) => void;
}) {
  const { record } = swap;
  const row = `${inProgressTitle(swap)}, ${inProgressDate(swap)}`;
  if (record !== null) {
    return (
      <ViewDetailsButton
        testId={`past-swap-in-progress-details-open-${swap.swap_id}`}
        row={row}
        onClick={() => onShow(record)}
      />
    );
  }
  return (
    <Button
      size="small"
      variant="outlined"
      href={routeHref(HOME)}
      aria-label={`Open on Swap tab: ${row}`}
      endIcon={<ArrowForwardRoundedIcon />}
      data-testid={`past-swap-in-progress-open-${swap.swap_id}`}
      sx={{ whiteSpace: "nowrap" }}
    >
      Open on Swap tab
    </Button>
  );
}

type HistoryRow =
  | PagePastSwapRow
  | { type: "InProgress"; content: InProgressSwap };

const ROW_TEST_ID_PREFIX: Record<HistoryRow["type"], string> = {
  Readable: "past-swap-",
  Unreadable: "past-swap-unreadable-",
  InProgress: "past-swap-in-progress-",
};

type RowAmounts = {
  bitcoin: number;
  monero: number | null;
  lead: "bitcoin" | "monero";
};

function rowAmounts(row: HistoryRow): RowAmounts | null {
  if (row.type === "Unreadable") return null;
  if (row.type === "InProgress")
    return {
      bitcoin: row.content.btc_amount,
      monero: REFUND_CONFIRMED_STATES.has(row.content.state_name)
        ? null
        : row.content.xmr_amount,
      lead: "bitcoin",
    };
  const result = pastSwapResult(row.content.state_name);
  return {
    bitcoin: row.content.btc_amount,
    monero: result === "refunded" ? null : row.content.xmr_amount,
    lead: result === "complete" ? "monero" : "bitcoin",
  };
}

function rowRecord(row: HistoryRow): SwapRecordDetails | null {
  if (row.type === "Readable") return row.content;
  if (row.type === "InProgress") return row.content.record;
  return null;
}

function PastSwapTable({
  rows,
  loadingRows,
  refreshing,
}: {
  rows: HistoryRow[];
  loadingRows: number;
  refreshing: boolean;
}) {
  const [shown, setShown] = useState<{ id: string; open: boolean } | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const show = (swap: SwapRecordDetails) =>
    setShown({ id: swap.swap_id, open: true });
  const selected = shown && rows.find((row) => row.content.swap_id === shown.id);
  const record = selected && rowRecord(selected);
  if (shown && !record && (selected || !refreshing || !shown.open))
    setShown(null);

  const columns: DataColumn<HistoryRow>[] = [
    dateColumn((row) =>
      row.type === "InProgress"
        ? inProgressDate(row.content)
        : formatFinishedAt(row.content.finished_at_micros),
    ),
    {
      key: "result",
      title: "Result",
      render: (row) =>
        row.type === "Unreadable" ? (
          <UnreadableResult swap={row.content} />
        ) : row.type === "InProgress" ? (
          <InProgressResult swap={row.content} />
        ) : (
          <PastSwapResult swap={row.content} />
        ),
      narrow: { gridColumn: 1, gridRow: 1 },
    },
    {
      key: "bitcoin",
      title: "Bitcoin",
      align: "right",
      render: (row) => {
        const amounts = rowAmounts(row);
        return (
          amounts && (
            <BitcoinCell
              amount={amounts.bitcoin}
              lead={amounts.lead === "bitcoin"}
            />
          )
        );
      },
      narrow: { gridColumn: 3, gridRow: 1 },
    },
    {
      key: "arrow",
      title: "",
      hideTitle: true,
      fit: true,
      render: (row) =>
        rowAmounts(row)?.monero != null && (
          <Typography
            component="span"
            variant="body2"
            color="text.secondary"
            aria-hidden
          >
            →
          </Typography>
        ),
      narrow: { gridColumn: 2, gridRow: 2 },
    },
    {
      key: "monero",
      title: "Monero",
      align: "right",
      render: (row) => {
        const amounts = rowAmounts(row);
        return (
          amounts?.monero != null && (
            <MoneroCell
              amount={amounts.monero}
              lead={amounts.lead === "monero"}
            />
          )
        );
      },
      narrow: { gridColumn: 3, gridRow: 2 },
    },
    {
      key: "details",
      title: "Details",
      hideTitle: true,
      fit: true,
      render: (row) => {
        if (row.type === "InProgress")
          return <InProgressDetails swap={row.content} onShow={show} />;
        if (row.type === "Unreadable") return null;
        const swap = row.content;
        return (
          <ViewDetailsButton
            buttonRef={shown?.id === swap.swap_id ? opener : undefined}
            testId={`past-swap-details-open-${swap.swap_id}`}
            row={`${resultTitle(swap.state_name)}, ${formatFinishedAt(swap.finished_at_micros)}`}
            onClick={() => show(swap)}
          />
        );
      },
      narrow: {
        gridColumn: "1 / -1",
        gridRow: 3,
        marginTop: "8px",
        paddingLeft: NARROW_INDENT,
        textAlign: "left",
      },
    },
  ];

  return (
    <>
      <DataTable
        label="Past swaps"
        columns={columns}
        rows={rows}
        rowKey={(row) => row.content.swap_id}
        rowTestId={(row) =>
          `${ROW_TEST_ID_PREFIX[row.type]}${row.content.swap_id}`
        }
        rowAction={(row) => {
          const record = rowRecord(row);
          return record === null ? undefined : () => show(record);
        }}
        loading={{
          rows: loadingRows,
          label: "Loading past swaps",
          testId: "past-swaps-loading",
        }}
        empty={{
          rows: 3,
          note: "No swaps yet. A swap that you start on a swap site shows here.",
        }}
        narrowColumns="minmax(0, 1fr) auto auto"
      />
      {shown && (
        <SwapRecordDetailsDialog
          swap={record ?? { swap_id: shown.id, loading: true }}
          open={shown.open}
          onClose={() => setShown({ ...shown, open: false })}
          onExited={(node) => {
            const active = document.activeElement;
            if (active === document.body || node.contains(active))
              opener.current?.focus();
          }}
        />
      )}
    </>
  );
}

export function PastSwapHistory({
  swaps,
  status,
  onRetry,
  hasMore = false,
  engineDied = false,
  syncing = false,
}: {
  swaps: PagePastSwapRow[];
  status: EngineQueryStatus;
  onRetry: () => void;
  hasMore?: boolean;
  engineDied?: boolean;
  syncing?: boolean;
}) {
  const loading = status.type === "pending";
  const unfinished = useInProgressSwaps(swaps);
  const rows: HistoryRow[] = [
    ...unfinished.map((swap) => ({
      type: "InProgress" as const,
      content: swap,
    })),
    ...swaps,
  ];
  if (rows.length === 0 && status.type === "idle" && !syncing) return null;
  const empty = rows.length === 0 && status.type === "ready" && !syncing;

  return (
    <Box
      data-testid="past-swaps"
      sx={{ display: "flex", flexDirection: "column", gap: 1 }}
    >
      {syncing ? (
        <Box
          role="status"
          data-testid="past-swaps-syncing"
          sx={{
            display: "flex",
            alignItems: "center",
            gap: 1.5,
            minHeight: 48,
            color: "text.secondary",
          }}
        >
          <CircularProgress size={16} color="inherit" aria-hidden />
          <Typography variant="body2" color="inherit">
            Getting swap data from the sync server
          </Typography>
        </Box>
      ) : null}

      {(rows.length > 0 || loading || empty) && (
        <PastSwapTable
          rows={rows}
          refreshing={!engineDied && (loading || (status.type === "ready" && hasMore))}
          loadingRows={loading ? (rows.length === 0 ? 3 : 1) : 0}
        />
      )}
      <EngineQueryFailureAlert
        status={status}
        title="Could not read past swaps"
        onRetry={onRetry}
        engineDied={engineDied}
      />
    </Box>
  );
}

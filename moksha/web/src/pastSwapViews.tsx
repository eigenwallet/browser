import CheckRoundedIcon from "@mui/icons-material/CheckRounded";
import SwapHorizIcon from "@mui/icons-material/SwapHoriz";
import UndoRoundedIcon from "@mui/icons-material/UndoRounded";
import {
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Skeleton,
  Tooltip,
  Typography,
} from "@mui/material";
import { ClickToCopy, PiconeroAmount, SatsAmount } from "gui-shared/components";
import {
  BobStateName,
  bobStateNameToHumanReadable,
  type PastSwap,
  SwapTransactionKind,
} from "gui-shared/models";
import { useState } from "react";
import type { EngineQueryStatus } from "./engineQuery";
import SectionHeading from "./SectionHeading";
import { Detail, InformationIcon } from "./SwapDetailsDialog";
import { EngineQueryFailureAlert } from "./storageSyncViews";

const finishedDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function formatFinishedAt(micros: number): string {
  const date = new Date(micros / 1_000);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid finished swap timestamp: ${micros}`);
  }
  return finishedDate.format(date);
}

export const VISUALLY_HIDDEN_SX = {
  position: "absolute",
  width: "1px",
  height: "1px",
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
} as const;

function PastSwapSkeletonRows({ count }: { count: number }) {
  return (
    <Box role="status" data-testid="past-swaps-loading">
      <Typography component="span" sx={VISUALLY_HIDDEN_SX}>
        Loading past swaps
      </Typography>
      {Array.from({ length: count }, (_, index) => (
        <Box
          key={index}
          aria-hidden
          sx={{
            display: "grid",
            gridTemplateColumns: "40px minmax(0, 1fr) auto",
            alignItems: "center",
            columnGap: 2,
            py: 1.5,
          }}
        >
          <Skeleton variant="circular" width={40} height={40} />
          <Box>
            <Typography fontWeight={500}>
              <Skeleton
                variant="text"
                sx={{ width: "9rem", maxWidth: "100%" }}
              />
            </Typography>
            <Typography variant="body2">
              <Skeleton
                variant="text"
                sx={{ width: "10rem", maxWidth: "100%" }}
              />
            </Typography>
          </Box>
          <Box
            sx={{
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-end",
            }}
          >
            <Typography component="div" fontWeight={500}>
              <Skeleton variant="text" sx={{ width: 96 }} />
            </Typography>
            <Typography component="div" variant="body2">
              <Skeleton variant="text" sx={{ width: 120 }} />
            </Typography>
          </Box>
        </Box>
      ))}
    </Box>
  );
}

type PastSwapResult = "complete" | "refunded" | "other";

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

export type SwapRecordDetails = Omit<PastSwap, "finished_at_micros"> & {
  finished_at_micros?: number;
};

function PastSwapDetailsDialog({ swap }: { swap: PastSwap }) {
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
}: {
  swap: SwapRecordDetails;
  open: boolean;
  onClose: () => void;
}) {
  const titleId = `past-swap-details-title-${swap.swap_id}`;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullWidth
      maxWidth="sm"
      aria-labelledby={titleId}
      data-testid={`past-swap-details-dialog-${swap.swap_id}`}
      data-dialog-purpose="details"
    >
      <DialogTitle id={titleId}>Swap details</DialogTitle>
      <DialogContent dividers>
        <Box
          component="dl"
          sx={{
            display: "grid",
            gridTemplateColumns: { xs: "1fr", sm: "9rem minmax(0, 1fr)" },
            columnGap: 2,
            rowGap: { xs: 0.5, sm: 1.5 },
            m: 0,
            "& dd": { m: 0 },
            "& dt:not(:first-of-type)": { mt: { xs: 1, sm: 0 } },
          }}
        >
          <Detail label="Swap ID">
            <MonospaceCopy value={swap.swap_id} />
          </Detail>
          <Detail label="State">
            {bobStateNameToHumanReadable(swap.state_name as BobStateName)}
          </Detail>
          {swap.finished_at_micros !== undefined && (
            <Detail label="Finished">
              {formatFinishedAt(swap.finished_at_micros)}
            </Detail>
          )}
          <Detail label="Bitcoin amount">
            {exactAmount(swap.btc_amount, 8)} BTC ({swap.btc_amount} sats)
          </Detail>
          <Detail label="Monero amount">
            {exactAmount(swap.xmr_amount, 12)} XMR ({swap.xmr_amount} piconero)
          </Detail>
          {swap.transactions.length === 0 ? (
            <Detail label="Transactions">—</Detail>
          ) : (
            swap.transactions.map((transaction) => (
              <Detail
                key={`${transaction.kind}-${transaction.txid}`}
                label={SWAP_TRANSACTION_LABEL[transaction.kind]}
              >
                <MonospaceCopy value={transaction.txid} />
              </Detail>
            ))
          )}
        </Box>
      </DialogContent>
      <DialogActions>
        <Button variant="contained" onClick={onClose}>
          Done
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function MonospaceCopy({ value }: { value: string }) {
  return (
    <ClickToCopy content={value} showIcon>
      <Typography
        component="span"
        variant="body2"
        sx={{ fontFamily: "monospace", overflowWrap: "anywhere" }}
      >
        {value}
      </Typography>
    </ClickToCopy>
  );
}

function PastSwapRows({ swaps }: { swaps: PastSwap[] }) {
  return (
    <Box
      component="ul"
      aria-label="Past swaps"
      sx={{ listStyle: "none", m: 0, p: 0 }}
    >
      {swaps.map((swap) => {
        const result = pastSwapResult(swap.state_name);
        return (
          <Box
            component="li"
            key={swap.swap_id}
            data-testid={`past-swap-${swap.swap_id}`}
            sx={{
              position: "relative",
              display: "grid",
              gridTemplateColumns: "40px minmax(0, 1fr) auto",
              alignItems: "center",
              columnGap: 2,
              py: 1.5,
              "@media (max-width: 359.95px)": {
                gridTemplateColumns: "40px minmax(0, 1fr)",
                "& > :nth-of-type(3)": {
                  gridColumn: 2,
                  textAlign: "left",
                  mt: 0.5,
                },
              },
              "&:not(:last-of-type)::after": {
                content: '""',
                position: "absolute",
                left: 56,
                right: 0,
                bottom: 0,
                borderBottom: 1,
                borderColor: "divider",
              },
            }}
          >
            <Box
              aria-hidden
              sx={{
                width: 40,
                height: 40,
                display: "grid",
                placeItems: "center",
                borderRadius: "50%",
                bgcolor: "action.hover",
              }}
            >
              <ResultIcon result={result} />
            </Box>
            <Box sx={{ minWidth: 0 }}>
              <Typography fontWeight={500}>
                {result === "other"
                  ? bobStateNameToHumanReadable(swap.state_name as BobStateName)
                  : RESULT_TITLE[result]}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {formatFinishedAt(swap.finished_at_micros)}
              </Typography>
            </Box>
            <Box
              sx={{
                display: "flex",
                alignItems: "center",
                gap: 0.5,
                textAlign: "right",
                whiteSpace: "nowrap",
              }}
            >
              <Box>
                {result === "complete" ? (
                  <>
                    <Typography component="div" fontWeight={500}>
                      <PiconeroAmount amount={swap.xmr_amount} />
                    </Typography>
                    <Typography
                      component="div"
                      variant="body2"
                      color="text.secondary"
                    >
                      for <SatsAmount amount={swap.btc_amount} />
                    </Typography>
                  </>
                ) : (
                  <>
                    <Typography component="div" fontWeight={500}>
                      <SatsAmount amount={swap.btc_amount} />
                    </Typography>
                    {result === "other" && (
                      <Typography
                        component="div"
                        variant="body2"
                        color="text.secondary"
                      >
                        → <PiconeroAmount amount={swap.xmr_amount} />
                      </Typography>
                    )}
                  </>
                )}
              </Box>
              <PastSwapDetailsDialog swap={swap} />
            </Box>
          </Box>
        );
      })}
    </Box>
  );
}

export function PastSwapHistory({
  swaps,
  status,
  onRetry,
  engineDied = false,
  syncing = false,
}: {
  swaps: PastSwap[];
  status: EngineQueryStatus;
  onRetry: () => void;
  engineDied?: boolean;
  syncing?: boolean;
}) {
  const loading = status.type === "pending";
  if (swaps.length === 0 && status.type !== "failed" && !loading && !syncing) {
    return null;
  }

  return (
    <Box
      data-testid="past-swaps"
      sx={{ display: "flex", flexDirection: "column", gap: 1 }}
    >
      <SectionHeading>Past swaps</SectionHeading>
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

      {swaps.length > 0 && <PastSwapRows swaps={swaps} />}
      {loading && <PastSwapSkeletonRows count={swaps.length === 0 ? 3 : 1} />}
      <EngineQueryFailureAlert
        status={status}
        title="Could not read past swaps"
        onRetry={onRetry}
        engineDied={engineDied}
      />
    </Box>
  );
}

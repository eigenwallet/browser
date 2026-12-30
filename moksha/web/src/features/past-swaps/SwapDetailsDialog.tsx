import CheckCircleRoundedIcon from "@mui/icons-material/CheckCircleRounded";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import RadioButtonCheckedRoundedIcon from "@mui/icons-material/RadioButtonCheckedRounded";
import {
  Box,
  Button,
  ButtonBase,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  SvgIcon,
  Tooltip,
  Typography,
} from "@mui/material";
import {
  ClickToCopy,
  GroupedAddress,
  PiconeroAmount,
  SatsAmount,
} from "gui-shared/components";
import {
  BobStateName,
  bobStateNameToHumanReadable,
  type LockBitcoinDetails,
  type SwapStateEntry,
  type WalletTransactionSwap,
} from "gui-shared/models";
import { useState, type ReactNode } from "react";
import { ActivityTile } from "@/shared/ui/activityTiles";
import { VISUALLY_HIDDEN } from "@/shared/ui/visuallyHidden";
import { focusOnMount } from "@/shared/lib/focusOnMount";

export interface SwapDetails {
  makerAddress: string | null;
  btcAmount: number | null;
  xmrAmount: number | null;
  btcLockFee: number | null;
  cancelTimelock: number | null;
  punishTimelock: number | null;
  moneroReceiveAddress?: string | null;
  progress?: { states: SwapStateEntry[]; running: boolean };
}

export function runningSwapPrivateDetails(
  approved: LockBitcoinDetails | null,
  stored: WalletTransactionSwap | null,
): Pick<SwapDetails, "moneroReceiveAddress" | "progress"> {
  if (stored !== null) {
    return {
      moneroReceiveAddress: stored.monero_receive_address,
      progress: {
        states: stored.states,
        running: stored.finished_at_micros === undefined,
      },
    };
  }
  if (approved === null) return { moneroReceiveAddress: null };
  const [address, ...others] = approved.monero_receive_pool;
  if (address === undefined || others.length > 0) {
    throw new Error(
      `Swap ${approved.swap_id} has ${approved.monero_receive_pool.length} Monero receive addresses, not one`,
    );
  }
  return { moneroReceiveAddress: address.address };
}

export default function SwapDetailsDialog({
  swapId,
  details,
}: {
  swapId: string;
  details: SwapDetails;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Tooltip title="Swap details">
        <IconButton
          size="small"
          aria-label="Show swap details"
          data-testid={`swap-details-open-${swapId}`}
          onClick={() => setOpen(true)}
        >
          <InformationIcon />
        </IconButton>
      </Tooltip>
      <DetailsDialogFrame
        title="Swap details"
        titleId={`swap-details-title-${swapId}`}
        testId={`swap-details-dialog-${swapId}`}
        open={open}
        onClose={() => setOpen(false)}
      >
        <ActivityTile label="Amounts" component="div">
          <DetailsRow label="Bitcoin amount">
            {details.btcAmount == null ? (
              "—"
            ) : (
              <SatsAmount amount={details.btcAmount} />
            )}
          </DetailsRow>
          <DetailsRow label="Monero amount">
            {details.xmrAmount == null ? (
              "—"
            ) : (
              <PiconeroAmount amount={details.xmrAmount} />
            )}
          </DetailsRow>
        </ActivityTile>
        <ReceiveAddressTile address={details.moneroReceiveAddress} />
        {details.progress !== undefined && (
          <SwapProgressTile
            states={details.progress.states}
            running={details.progress.running}
          />
        )}
        <ActivityTile label="Swap" component="div">
          <DetailsRow label="Swap ID">
            <MonospaceCopy value={swapId} copyLabel="Copy swap ID" />
          </DetailsRow>
          <DetailsRow label="Maker address">
            <Box component="span" sx={{ fontFamily: "monospace" }}>
              {details.makerAddress ?? "—"}
            </Box>
          </DetailsRow>
          <DetailsRow label="Bitcoin lock fee">
            {details.btcLockFee == null ? (
              "—"
            ) : (
              <SatsAmount amount={details.btcLockFee} />
            )}
          </DetailsRow>
          <DetailsRow label="Time locks">
            {details.cancelTimelock == null ||
            details.punishTimelock == null ? (
              "—"
            ) : (
              <Box sx={{ display: "flex", flexDirection: "column" }}>
                <span>Cancel: {details.cancelTimelock} blocks</span>
                <span>Punish: {details.punishTimelock} blocks</span>
              </Box>
            )}
          </DetailsRow>
        </ActivityTile>
      </DetailsDialogFrame>
    </>
  );
}

export function DetailsDialogFrame({
  title,
  titleId,
  testId,
  open,
  onClose,
  onExited,
  actions,
  children,
}: {
  title: string;
  titleId: string;
  testId: string;
  open: boolean;
  onClose: () => void;
  onExited?: (node: HTMLElement) => void;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      slotProps={{ transition: { onExited } }}
      fullWidth
      maxWidth="sm"
      aria-labelledby={titleId}
      data-testid={testId}
    >
      <DialogTitle
        id={titleId}
        tabIndex={-1}
        ref={focusOnMount}
        sx={{ outline: "none" }}
      >
        {title}
      </DialogTitle>
      <DialogContent
        sx={{ display: "flex", flexDirection: "column", gap: 1.25 }}
      >
        {children}
      </DialogContent>
      <DialogActions>
        {actions}
        <Button variant="contained" onClick={onClose}>
          Done
        </Button>
      </DialogActions>
    </Dialog>
  );
}

const ROW_SX = {
  display: "flex",
  alignItems: "flex-start",
  justifyContent: "space-between",
  gap: 1.5,
  px: 1.75,
  py: 1.5,
} as const;

export function DetailsRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <Box sx={ROW_SX}>
      <Typography variant="body2" sx={{ flex: "none" }}>
        {label}
      </Typography>
      <Typography
        component="div"
        variant="body2"
        sx={{ minWidth: 0, textAlign: "right", overflowWrap: "anywhere" }}
      >
        {children}
      </Typography>
    </Box>
  );
}

export function MonospaceCopy({
  value,
  copyLabel,
  short = false,
  grouped = false,
}: {
  value: string;
  copyLabel: string;
  short?: boolean;
  grouped?: boolean;
}) {
  const whole = grouped ? <GroupedAddress address={value} /> : value;
  return (
    <ClickToCopy content={value}>
      <Typography
        component="span"
        variant="body2"
        title={short ? value : undefined}
        sx={{ fontFamily: "monospace", overflowWrap: "anywhere" }}
      >
        {short ? (
          <>
            <span aria-hidden="true">{`${value.slice(0, 8)}…${value.slice(-8)}`}</span>
            <span style={VISUALLY_HIDDEN}>{value}</span>
          </>
        ) : (
          whole
        )}
      </Typography>
      <ButtonBase
        aria-label={copyLabel}
        sx={{ borderRadius: 0.5, color: "inherit", fontSize: "inherit" }}
      >
        <ContentCopyIcon sx={{ fontSize: "0.8em" }} />
      </ButtonBase>
    </ClickToCopy>
  );
}

export function ReceiveAddressTile({
  address,
}: {
  address: string | null | undefined;
}) {
  if (address === undefined) return null;
  return (
    <ActivityTile label="Monero receive address" component="div">
      <Box sx={ROW_SX}>
        <Typography
          variant="body2"
          sx={{
            minWidth: 0,
            fontFamily: "monospace",
            overflowWrap: "anywhere",
          }}
        >
          {address === null ? "—" : <GroupedAddress address={address} />}
        </Typography>
        {address !== null && (
          <ClickToCopy content={address}>
            <Button
              size="small"
              aria-label="Copy Monero receive address"
              variant="outlined"
              color="inherit"
              startIcon={<ContentCopyIcon />}
              sx={{ bgcolor: "background.paper" }}
            >
              Copy
            </Button>
          </ClickToCopy>
        )}
      </Box>
    </ActivityTile>
  );
}

const MILESTONES: ReadonlySet<string> = new Set([
  BobStateName.Started,
  BobStateName.SwapSetupCompleted,
  BobStateName.BtcLocked,
  BobStateName.XmrLocked,
  BobStateName.EncSigSent,
  BobStateName.BtcRedeemed,
  BobStateName.CancelTimelockExpired,
  BobStateName.BtcCancelled,
]);

const stateTime = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function stateDate(micros: number): Date {
  const date = new Date(micros / 1_000);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid swap state timestamp: ${micros}`);
  }
  return date;
}

export function SwapProgressTile({
  states,
  running,
}: {
  states: SwapStateEntry[] | undefined;
  running: boolean;
}) {
  const [expanded, setExpanded] = useState(running);
  if (states === undefined || states.length === 0) return null;

  const last = states.length - 1;
  const milestone = (state: string, index: number) =>
    index === last || MILESTONES.has(state);
  const hidden = states.filter((s, i) => !milestone(s.state_name, i)).length;

  return (
    <ActivityTile label="Progress" component="div">
      {states.map(({ state_name, entered_at_micros }, index) => {
        if (!expanded && !milestone(state_name, index)) return null;
        const current = running && index === last;
        return (
          <Box
            key={index}
            data-testid="swap-progress-step"
            data-step={current ? "current" : "done"}
            aria-current={current ? "step" : undefined}
            sx={{ ...ROW_SX, alignItems: "center", py: 1.25 }}
          >
            {current ? (
              <RadioButtonCheckedRoundedIcon fontSize="small" />
            ) : (
              <CheckCircleRoundedIcon fontSize="small" />
            )}
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography
                variant="body2"
                data-testid="swap-progress-step-name"
                color={
                  milestone(state_name, index) ? undefined : "text.secondary"
                }
              >
                {bobStateNameToHumanReadable(state_name as BobStateName)}
              </Typography>
              {current && (
                <Chip size="small" label="In progress" sx={{ mt: 0.5 }} />
              )}
            </Box>
            <Typography variant="body2" color="text.secondary" noWrap>
              {stateTime.format(stateDate(entered_at_micros))}
            </Typography>
          </Box>
        );
      })}
      {hidden > 0 && (
        <ButtonBase
          data-testid="swap-progress-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          sx={{ width: "100%", py: 1.25, typography: "body2", fontWeight: 500 }}
        >
          {expanded
            ? "Show fewer steps"
            : `Show all ${states.length} steps (${hidden} more)`}
          <ExpandMoreIcon
            fontSize="small"
            sx={{ transform: expanded ? "rotate(180deg)" : undefined }}
          />
        </ButtonBase>
      )}
    </ActivityTile>
  );
}

export function InformationIcon() {
  return (
    <SvgIcon fontSize="small">
      <path d="M11 17h2v-6h-2v6Zm1-15a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16ZM11 9h2V7h-2v2Z" />
    </SvgIcon>
  );
}

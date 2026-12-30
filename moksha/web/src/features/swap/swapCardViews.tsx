import { PROMPT_WINDOW } from "@/extension/prompt/promptWindow";
import SwapStepFrame from "./SwapStepFrame";
import { type ReactNode } from "react";
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  FormControlLabel,
  IconButton,
  SvgIcon,
  Tooltip,
  Typography,
} from "@mui/material";
import { startTransition, useActionState, useState } from "react";
import { useSnackbar } from "notistack";
import {
  BitcoinIcon,
  SwapStatePage,
  SwapContentBox,
  MoneroIcon,
} from "gui-shared/components";
import {
  effectiveSwapProgressEvent,
  type PendingLockBitcoinApprovalRequest,
  type SwapStartContext,
  SwapDriverPhase,
  SwapState,
} from "gui-shared/models";
import { useAppDispatch } from "gui-shared/store";
import { selectEndpoints } from "@/state/browserSettingsSlice";
import {
  selectStoppedSetups,
  selectSwapCardCollapsed,
  selectSwapCardIds,
  swapCardCollapsedChanged,
  swapTerminalCardDismissed,
} from "@/state/swapCardsSlice";
import {
  selectApprovedAmounts,
  selectApprovedDetails,
  selectPreRunStartFlows,
  selectStartFlowOfSwap,
  selectSwapDriver,
  selectSwapPlaybackAction,
  selectSwapProgress,
  type BrowserStartFlow,
  type BrowserSwapDriver,
} from "@/state/swapsSlice";
import { cancelSetup, resumeSwap, suspendSwap, wakeRetry } from "@/engine-client/engine";
import { useSwapAction } from "./useSwapAction";
import RetryBackoffAlert, { activeRetryDeadline } from "./RetryBackoffAlert";
import LockBitcoinApprovalReceipt from "./LockBitcoinApprovalReceipt";
import SwapAmountsToolbar, { selectSwapAmounts } from "./SwapAmountsToolbar";
import SwapCompletePane from "./SwapCompletePane";
import { estimateSwapEtaMinutes } from "./swapEta";
import { SWAP_RUN_STEPS, swapSteps } from "./swapSteps";
import {
  selectPendingLockBitcoinApproval,
  selectSwapCardAction,
  type MakerOfferView,
} from "@/features/swap-setup/makerOffer";
import { useBrowserSelector } from "@/state/store";
import { EngineState } from "@/engine-client/useEngine";
import SwapCardFrame from "./SwapCardFrame";
import SwapDetailsDialog, {
  runningSwapPrivateDetails,
} from "@/features/past-swaps/SwapDetailsDialog";
import { storedSwapMakerAddress } from "@/makerConfig";
import SwapSetupStopped from "@/features/swap-setup/SwapSetupStopped";
import SwapLogsDialog from "./SwapLogsDialog";
import SwapStartChecklist from "@/features/swap-setup/SwapStartChecklist";
import SwapSetupLabel, {
  swapSetupPhase,
} from "@/features/swap-setup/SwapSetupLabel";
import {
  SWAP_CARD_MAX_WIDTH,
  SWAP_FLOW_MAX_WIDTH,
} from "@/shared/ui/SwapFlowCard";
import { Waiting, Empty } from "@/shared/ui/takerCommonViews";
import {
  selectResumableSwaps,
  selectWalletTransactions,
} from "@/state/historySlice";

export function PreRunSwaps({ engine }: { engine: EngineState }) {
  const preRun = useBrowserSelector(selectPreRunStartFlows);
  const stopped = useBrowserSelector(selectStoppedSetups);
  return (
    <>
      {preRun.map((flow) => (
        <SwapStartPane
          key={flow.swap_id}
          engine={engine}
          view={{
            type:
              flow.request.step.type === "Approve" ? "approving" : "starting",
            flow,
          }}
        />
      ))}
      {stopped.map(({ swapId }) => (
        <SwapSetupStopped key={swapId} swapId={swapId} />
      ))}
    </>
  );
}

function SwapStartPane({
  view,
  engine,
}: {
  engine: EngineState;
  view: Extract<MakerOfferView, { type: "starting" | "approving" }>;
}) {
  const { flow } = view;
  const state = useBrowserSelector((root) =>
    selectSwapProgress(root, flow.swap_id),
  );
  const driver = useBrowserSelector((root) =>
    selectSwapDriver(root, flow.swap_id),
  );
  const approval = useBrowserSelector((root) =>
    selectPendingLockBitcoinApproval(root, flow.swap_id),
  );
  const step = flow.request.step;
  if (driver?.terminal == null) {
    return approval != null ? (
      <LockBitcoinApprovalPane
        approval={approval}
        context={step.type === "Approve" ? step.content.context : undefined}
      />
    ) : (
      <SwapOfferWait flow={flow} driver={driver} />
    );
  }
  let content = (
    <SwapPane state={state} flow={flow} driver={driver} approval={approval} />
  );

  if (
    view.type === "approving" &&
    step.type === "Approve" &&
    step.content.answer === true
  ) {
    content = <Waiting label={<SwapSetupLabel phase="accepted" />} />;
  }

  return (
    <SwapCardFrame
      swapId={flow.swap_id}
      maxWidth={SWAP_FLOW_MAX_WIDTH}
      frameless={PROMPT_WINDOW}
      headerStatus={<SwapHeaderChip>Initiating</SwapHeaderChip>}
      headerAction={
        <>
          <SwapLogsDialog swapId={flow.swap_id} />
          <SwapPlaybackButton
            engine={engine}
            swapId={flow.swap_id}
            driver={driver}
            canResume={false}
            setup
          />
        </>
      }
    >
      <SwapContentBox minHeight={view.type === "approving" ? "auto" : "14rem"}>
        <Box
          data-testid={`swap-start-${flow.swap_id}`}
          sx={
            view.type === "approving"
              ? undefined
              : {
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  textAlign: "center",
                }
          }
        >
          <DriverTerminalNotice driver={driver} />
          {content}
        </Box>
      </SwapContentBox>
    </SwapCardFrame>
  );
}

export function SwapCards({
  engine,
  ref,
}: {
  engine: EngineState;
  ref: React.Ref<HTMLDivElement>;
}) {
  const swapIds = useBrowserSelector(selectSwapCardIds);

  if (swapIds.length === 0) {
    return null;
  }

  return (
    <Box
      ref={ref}
      tabIndex={-1}
      data-testid="swap-cards"
      sx={{ display: "flex", flexDirection: "column", gap: 4, outline: "none" }}
    >
      {swapIds.map((swapId) => (
        <BrowserSwapCard key={swapId} engine={engine} swapId={swapId} />
      ))}
    </Box>
  );
}

function BrowserSwapCard({
  engine,
  swapId,
}: {
  engine: EngineState;
  swapId: string;
}) {
  const dispatch = useAppDispatch();
  const state = useBrowserSelector((root) => selectSwapProgress(root, swapId));
  const driver = useBrowserSelector((root) => selectSwapDriver(root, swapId));
  const startFlow = useBrowserSelector((root) =>
    selectStartFlowOfSwap(root, swapId),
  );
  const amounts = useBrowserSelector((root) =>
    selectSwapAmounts(
      selectResumableSwaps(root),
      selectApprovedAmounts(root),
      swapId,
    ),
  );
  const approvedDetails = useBrowserSelector((root) =>
    selectApprovedDetails(root, swapId),
  );
  const durableDetails = useBrowserSelector((root) => {
    const entry = selectResumableSwaps(root).find(
      (candidate) =>
        candidate.type === "Ready" && candidate.content.swap_id === swapId,
    );
    return entry?.type === "Ready" ? entry.content : null;
  });
  const stored = useBrowserSelector(
    (root) =>
      selectWalletTransactions(root).find(
        (transaction) => transaction.swap?.swap_id === swapId,
      )?.swap ?? null,
  );
  const { maker } = useBrowserSelector(selectEndpoints);
  const collapsedByPerson = useBrowserSelector((root) =>
    selectSwapCardCollapsed(root, swapId),
  );
  const setCollapsed = (collapsed: boolean) =>
    dispatch(swapCardCollapsedChanged({ swapId, collapsed }));
  const canResume = useBrowserSelector((root) =>
    selectResumableSwaps(root).some(
      (entry) => entry.type === "Ready" && entry.content.swap_id === swapId,
    ),
  );
  const retryDeadline = activeRetryDeadline(state, driver);
  const retryId =
    state?.curr.type === "Released" ? state.curr.content.retry_id : undefined;
  const retry = useSwapAction(
    () => wakeRetry(swapId, retryId),
    `${driver?.runId}:${retryId}:${retryDeadline}`,
  );
  const setupBtcAmount =
    state?.curr.type === "SwapSetupInflight"
      ? state.curr.content.btc_lock_amount
      : null;
  const cardAction = selectSwapCardAction(driver);
  const completed =
    cardAction.type === "dismiss" && cardAction.label === "Done";
  const withheld =
    state?.curr.type === "BtcWithholdPublished" ||
    state?.curr.type === "BtcWithheld";
  const result = completed ? swapResult(state) : null;
  const collapsible = result !== "complete";
  const collapsed = collapsible && collapsedByPerson;
  const success =
    result === "complete" &&
    state?.curr.type === "XmrRedeemed" &&
    amounts != null
      ? {
          amounts,
          redeemTxid: state.curr.content.xmr_redeem_txids.at(0) ?? null,
        }
      : null;
  const orphaned =
    state == null && startFlow == null && cardAction.type === "none";

  const details = (
    <SwapDetailsDialog
      swapId={swapId}
      details={{
        makerAddress: storedSwapMakerAddress(
          maker,
          stored?.maker_peer_id ?? durableDetails?.maker_peer_id,
        ),
        btcAmount:
          approvedDetails?.btc_lock_amount ??
          amounts?.btc_amount ??
          setupBtcAmount,
        xmrAmount:
          approvedDetails?.xmr_receive_amount ?? amounts?.xmr_amount ?? null,
        btcLockFee:
          approvedDetails?.btc_network_fee ??
          durableDetails?.btc_lock_fee ??
          null,
        cancelTimelock:
          approvedDetails?.cancel_timelock ??
          durableDetails?.cancel_timelock ??
          null,
        punishTimelock:
          approvedDetails?.punish_timelock ??
          durableDetails?.punish_timelock ??
          null,
        ...runningSwapPrivateDetails(approvedDetails, stored),
      }}
    />
  );

  return (
    <>
      <SwapCardFrame
        swapId={swapId}
        maxWidth={SWAP_CARD_MAX_WIDTH}
        collapsed={collapsed}
        onCollapsedChange={collapsible ? setCollapsed : undefined}
        identityAction={details}
        headerStatus={
          result != null ? <SwapResultChip result={result} /> : undefined
        }
        headerAction={
          <>
            <SwapLogsDialog swapId={swapId} details={details} />
            <SwapPlaybackButton
              key={
                driver?.phase == null ||
                driver.phase === SwapDriverPhase.Stopping
                  ? "idle"
                  : (driver.runId ?? "live")
              }
              engine={engine}
              swapId={swapId}
              driver={driver}
              canResume={canResume}
            />
          </>
        }
      >
        <SwapContentBox
          minHeight={collapsed ? "auto" : undefined}
          footer={
            <>
              <SwapCardStepper
                state={state}
                driver={driver}
                onExpand={collapsed ? () => setCollapsed(false) : undefined}
              />
              {cardAction.type === "dismiss" && (
                <Box sx={{ display: "flex", justifyContent: "flex-end" }}>
                  <SwapTerminalActionButton
                    swapId={swapId}
                    driver={driver}
                    variant={withheld ? "outlined" : "contained"}
                  />
                </Box>
              )}
            </>
          }
        >
          {(success == null || collapsed) && (
            <SwapAmountsToolbar
              swapId={swapId}
              amounts={amounts}
              refunded={result === "refunded"}
              etaMinutes={estimateSwapEtaMinutes(state?.curr ?? null)}
            />
          )}
          <Box sx={{ flex: 1 }}>
            {retryDeadline != null && (
              <Box sx={{ mb: collapsed ? 2 : 0 }}>
                <RetryBackoffAlert
                  deadlineMs={retryDeadline}
                  pending={retry.pending}
                  error={retry.error}
                  onResume={retryId ? retry.run : undefined}
                />
              </Box>
            )}
            <DriverTerminalNotice driver={driver} />
            <Box
              data-testid={`swap-pane-${swapId}`}
              hidden={collapsed && !orphaned}
            >
              {success != null ? (
                <SwapCompletePane
                  swapId={swapId}
                  amounts={success.amounts}
                  stored={stored}
                  redeemTxid={success.redeemTxid}
                />
              ) : (
                <SwapPane
                  state={state}
                  flow={startFlow}
                  driver={driver}
                  approval={null}
                />
              )}
            </Box>
          </Box>
        </SwapContentBox>
      </SwapCardFrame>
    </>
  );
}

type SwapResult = "complete" | "refunded" | "ended";

function swapResult(state: SwapState | null): SwapResult {
  if (state == null) {
    return "ended";
  }
  switch (effectiveSwapProgressEvent(state).type) {
    case "XmrRedeemed":
      return "complete";
    case "BtcRefunded":
    case "BtcEarlyRefunded":
    case "BtcAmnestyReceived":
    case "BtcMercyConfirmed":
      return "refunded";
    default:
      return "ended";
  }
}

const SWAP_RESULT_LABEL: Record<SwapResult, string> = {
  complete: "Completed",
  refunded: "Refunded",
  ended: "Ended",
};

function SwapResultChip({ result }: { result: SwapResult }) {
  return (
    <SwapHeaderChip positive={result === "complete"} testId="swap-result-chip">
      {SWAP_RESULT_LABEL[result]}
    </SwapHeaderChip>
  );
}

function SwapHeaderChip({
  positive = false,
  testId,
  children,
}: {
  positive?: boolean;
  testId?: string;
  children: React.ReactNode;
}) {
  return (
    <Typography
      variant="body2"
      fontWeight={700}
      data-testid={testId}
      sx={{
        px: 1.25,
        py: 0.25,
        borderRadius: 999,
        whiteSpace: "nowrap",
        color: positive ? "success.main" : "text.secondary",
        bgcolor: (theme) =>
          positive
            ? `${theme.palette.success.main}1f`
            : theme.palette.action.selected,
      }}
    >
      {children}
    </Typography>
  );
}

function DriverTerminalNotice({
  driver,
}: {
  driver: BrowserSwapDriver | null;
}) {
  if (driver?.terminal?.type === "Failed") {
    return (
      <Alert severity="error" sx={{ marginBottom: 2 }}>
        <AlertTitle>The swap driver stopped</AlertTitle>
        {driver.terminal.content.error}
      </Alert>
    );
  }

  if (driver?.terminal?.type === "Cancelled") {
    return (
      <Alert severity="info" sx={{ marginBottom: 2 }}>
        The driver was stopped.
      </Alert>
    );
  }

  return null;
}

function SwapPlaybackButton({
  engine,
  swapId,
  driver,
  canResume,
  setup = false,
}: {
  engine: EngineState;
  swapId: string;
  driver: BrowserSwapDriver | null;
  canResume: boolean;
  setup?: boolean;
}) {
  const { enqueueSnackbar } = useSnackbar();
  const [suspendOpen, setSuspendOpen] = useState(false);
  const action = selectSwapPlaybackAction(driver, canResume);
  const [, play, playPending] = useActionState(async () => {
    try {
      await resumeSwap(swapId);
    } catch (error: unknown) {
      enqueueSnackbar(error instanceof Error ? error.message : String(error), {
        variant: "error",
      });
    }
    return null;
  }, null);
  if (action.type === "none") {
    return null;
  }
  const pending = playPending || (action.type === "suspend" && action.stopping);
  const label = action.type === "play" ? "Resume swap" : "Suspend swap";

  if (setup) {
    return (
      <Tooltip title="Cancel swap">
        <span>
          <IconButton
            size="small"
            color="warning"
            disabled={pending || engine.lifecycle.phase === "dead"}
            aria-label="Cancel swap"
            data-testid={`swap-cancel-${swapId}`}
            onClick={() =>
              void cancelSetup(swapId).catch((error: unknown) =>
                enqueueSnackbar(
                  `Could not cancel the swap: ${error instanceof Error ? error.message : String(error)}`,
                  { variant: "error" },
                ),
              )
            }
          >
            {pending ? (
              <CircularProgress size={18} color="inherit" />
            ) : (
              <StopSwapIcon />
            )}
          </IconButton>
        </span>
      </Tooltip>
    );
  }

  return (
    <>
      <Tooltip title={label}>
        <span>
          <IconButton
            size="small"
            color={action.type === "suspend" ? "warning" : "primary"}
            disabled={pending || engine.lifecycle.phase === "dead"}
            aria-label={label}
            data-testid={`swap-${action.type}-${swapId}`}
            onClick={() =>
              action.type === "play"
                ? startTransition(play)
                : setSuspendOpen(true)
            }
          >
            {pending ? (
              <CircularProgress size={18} color="inherit" />
            ) : action.type === "play" ? (
              <PlaySwapIcon />
            ) : (
              <StopSwapIcon />
            )}
          </IconButton>
        </span>
      </Tooltip>
      {suspendOpen && (
        <SuspendDialog
          swapId={swapId}
          runId={driver?.runId ?? null}
          onClose={() => setSuspendOpen(false)}
        />
      )}
    </>
  );
}

function SuspendDialog({
  swapId,
  runId,
  onClose,
}: {
  swapId: string;
  runId: string | null;
  onClose: () => void;
}) {
  const [disableAutoResume, setDisableAutoResume] = useState(false);
  const {
    error: suspendError,
    run: suspend,
    pending: suspending,
    dismiss,
  } = useSwapAction(async () => {
    await suspendSwap(swapId, disableAutoResume, runId);
    onClose();
  });

  function close() {
    dismiss();
    onClose();
  }

  return (
    <Dialog open onClose={suspending ? undefined : close}>
      <DialogTitle>Suspend running swap?</DialogTitle>
      <DialogContent>
        <DialogContentText>
          This stops the driver without aborting or refunding the swap. Its
          durable state remains available to resume.
        </DialogContentText>
        <FormControlLabel
          control={
            <Checkbox
              disabled={suspending}
              checked={disableAutoResume}
              onChange={(event) => setDisableAutoResume(event.target.checked)}
            />
          }
          label="Don't auto resume on startup"
        />
        {suspendError != null && (
          <Alert severity="error" data-testid={`swap-suspend-error-${swapId}`}>
            {suspendError}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button variant="outlined" disabled={suspending} onClick={close}>
          Keep running
        </Button>
        <span>
          <Button
            variant="contained"
            disabled={suspending}
            endIcon={
              suspending ? (
                <CircularProgress size={24} color="inherit" />
              ) : undefined
            }
            onClick={() => startTransition(suspend)}
            data-testid={`swap-suspend-confirm-${swapId}`}
          >
            Suspend
          </Button>
        </span>
      </DialogActions>
    </Dialog>
  );
}

function SwapTerminalActionButton({
  swapId,
  driver,
  variant = "contained",
}: {
  swapId: string;
  driver: BrowserSwapDriver | null;
  variant?: "contained" | "outlined";
}) {
  const dispatch = useAppDispatch();
  const action = selectSwapCardAction(driver);
  if (action.type !== "dismiss" || driver?.terminal == null) {
    return null;
  }

  return (
    <Button
      variant={variant}
      onClick={() =>
        dispatch(
          swapTerminalCardDismissed({ swapId, terminalId: driver.terminalId }),
        )
      }
      data-testid={`swap-dismiss-${swapId}`}
      sx={{
        minHeight: 48,
        minWidth: { sm: 160 },
        width: { xs: "100%", sm: "auto" },
      }}
    >
      {action.label}
    </Button>
  );
}

function StopSwapIcon() {
  return (
    <SvgIcon fontSize="small">
      <path d="M6 6h12v12H6V6Z" />
    </SvgIcon>
  );
}

function PlaySwapIcon() {
  return (
    <SvgIcon fontSize="small">
      <path d="M8 5v14l11-7L8 5Z" />
    </SvgIcon>
  );
}

function SwapPane({
  state,
  flow,
  driver,
  approval,
}: {
  state: SwapState | null;
  flow: BrowserStartFlow | null;
  driver: BrowserSwapDriver | null;
  approval: PendingLockBitcoinApprovalRequest | null;
}) {
  if (
    driver?.terminal?.type === "Failed" ||
    driver?.terminal?.type === "Cancelled"
  ) {
    return state == null ? (
      <Empty>no swap progress was reported before the driver stopped</Empty>
    ) : (
      <Typography variant="body2" color="text.secondary">
        Last recorded swap state: {state.curr.type}
      </Typography>
    );
  }

  if (approval != null) {
    const step = flow?.request.step;
    return (
      <LockBitcoinApprovalPane
        approval={approval}
        context={step?.type === "Approve" ? step.content.context : undefined}
      />
    );
  }

  if (state != null) {
    return <SwapStatePage state={state} lockBitcoinApprovalMode="waiting" />;
  }

  if (driver?.terminal?.type === "Completed") {
    return (
      <Empty>no swap progress was reported before the driver stopped</Empty>
    );
  }

  if (flow != null || driver?.phase != null) {
    return (
      <Waiting
        label={<SwapSetupLabel phase={swapSetupPhase(flow?.request.step)} />}
      />
    );
  }

  return (
    <Alert severity="error">
      The swap exists, but neither its progress nor a live driver is available.
    </Alert>
  );
}

function SwapOfferWait({
  flow,
  driver,
}: {
  flow: BrowserStartFlow;
  driver: BrowserSwapDriver | null;
}) {
  const { enqueueSnackbar } = useSnackbar();
  const progress = useBrowserSelector(
    (root) => root.swaps.startProgress[flow.swap_id],
  );
  const { step } = flow.request;
  const accepted = step.type === "Approve" && step.content.answer === true;
  const stopping = driver?.phase === SwapDriverPhase.Stopping;
  const cancel = () => {
    cancelSetup(flow.swap_id).catch((error: unknown) => {
      enqueueSnackbar(
        `Could not cancel the swap: ${error instanceof Error ? error.message : String(error)}`,
        { variant: "error" },
      );
    });
  };

  return (
    <SwapStepFrame
      testId={`swap-start-${flow.swap_id}`}
      step={3}
      title={accepted ? "Starting the swap" : "Negotiating the final offer"}
      onClose={accepted || stopping ? undefined : cancel}
      logsSwapId={flow.swap_id}
      footer={
        <>
          <Button
            variant="outlined"
            color="inherit"
            aria-label="Cancel swap"
            data-testid={`swap-cancel-${flow.swap_id}`}
            disabled={accepted || stopping}
            startIcon={
              stopping ? (
                <CircularProgress size={18} color="inherit" />
              ) : undefined
            }
            onClick={cancel}
          >
            Cancel
          </Button>
          <Button variant="contained" disabled>
            Start swap
          </Button>
        </>
      }
    >
      {accepted ? (
        <SwapStepWait>
          <SwapSetupLabel phase="accepted" />
        </SwapStepWait>
      ) : (
        <SwapStartChecklist progress={progress ?? null} />
      )}
    </SwapStepFrame>
  );
}

function SwapStepWait({ children }: { children: ReactNode }) {
  return (
    <Box
      sx={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 2,
        pb: 8,
        textAlign: "center",
      }}
    >
      <CircularProgress size={28} color="inherit" />
      <Typography
        component="div"
        fontWeight={500}
        data-testid="swap-offer-wait"
        sx={{ fontSize: "1.125rem", textWrap: "balance" }}
      >
        {children}
      </Typography>
    </Box>
  );
}

function LockBitcoinApprovalPane({
  approval,
  context,
}: {
  approval: PendingLockBitcoinApprovalRequest;
  context: SwapStartContext | undefined;
}) {
  return (
    <Box
      data-testid="lock-bitcoin-approval"
      sx={{ width: "100%", height: PROMPT_WINDOW ? "100%" : undefined }}
    >
      <LockBitcoinApprovalReceipt request={approval} context={context} />
    </Box>
  );
}

function SwapRunStepper({
  state,
  onExpand,
}: {
  state: SwapState | null;
  onExpand?: () => void;
}) {
  const progress = swapSteps(state);
  const steps = progress?.steps ?? SWAP_RUN_STEPS;
  const active = progress?.active ?? null;
  const currentStep = active == null ? null : steps[active];

  return (
    <Box onClick={onExpand} sx={{ cursor: onExpand ? "pointer" : undefined }}>
      <Box
        component="ol"
        aria-label="Swap progress"
        sx={{
          listStyle: "none",
          m: 0,
          p: 0,
          display: "grid",
          gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))`,
          columnGap: 0.75,
        }}
      >
        {steps.map((step, index) => {
          const current = index === active;
          const reached = active != null && index <= active;
          const color = step.loss ? "error.main" : "primary.main";
          const Coin = step.asset === "BTC" ? BitcoinIcon : MoneroIcon;

          return (
            <Box
              component="li"
              key={step.label}
              aria-current={current ? "step" : undefined}
              sx={{ display: "flex", flexDirection: "column", gap: 1 }}
            >
              <Box
                sx={{
                  height: 4,
                  borderRadius: 2,
                  bgcolor: reached ? color : "divider",
                  ...(current &&
                    !step.loss && {
                      opacity: 0.5,
                      "@media (prefers-reduced-motion: no-preference)": {
                        animation: "swap-leg-pulse 1.6s ease-in-out infinite",
                      },
                      "@keyframes swap-leg-pulse": {
                        "50%": { opacity: 1 },
                      },
                    }),
                }}
              />
              <Typography
                variant="caption"
                color={
                  !reached
                    ? "text.secondary"
                    : step.loss
                      ? "error.main"
                      : "text.primary"
                }
                fontWeight={current ? 700 : 400}
                sx={{ lineHeight: 1.3, display: { xs: "none", sm: "block" } }}
              >
                <Coin
                  sx={{
                    fontSize: 12,
                    mr: 0.5,
                    verticalAlign: "-1px",
                    color: reached ? color : "text.secondary",
                  }}
                />
                {step.label}
              </Typography>
            </Box>
          );
        })}
      </Box>
      <Typography
        variant="caption"
        color={currentStep?.loss ? "error.main" : "text.secondary"}
        sx={{ display: { xs: "block", sm: "none" }, mt: 1 }}
      >
        {active == null ? (
          " "
        ) : currentStep == null ? (
          "All steps done"
        ) : (
          <>
            Step {active + 1} of {steps.length} ·{" "}
            <Box component="strong" sx={{ color: "text.primary" }}>
              {currentStep.label}
            </Box>
          </>
        )}
      </Typography>
    </Box>
  );
}

function SwapCardStepper({
  state,
  driver,
  onExpand,
}: {
  state: SwapState | null;
  driver: BrowserSwapDriver | null;
  onExpand?: () => void;
}) {
  if (driver?.terminal != null) {
    return null;
  }

  if (state != null || driver?.phase != null) {
    return <SwapRunStepper state={state} onExpand={onExpand} />;
  }

  return null;
}

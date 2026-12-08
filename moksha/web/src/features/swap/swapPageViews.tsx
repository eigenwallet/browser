import { Alert, AlertTitle, Box, Button, Typography } from "@mui/material";
import { useState } from "react";
import { CircularProgressWithSubtitle } from "gui-shared/components";
import { type SwapSetupErrorKind } from "gui-shared/models";
import { useAppDispatch } from "gui-shared/store";
import { captchaReopened, selectCaptchaChallenges } from "@/state/captchaSlice";
import { makerSubscriptionRetryRequested } from "@/state/makerSlice";
import {
  selectStoppedSetups,
  selectWebsiteStartError,
  selectWebsiteStartHeld,
  swapStartErrorChanged,
} from "@/state/swapCardsSlice";
import { runsStartFlow, selectPreRunStartFlows } from "@/state/swapsSlice";
import MakerRedialCountdown from "./MakerRedialCountdown";
import { selectMakerOfferView } from "@/features/swap-setup/makerOffer";
import { useBrowserSelector } from "@/state/store";
import { EngineState } from "@/engine-client/useEngine";
import SwapFlowCard from "@/shared/ui/SwapFlowCard";
import {
  SwapSetupOverlay,
  SwapSetupSkeleton,
  SwapSetupWidget,
} from "@/features/swap-setup/swapSetupViews";
import { BOLD_LINE } from "@/shared/ui/lines";
import { SwapDriverRegistryFailure, SwapSetupErrors } from "./swapStatusViews";
import {
  cancelWidgetSetup,
  openWallet,
  openWidgetSwap,
  verifyWidget,
} from "@/widgetTransport";
import { WidgetCard, WidgetOverlay } from "@/WidgetCard";

function useStartedSwap() {
  const preRunSwaps = useBrowserSelector(selectPreRunStartFlows).map(
    ({ swap_id }) => swap_id,
  );
  const [watched, setWatched] = useState<readonly string[]>([]);
  const [started, setStarted] = useState<string | null>(null);
  const ran = useBrowserSelector(
    (state) =>
      watched.find(
        (swapId) =>
          !preRunSwaps.includes(swapId) && runsStartFlow(state.swaps, swapId),
      ) ?? null,
  );
  const startedStopped = useBrowserSelector(
    (state) =>
      started !== null &&
      (selectStoppedSetups(state).some(({ swapId }) => swapId === started) ||
        !(
          runsStartFlow(state.swaps, started) ||
          Object.hasOwn(state.swaps.drivers, started) ||
          Object.hasOwn(state.swaps.progress, started)
        )),
  );
  if (preRunSwaps.join() !== watched.join()) setWatched(preRunSwaps);
  if (ran !== null) setStarted(ran);
  else if (startedStopped) setStarted(null);
  return { started, startNext: () => setStarted(null) };
}

export function VerifyTab() {
  return (
    <Box sx={{ display: "flex", justifyContent: "flex-end", pr: 2 }}>
      <Button
        size="small"
        color="inherit"
        data-testid="widget-verify"
        onClick={verifyWidget}
        sx={{
          minHeight: 0,
          minWidth: 0,
          px: 1.25,
          py: 0.375,
          fontSize: "0.75rem",
          lineHeight: 1.4,
          textTransform: "none",
          color: "text.secondary",
          bgcolor: "background.paper",
          border: `${BOLD_LINE}px solid`,
          borderColor: "divider",
          borderBottom: 0,
          borderRadius: "8px 8px 0 0",
          "&:hover": {
            color: "text.primary",
            bgcolor: "action.hover",
          },
        }}
      >
        Verify
      </Button>
    </Box>
  );
}

export function SwapPage({ engine }: { engine: EngineState }) {
  const dispatch = useAppDispatch();
  const startError = useBrowserSelector(selectWebsiteStartError);
  const setStartError = (error: SwapSetupErrorKind | null) =>
    dispatch(swapStartErrorChanged(error));
  const offerView = useBrowserSelector(selectMakerOfferView);
  const captchaChallenge = useBrowserSelector(
    (state) =>
      selectCaptchaChallenges(state).find((challenge) => challenge.required) ??
      null,
  );
  const startView =
    offerView.type === "starting" || offerView.type === "approving"
      ? offerView
      : null;
  const captchaPane =
    captchaChallenge != null ? (
      <Box sx={{ display: "grid", gap: 2, justifyItems: "center" }}>
        <Typography color="text.secondary">
          Complete the CAPTCHA to go on.
        </Typography>
        <Button
          variant="contained"
          data-testid="captcha-solve"
          onClick={() => dispatch(captchaReopened())}
        >
          Solve CAPTCHA
        </Button>
      </Box>
    ) : null;
  const setupBox = (
    <SwapFlowCard
      fullWidth
      disabledReason={
        offerView.type === "quoted" && offerView.quote.max_quantity === 0
          ? "This maker has no available funds right now. Check back in a few hours"
          : undefined
      }
    >
      {offerView.type === "quoted" && captchaChallenge == null ? (
        <SwapSetupWidget engine={engine} quote={offerView.quote} />
      ) : (
        <SwapSetupOverlay
          content={
            captchaPane != null ? (
              captchaPane
            ) : offerView.type === "requesting" ? (
              <CircularProgressWithSubtitle description="Connected, requesting quote…" />
            ) : offerView.type === "subscribing" ? (
              <CircularProgressWithSubtitle description="Subscribing to the maker…" />
            ) : offerView.type === "failed" ? (
              <Alert
                severity="error"
                data-testid="maker-subscription-error"
                action={
                  <Button
                    color="inherit"
                    size="small"
                    onClick={() => dispatch(makerSubscriptionRetryRequested())}
                  >
                    Retry
                  </Button>
                }
              >
                <AlertTitle>Could not subscribe to the maker</AlertTitle>
                {offerView.error}
              </Alert>
            ) : offerView.type === "dialing" ? (
              <CircularProgressWithSubtitle description="Connecting to maker…" />
            ) : offerView.type === "subscribed" ? (
              <Alert severity="info" data-testid="maker-subscribed">
                Subscribed; waiting for the maker connection status.
              </Alert>
            ) : offerView.type === "disconnected" ? (
              <Box data-testid="maker-disconnected">
                <MakerRedialCountdown
                  deadlineMs={offerView.nextAttemptAtMs}
                  onRetry={() => dispatch(makerSubscriptionRetryRequested())}
                />
              </Box>
            ) : null
          }
        >
          <SwapSetupSkeleton />
        </SwapSetupOverlay>
      )}
    </SwapFlowCard>
  );

  const held = useBrowserSelector(selectWebsiteStartHeld);
  const setupInPopup = held || startView != null;
  const { started, startNext } = useStartedSwap();
  const covered = setupInPopup || started !== null;

  return (
    <Box
      sx={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        justifyContent: "flex-start",
        gap: 4,
      }}
    >
      <Box
        sx={{
          width: "100%",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <VerifyTab />
        <Box sx={{ position: "relative" }}>
          <Box
            aria-hidden={covered || undefined}
            inert={covered}
            sx={{
              pointerEvents: covered ? "none" : undefined,
              userSelect: covered ? "none" : undefined,
            }}
          >
            {setupBox}
          </Box>
          {setupInPopup ? (
            <WidgetOverlay testId="widget-setup-overlay">
              <WidgetCard
                title="Continue in Eigenwallet"
                badge="waiting"
                actions={
                  <>
                    <Button
                      variant="outlined"
                      color="inherit"
                      data-testid="widget-setup-cancel"
                      onClick={cancelWidgetSetup}
                    >
                      Cancel
                    </Button>
                    <Button
                      variant="contained"
                      data-testid="widget-setup-open"
                      onClick={openWallet}
                    >
                      Open extension
                    </Button>
                  </>
                }
              >
                Finish this swap in the extension popup.
              </WidgetCard>
            </WidgetOverlay>
          ) : started !== null ? (
            <WidgetOverlay testId="widget-swap-started">
              <WidgetCard
                title="Swap has been started"
                badge="done"
                actions={
                  <>
                    <Button
                      variant="outlined"
                      color="inherit"
                      data-testid="widget-start-next"
                      onClick={startNext}
                    >
                      Start next swap
                    </Button>
                    <Button
                      variant="contained"
                      data-testid="widget-view-swap"
                      onClick={() => openWidgetSwap(started)}
                    >
                      View in extension
                    </Button>
                  </>
                }
              >
                View it any time in the extension.
              </WidgetCard>
            </WidgetOverlay>
          ) : null}
        </Box>
      </Box>
      <SwapSetupErrors
        startError={startError}
        onStartErrorClosed={() => setStartError(null)}
      />
      <SwapDriverRegistryFailure />
    </Box>
  );
}

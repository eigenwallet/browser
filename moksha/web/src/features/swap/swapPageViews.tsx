import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Paper,
  Typography,
} from "@mui/material";
import { CircularProgressWithSubtitle } from "gui-shared/components";
import { type SwapSetupErrorKind } from "gui-shared/models";
import { useAppDispatch } from "gui-shared/store";
import {
  captchaReopened,
  selectCaptchaChallenges,
} from "@/state/captchaSlice";
import { makerSubscriptionRetryRequested } from "@/state/makerSlice";
import {
  selectWebsiteStartError,
  selectWebsiteStartHeld,
  swapStartErrorChanged,
} from "@/state/swapCardsSlice";
import MakerRedialCountdown from "./MakerRedialCountdown";
import { selectMakerOfferView } from "@/features/swap-setup/makerOffer";
import { useBrowserSelector } from "@/state/store";
import { EngineState } from "@/engine-client/useEngine";
import SwapTutorial from "@/features/swap-setup/SwapTutorial.tsx";
import SwapFlowCard, { SWAP_FLOW_MAX_WIDTH } from "@/shared/ui/SwapFlowCard";
import {
  SwapSetupOverlay,
  SwapSetupSkeleton,
  SwapSetupWidget,
} from "@/features/swap-setup/swapSetupViews";
import { BOLD_LINE } from "@/shared/ui/lines";
import {
  SwapDriverRegistryFailure,
  AutoResumeFailure,
  SwapSetupErrors,
} from "./swapStatusViews";
import { openWallet, cancelWidgetSetup, verifyWidget } from "@/widgetTransport";

export function SwapPage({ engine }: { engine: EngineState }) {
  const dispatch = useAppDispatch();
  const startError = useBrowserSelector(selectWebsiteStartError);
  const setStartError = (error: SwapSetupErrorKind | null) =>
    dispatch(swapStartErrorChanged(error));
  const offerView = useBrowserSelector(selectMakerOfferView);
  const captchaChallenge = useBrowserSelector(
    (state) =>
      selectCaptchaChallenges(state).find(
        (challenge) => challenge.required,
      ) ?? null,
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
      disabledReason={
        offerView.type === "quoted" && offerView.quote.max_quantity === 0
          ? "This maker has no available funds right now. Check back in a few hours"
          : undefined
      }
    >
      {offerView.type === "quoted" &&
      engine.walletOpen &&
      captchaChallenge == null ? (
        <SwapSetupWidget engine={engine} quote={offerView.quote} />
      ) : (
        <SwapSetupOverlay
          content={
            !engine.walletOpen ? (
              <Alert
                severity="info"
                action={
                  <Button color="inherit" size="small" onClick={openWallet}>
                    Open wallet
                  </Button>
                }
              >
                <AlertTitle>Wallet required</AlertTitle>
                Create or restore a wallet before choosing an amount or
                requesting a quote.
              </Alert>
            ) : captchaPane != null ? (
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
          maxWidth: SWAP_FLOW_MAX_WIDTH,
          mx: "auto",
          display: "flex",
          flexDirection: "column",
        }}
      >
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
        <Box sx={{ position: "relative" }}>
          <Box
            aria-hidden={setupInPopup || undefined}
            sx={{
              pointerEvents: setupInPopup ? "none" : undefined,
              userSelect: setupInPopup ? "none" : undefined,
            }}
          >
            {setupBox}
          </Box>
          {setupInPopup && (
            <Box
              data-testid="widget-setup-overlay"
              sx={{
                position: "absolute",
                inset: 0,
                zIndex: 2,
                borderRadius: 3,
                bgcolor: "rgba(0, 0, 0, 0.72)",
                backdropFilter: "blur(3px)",
                display: "grid",
                placeItems: "center",
                p: 2.5,
              }}
            >
              <Paper
                variant="outlined"
                sx={{
                  width: "100%",
                  maxWidth: 340,
                  p: 3,
                  borderRadius: 3,
                  display: "grid",
                  justifyItems: "center",
                  textAlign: "center",
                  gap: 1.5,
                }}
              >
                <Typography component="h2" variant="h6" fontSize="1.05rem">
                  Continue in Eigenwallet
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  Finish this swap in the extension popup.
                </Typography>
                <Box
                  sx={{
                    mt: 0.5,
                    width: "100%",
                    display: "flex",
                    gap: 1,
                    justifyContent: "center",
                  }}
                >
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
                </Box>
              </Paper>
            </Box>
          )}
        </Box>
      </Box>
      <SwapTutorial active={engine.walletOpen} />
      <SwapSetupErrors
        startError={startError}
        onStartErrorClosed={() => setStartError(null)}
      />
      <AutoResumeFailure />
      <SwapDriverRegistryFailure />
    </Box>
  );
}

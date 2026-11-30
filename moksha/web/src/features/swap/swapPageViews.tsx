import { Alert, AlertTitle, Box, Button, Typography } from "@mui/material";
import { useEffect, useRef } from "react";
import {
  SwapContentBox,
  SWAP_CONTENT_MAX_WIDTH,
  CircularProgressWithSubtitle,
} from "gui-shared/components";
import { type SwapSetupErrorKind } from "gui-shared/models";
import { useAppDispatch } from "gui-shared/store";
import {
  captchaReopened,
  selectCaptchaChallenges,
} from "@/state/captchaSlice";
import {
  makerSubscriptionRetryRequested,
  selectMakerSubscription,
} from "@/state/makerSlice";
import { selectEndpoints } from "@/state/browserSettingsSlice";
import {
  newSwapOffered,
  selectStoppedSetups,
  selectSwapSetupView,
  selectWebsiteStartError,
  swapSetupRevealed,
  swapStartErrorChanged,
} from "@/state/swapCardsSlice";
import { selectAnySwapDriverLive } from "@/state/swapsSlice";
import MakerRedialCountdown from "./MakerRedialCountdown";
import { selectMakerOfferView } from "@/features/swap-setup/makerOffer";
import { useBrowserSelector } from "@/state/store";
import { EngineState } from "@/engine-client/useEngine";
import {
  NEW_SWAP_BUTTON_DELAY_MS,
  swapSetupVisibility,
} from "@/features/swap-setup/swapSetupVisibility";
import SwapTutorial from "@/features/swap-setup/SwapTutorial.tsx";
import { openExtensionWallet, usesExtension } from "@/engine-client/extensionTransport";
import SwapFlowCard from "@/shared/ui/SwapFlowCard";
import {
  SwapSetupOverlay,
  SwapSetupSkeleton,
  SwapSetupWidget,
} from "@/features/swap-setup/swapSetupViews";
import { WebsiteStartPane } from "@/extension/website-control/websiteStartViews";
import { PreRunSwaps, SwapCards } from "./swapCardViews";
import {
  ResumableSwaps,
  SwapDriverRegistryFailure,
  AutoResumeFailure,
  SwapSetupErrors,
} from "./swapStatusViews";

export function ExtensionActivity({ engine }: { engine: EngineState }) {
  return (
    <Box
      sx={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 3 }}
    >
      <AutoResumeFailure />
      <SwapDriverRegistryFailure />
      <SwapSetupErrors />
      <WebsiteStartPane engine={engine} />
      <PreRunSwaps engine={engine} />
      <SwapCards engine={engine} ref={null} />
      <ResumableSwaps engine={engine} />
    </Box>
  );
}

export function SwapPage({ engine }: { engine: EngineState }) {
  const { maker } = useBrowserSelector(selectEndpoints);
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
  const makerSubscription = useBrowserSelector(selectMakerSubscription);
  const startView =
    offerView.type === "starting" || offerView.type === "approving"
      ? offerView
      : null;
  const stoppedSetups = useBrowserSelector(selectStoppedSetups);
  const swapRunning = useBrowserSelector(selectAnySwapDriverLive);
  const swapCardsRef = useRef<HTMLDivElement>(null);
  const setup = useBrowserSelector(selectSwapSetupView);
  const restoredGeneration = useRef(setup.hiddenGeneration);

  useEffect(() => {
    const cards = swapCardsRef.current;
    if (
      setup.hiddenGeneration === 0 ||
      setup.hiddenGeneration === restoredGeneration.current ||
      cards == null
    ) {
      return;
    }
    cards.scrollIntoView({ block: "start", behavior: "smooth" });
    cards.focus({ preventScroll: true });
  }, [setup.hiddenGeneration]);

  useEffect(() => {
    if (setup.hiddenGeneration === 0) {
      return;
    }
    const timer = setTimeout(
      () => dispatch(newSwapOffered(setup.hiddenGeneration)),
      NEW_SWAP_BUTTON_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [dispatch, setup.hiddenGeneration]);

  const setupVisibility = swapSetupVisibility({
    settingUp: startView != null || stoppedSetups.length > 0,
    swapRunning,
    revealed: setup.revealed,
    hiddenGeneration: setup.hiddenGeneration,
    offeredGeneration: setup.offeredGeneration,
  });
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
  const setupBox =
    setupVisibility !== "widget" ? null : (
      <SwapFlowCard
        disabledReason={
          offerView.type === "quoted" && offerView.quote.max_quantity === 0
            ? "This maker has no available funds right now. Check back in a few hours"
            : undefined
        }
      >
        {offerView.type === "quoted" &&
        engine.wallet != null &&
        captchaChallenge == null ? (
          <SwapSetupWidget engine={engine} quote={offerView.quote} />
        ) : (
          <SwapSetupOverlay
            content={
              engine.wallet == null ? (
                <Alert
                  severity="info"
                  action={
                    <Button
                      color="inherit"
                      size="small"
                      {...(usesExtension
                        ? { onClick: openExtensionWallet }
                        : { href: "#wallet" })}
                    >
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
                      onClick={() =>
                        dispatch(makerSubscriptionRetryRequested())
                      }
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
      <PreRunSwaps engine={engine} />
      {setupBox}
      <SwapTutorial active={setupBox != null && engine.wallet != null} />
      {setupBox == null && captchaPane != null ? (
        <SwapContentBox minHeight="auto" maxWidth="32rem">
          {captchaPane}
        </SwapContentBox>
      ) : null}
      <SwapSetupErrors
        startError={startError}
        onStartErrorClosed={() => setStartError(null)}
        onShowSetup={() => dispatch(swapSetupRevealed())}
      />
      <AutoResumeFailure />
      <SwapDriverRegistryFailure />
      <SwapCards engine={engine} ref={swapCardsRef} />
      {setupVisibility === "new-swap-button" ? (
        <Button
          variant="outlined"
          data-testid="swap-new"
          onClick={() => dispatch(swapSetupRevealed())}
          sx={{ alignSelf: "center", minHeight: 44, px: 2.5 }}
        >
          Start another swap
        </Button>
      ) : null}
      <Box sx={{ width: "100%", maxWidth: SWAP_CONTENT_MAX_WIDTH, mx: "auto" }}>
        <ResumableSwaps engine={engine} />
      </Box>
    </Box>
  );
}

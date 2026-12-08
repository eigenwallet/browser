import { Box, type Theme } from "@mui/material";
import { type ReactNode, useEffect, useRef, useSyncExternalStore } from "react";
import { useAppDispatch } from "gui-shared/store";
import { selectEndpoints } from "@/state/browserSettingsSlice";
import {
  makerDialAddresses,
  makerQuoteUrl,
  makerSubscriptionCommandCompleted,
  makerSubscriptionFailed,
  makerSubscriptionRequested,
  selectMakerSubscription,
} from "@/state/makerSlice";
import { selectWidgetWallet } from "@/state/widgetSlice";
import {
  selectCaptchaChallenges,
  selectCaptchaError,
} from "@/state/captchaSlice";
import { useBrowserSelector } from "@/state/store";
import { sendCommand } from "@/engine-client/engine";
import { type EngineState, useEngine } from "@/engine-client/useEngine";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";
import CaptchaDialogs from "@/features/captcha/CaptchaDialogs";
import { ENGINE_STOPPED_TITLE } from "@/features/engine-status/engineStopped";
import { SwapPage, VerifyTab } from "@/features/swap/swapPageViews";
import { WebsiteStartSync } from "@/extension/website-control/WebsiteStartSync";
import WidgetNotice from "@/WidgetNotice";
import { WidgetOverlay } from "@/WidgetCard";
import SwapFlowCard from "@/shared/ui/SwapFlowCard";
import { SwapSetupSkeleton } from "@/features/swap-setup/swapSetupViews";
import { WIDGET_FRAME_BACKGROUND } from "@/app/theme";
import { WidgetVerifyScan } from "@/WidgetVerifyScan";
import PageBackground from "@/shared/ui/PageBackground";
import {
  reportWidgetHeight,
  subscribeWidgetConnection,
  widgetConnectionSnapshot,
} from "@/widgetTransport";

function useMakerSubscription(engine: EngineState, connected: boolean) {
  const dispatch = useAppDispatch();
  const { maker } = useBrowserSelector(selectEndpoints);
  const network = BUILD_NETWORK;
  const makerSubscription = useBrowserSelector(selectMakerSubscription);
  const wallet = useBrowserSelector(selectWidgetWallet);
  const makerRequest = useRef<{
    maker: string;
    wallet: string;
    request_id: string;
  } | null>(null);
  useEffect(() => {
    if (!connected) return;
    const selectedMaker = maker.trim();
    if (
      selectedMaker === "" ||
      engine.lifecycle.phase !== "ready" ||
      wallet === null ||
      makerSubscription?.maker === selectedMaker ||
      (makerRequest.current?.maker === selectedMaker &&
        makerRequest.current.wallet === wallet)
    ) {
      return;
    }

    const requestId = crypto.randomUUID();
    makerRequest.current = {
      maker: selectedMaker,
      wallet,
      request_id: requestId,
    };
    const request = sendCommand({
      cmd: "subscribe_maker",
      args: {
        maker: makerDialAddresses(network),
        quote_url: makerQuoteUrl(network),
      },
    });
    dispatch(
      makerSubscriptionRequested({
        maker: selectedMaker,
        request_id: requestId,
      }),
    );
    request.then(
      () => {
        if (makerRequest.current?.request_id === requestId) {
          makerRequest.current = null;
        }
        dispatch(
          makerSubscriptionCommandCompleted({
            maker: selectedMaker,
            request_id: requestId,
          }),
        );
      },
      (error: unknown) => {
        if (makerRequest.current?.request_id === requestId) {
          makerRequest.current = null;
        }
        dispatch(
          makerSubscriptionFailed({
            maker: selectedMaker,
            request_id: requestId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      },
    );
  }, [
    connected,
    dispatch,
    engine.lifecycle.phase,
    wallet,
    maker,
    network,
    makerSubscription?.maker,
  ]);
}

const CAPTCHA_MIN_HEIGHT = 640;

function FormNotice({
  title,
  children,
  action = true,
  verify = true,
}: {
  title: string;
  children: ReactNode;
  action?: boolean;
  verify?: boolean;
}) {
  return (
    <Box
      sx={{
        width: "100%",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <Box sx={{ visibility: verify ? undefined : "hidden" }}>
        <VerifyTab />
      </Box>
      <Box sx={{ position: "relative" }}>
        <Box aria-hidden inert sx={{ pointerEvents: "none" }}>
          <SwapFlowCard fullWidth>
            <SwapSetupSkeleton />
          </SwapFlowCard>
        </Box>
        <WidgetOverlay>
          <WidgetNotice title={title} action={action}>
            {children}
          </WidgetNotice>
        </WidgetOverlay>
      </Box>
    </Box>
  );
}

export function SwapWidget({
  background,
}: {
  background?: string;
}) {
  const connection = useSyncExternalStore(
    subscribeWidgetConnection,
    widgetConnectionSnapshot,
  );
  const engine = useEngine();
  const connected = connection.state === "connected";
  useMakerSubscription(engine, connected);

  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = content.current;
    if (element === null || !connected) return;
    const observer = new ResizeObserver(() =>
      reportWidgetHeight(element.getBoundingClientRect().height),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [connected]);

  const wallet = useBrowserSelector(selectWidgetWallet);
  const { lifecycle } = engine;
  const formVisible =
    connection.state === "connected" &&
    lifecycle.phase === "ready" &&
    engine.walletOpen;
  const captchaCanShow = useBrowserSelector(
    (state) =>
      selectCaptchaChallenges(state).length > 0 ||
      selectCaptchaError(state) !== null,
  );
  const body =
    connection.state === "closed" ? (
      <FormNotice
        title="Eigenwallet disconnected"
        action={false}
        verify={false}
      >
        {connection.detail}
      </FormNotice>
    ) : lifecycle.phase === "dead" ? (
      <FormNotice title={ENGINE_STOPPED_TITLE}>
        Open Eigenwallet to see what happened and to restart the wallet.
      </FormNotice>
    ) : lifecycle.phase !== "ready" ? (
      <FormNotice title="Eigenwallet is starting">
        The wallet is loading. This form shows when it is ready.
      </FormNotice>
    ) : !engine.walletOpen ? (
      <FormNotice title="Wallet required">
        Create or open your wallet in Eigenwallet to start swapping.
      </FormNotice>
    ) : (
      <>
        <CaptchaDialogs />
        <WebsiteStartSync engine={engine} />
        <SwapPage key={wallet} engine={engine} />
      </>
    );
  const frameColor = (theme: Theme) =>
    background ?? WIDGET_FRAME_BACKGROUND[theme.palette.mode];
  return (
    <Box
      ref={content}
      data-testid="swap-widget"
      sx={{
        position: "relative",
        boxSizing: "border-box",
        minHeight:
          formVisible && captchaCanShow ? CAPTCHA_MIN_HEIGHT : undefined,
        px: 0,
        py: 0.5,
        display: "flex",
        flexDirection: "column",
        gap: 2,
        bgcolor: frameColor,
      }}
    >
      <PageBackground color={frameColor} />
      {body}
      <WidgetVerifyScan />
    </Box>
  );
}

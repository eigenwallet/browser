import { closeIdlePrompt, reportShownSteps } from "./promptWindow";
import { visibleQuestionIds } from "@/extension/website-control/promptQuestions";
import type { WebsiteStartRequest } from "@/protocol/websiteRequests";
import { selectWebsiteStart } from "@/state/websitesSlice";
import { Box, CircularProgress, Typography } from "@mui/material";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { selectFirstSwapSetupError } from "@/state/swapCardsSlice";
import {
  selectStartBeforeLock,
  selectStartConfirming,
  selectStartFlows,
  selectSwapDrivers,
} from "@/state/swapsSlice";
import { useBrowserSelector } from "@/state/store";
import { EngineState } from "@/engine-client/useEngine";
import CaptchaDialogs from "@/features/captcha/CaptchaDialogs";
import { promptContentSx } from "@/shared/ui/SwapFlowCard";
import { PromptEngineStopped } from "@/features/engine-status/engineDeathViews";
import { WebsiteStartPane } from "@/extension/website-control/websiteStartViews";
import { PreRunSwaps } from "@/features/swap/swapCardViews";
import { SwapSetupErrors } from "@/features/swap/swapStatusViews";
import PageBackground from "@/shared/ui/PageBackground";

const PROMPT_CLOSE_DELAY_MS = 1_500;

function heldStartStep(start: WebsiteStartRequest | null): 1 | 2 | 3 {
  if (start === null || start.step === "starting") return 3;
  return start.step === "deposit" ? 2 : 1;
}

export function PromptWindow({ engine }: { engine: EngineState }) {
  const deposit = useBrowserSelector(selectWebsiteStart);
  const setup = useBrowserSelector(selectStartBeforeLock);
  const setupError = useBrowserSelector(
    (state) => selectFirstSwapSetupError(state) !== null,
  );
  const pending = deposit !== null || setup || setupError;
  const confirming = useBrowserSelector(selectStartConfirming);
  const stopped = engine.lifecycle.phase === "dead";
  const [opened, setOpened] = useState(false);
  if (pending && !opened) setOpened(true);
  const [shownStep, setShownStep] = useState(() => heldStartStep(deposit));
  const liveStep = heldStartStep(deposit);
  if (!stopped && (deposit !== null || setup) && shownStep !== liveStep)
    setShownStep(liveStep);
  const startFlows = useBrowserSelector(selectStartFlows);
  const drivers = useBrowserSelector(selectSwapDrivers);
  const visible = stopped
    ? ""
    : visibleQuestionIds({
        start: deposit,
        swaps: { startFlows, drivers },
      }).join(" ");
  const reported = useRef(new Set<string>());
  useEffect(() => {
    const fresh = visible
      .split(" ")
      .filter((id) => id !== "" && !reported.current.has(id));
    if (fresh.length === 0) return;
    for (const id of fresh) reported.current.add(id);
    reportShownSteps(fresh).catch((error: unknown) => {
      console.error(
        "Could not report the steps of the extension dialog",
        error,
      );
    });
  }, [visible]);
  useEffect(() => {
    if (pending || stopped) return;
    const timer = setTimeout(() => {
      closeIdlePrompt().catch((error: unknown) => {
        console.error("Could not close the extension dialog", error);
      });
    }, PROMPT_CLOSE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [pending, stopped]);

  return (
    <PromptWindowFrame>
      <Box
        sx={{ ...promptContentSx, display: "flex", flexDirection: "column" }}
      >
        {engine.lifecycle.phase === "dead" ? (
          <PromptEngineStopped
            reason={engine.lifecycle.death.reason}
            step={shownStep}
          />
        ) : (
          <>
            <CaptchaDialogs onlyRequired />
            <SwapSetupErrors />
            <WebsiteStartPane engine={engine} />
            <PreRunSwaps engine={engine} />
            {(!pending || (confirming && !setupError)) && (
              <Box
                data-testid="prompt-window-status"
                sx={{
                  flex: 1,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 2,
                }}
              >
                <CircularProgress size={28} color="inherit" />
                <Typography fontWeight={500}>
                  {confirming
                    ? "Waiting for the maker to confirm the swap..."
                    : opened
                      ? "Closing extension dialog..."
                      : "Opening extension dialog..."}
                </Typography>
              </Box>
            )}
          </>
        )}
      </Box>
    </PromptWindowFrame>
  );
}

export function PromptWindowFrame({ children }: { children?: ReactNode }) {
  return (
    <Box
      data-testid="prompt-window"
      sx={{
        height: "100dvh",
        overflow: "hidden",
        bgcolor: "background.default",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <PageBackground color={(theme) => theme.palette.background.default} />
      {children}
    </Box>
  );
}

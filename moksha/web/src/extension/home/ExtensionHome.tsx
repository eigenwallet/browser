import { Box, Paper, Typography } from "@mui/material";
import type { ReactNode } from "react";
import {
  selectBackupReminderVisible,
  selectFirstSwapSetupError,
  selectSwapCardIds,
} from "@/state/swapCardsSlice";
import { selectPreRunStartFlow } from "@/state/swapsSlice";
import { selectVisibleResumableSwaps } from "@/features/swap-setup/makerOffer";
import { useBrowserSelector } from "@/state/store";
import {
  selectConnectedWebsites,
  selectSetupSite,
  selectWebsiteStart,
} from "@/state/websitesSlice";
import {
  selectPastSwaps,
  selectPastSwapsNextOffset,
} from "@/state/historySlice";
import {
  selectWallet,
  selectWalletSetupInProgress,
  selectWalletSetup,
} from "@/state/walletSlice";
import { selectEngineLifecycle } from "@/state/engineSlice";
import SwapSites, { FinishInPopupButton } from "./SwapSites";

export default function ExtensionHome({
  swaps,
  setup,
}: {
  swaps: ReactNode;
  setup: ReactNode;
}) {
  const walletOpen = useBrowserSelector(
    (state) =>
      selectWallet(state) !== null &&
      selectWalletSetup(state) === null &&
      !selectWalletSetupInProgress(state),
  );
  const cards = useBrowserSelector(
    (state) => selectSwapCardIds(state).length > 0,
  );
  const resumable = useBrowserSelector(selectVisibleResumableSwaps);
  const anySwap = cards || resumable.length > 0;
  const settingUp = useBrowserSelector(
    (state) =>
      selectSetupSite(state) !== null ||
      selectWebsiteStart(state) !== null ||
      selectPreRunStartFlow(state) !== null,
  );
  const setupFailed = useBrowserSelector(
    (state) => selectFirstSwapSetupError(state) !== null,
  );
  const connected = useBrowserSelector(
    (state) => selectConnectedWebsites(state).length > 0,
  );
  const quiet = useBrowserSelector(
    (state) =>
      selectEngineLifecycle(state).phase !== "dead" &&
      !selectBackupReminderVisible(state) &&
      !Object.values(state.rpc.state.approvalRequests).some(
        (approval) => approval.request_status.state === "Pending",
      ),
  );
  const historyEmpty = useBrowserSelector(
    (state) =>
      selectPastSwaps(state).length === 0 &&
      selectPastSwapsNextOffset(state) === undefined,
  );
  let currentStep: FirstSwapStep = 1;
  if (settingUp) currentStep = 3;
  else if (connected) currentStep = 2;
  return (
    <Box data-testid="extension-home" sx={{ display: "grid", gap: 3 }}>
      {setup}
      <Box
        sx={{
          display: "grid",
          gap: 1.5,
          "&:not(:has(> h2, > section, > * > :not(:empty)))": {
            display: "none",
          },
        }}
      >
        {anySwap && (
          <Typography component="h2" fontWeight={700}>
            Your swaps
          </Typography>
        )}
        {walletOpen && !anySwap && historyEmpty && (
          <FirstSwap current={currentStep} />
        )}
        {swaps}
      </Box>
      {walletOpen && (
        <SwapSites idle={quiet && !anySwap && !settingUp && !setupFailed} />
      )}
    </Box>
  );
}

type FirstSwapStep = 1 | 2 | 3;

const FIRST_SWAP_STEPS = [
  ["Open the swap site", "Press “Open site” below."],
  ["Enter an amount", "Then press “Continue in extension”."],
  ["Confirm in the popup", "Your swap then shows here."],
] as const;

function FirstSwap({ current }: { current: FirstSwapStep }) {
  return (
    <Box
      component="section"
      aria-labelledby="first-swap"
      data-testid="first-swap"
      sx={{ display: "grid", gap: 1.5 }}
    >
      <Typography component="h2" id="first-swap" fontWeight={700}>
        Your first swap
      </Typography>
      <Box
        component="ol"
        sx={{
          m: 0,
          p: 0,
          listStyle: "none",
          display: "grid",
          gridTemplateColumns: {
            xs: "minmax(0, 1fr)",
            sm: "repeat(3, minmax(0, 1fr))",
          },
          gap: 1.5,
        }}
      >
        {FIRST_SWAP_STEPS.map(([title, text], index) => {
          const step = index + 1;
          const now = step === current;
          return (
            <Paper
              component="li"
              key={title}
              variant="outlined"
              aria-current={now ? "step" : undefined}
              data-testid={`first-swap-step-${step}`}
              sx={{
                p: 2,
                borderStyle: now ? "solid" : "dashed",
                borderColor: now ? "text.primary" : undefined,
                display: "flex",
                gap: 1.5,
                alignItems: "flex-start",
              }}
            >
              <Box
                aria-hidden
                sx={{
                  flex: "none",
                  width: 30,
                  height: 30,
                  borderRadius: "50%",
                  display: "grid",
                  placeItems: "center",
                  fontWeight: 700,
                  bgcolor: now ? "text.primary" : "action.selected",
                  color: now ? "background.paper" : undefined,
                }}
              >
                {step}
              </Box>
              <Box
                sx={{
                  minWidth: 0,
                  display: "grid",
                  gap: 1,
                  justifyItems: "start",
                }}
              >
                <Box>
                  <Typography fontWeight={700}>{title}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {text}
                  </Typography>
                </Box>
                {step === 3 && current === 3 && (
                  <FinishInPopupButton testId="first-swap-finish" />
                )}
              </Box>
            </Paper>
          );
        })}
      </Box>
    </Box>
  );
}

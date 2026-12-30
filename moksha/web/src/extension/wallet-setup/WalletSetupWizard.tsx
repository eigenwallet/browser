import { Box, Paper, Typography } from "@mui/material";
import { AccountBalanceWalletOutlined } from "@mui/icons-material";
import {
  startTransition,
  useActionState,
  useState,
  type ReactNode,
} from "react";
import type {
  WalletSetupRequest,
  WalletSetupResponse,
} from "gui-shared/models";
import { WalletSetupRoute } from "gui-shared/models";
import { resolveSetup, restoreWalletBackup } from "@/engine-client/engine";
import { useBrowserSelector } from "@/state/store";
import { WalletSetupFailurePane } from "./walletSetupViews";
import { BackupSeed } from "./walletWizardBackupViews";
import { ChooseSeed, OpenSavedWallet } from "./walletWizardChoiceViews";
import {
  SetupPreparing,
  WalletSetupProgress,
} from "./walletWizardProgressViews";
import { RestoreBackup, RestoreFromPhrase } from "./walletWizardRestoreViews";
import {
  selectWalletSetupWait,
  selectWalletSetup,
} from "@/state/walletSlice";

export default function WalletSetupWizard({
  shown,
  idle,
}: {
  shown: boolean;
  idle: ReactNode;
}) {
  const request = useBrowserSelector(selectWalletSetup);
  const wait = useBrowserSelector(selectWalletSetupWait);
  const inProgress = wait === "opening";
  const [existingSeedDraft, setExistingSeedDraft] = useState("");
  const [lastRoute, setLastRoute] = useState(() => requestRoute(request));
  const [seenRequest, setSeenRequest] = useState(request);
  const [seenInProgress, setSeenInProgress] = useState(inProgress);
  if (request !== seenRequest || inProgress !== seenInProgress) {
    setSeenRequest(request);
    setSeenInProgress(inProgress);
    if (!shouldRetainExistingSeedDraft(request, inProgress)) {
      setExistingSeedDraft("");
    }
    const route = requestRoute(request);
    if (route != null) setLastRoute(route);
  }

  if (!shown && request?.step.type === "BackupSeed") return null;

  const step =
    request != null ? (
      <WalletSetupStep
        key={request.request_id}
        request={request}
        existingSeedDraft={existingSeedDraft}
        onExistingSeedDraftChange={setExistingSeedDraft}
      />
    ) : wait === "preparing" ? (
      <SetupPreparing step={0} route={null} />
    ) : wait === "generating" ? (
      <SetupPreparing step={1} route={WalletSetupRoute.New} />
    ) : inProgress ? (
      <WalletSetupProgress route={lastRoute ?? WalletSetupRoute.Open} />
    ) : null;

  if (step === null) return idle;

  return (
    <>
      <WalletSetupFailurePane />
      <Paper
        variant="outlined"
        component="section"
        aria-label="Wallet setup"
        data-testid="wallet-setup-widget"
        sx={{
          flex: "1 1 auto",
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          borderRadius: 4,
        }}
      >
        <Box
          sx={{
            flexShrink: 0,
            px: { xs: 2.5, sm: 3.5 },
            py: 1,
            borderBottom: "1px solid",
            borderColor: "divider",
            display: "flex",
            alignItems: "center",
            gap: 1,
          }}
        >
          <AccountBalanceWalletOutlined fontSize="small" color="primary" />
          <Typography variant="body2" fontWeight={700}>
            Wallet setup
          </Typography>
        </Box>
        {step}
      </Paper>
    </>
  );
}

function requestRoute(
  request: WalletSetupRequest | null,
): WalletSetupRoute | null {
  if (request?.step.type === "SeedDetails") return request.step.content.route;
  if (request?.step.type === "BackupSeed") return WalletSetupRoute.New;
  return null;
}

export function shouldRetainExistingSeedDraft(
  request: WalletSetupRequest | null,
  inProgress: boolean,
): boolean {
  if (request == null) {
    return inProgress;
  }

  return (
    request.step.type === "SeedDetails" &&
    request.step.content.route === WalletSetupRoute.Existing
  );
}

export function WalletSetupStep({
  request,
  existingSeedDraft,
  onExistingSeedDraftChange,
}: {
  request: WalletSetupRequest;
  existingSeedDraft: string;
  onExistingSeedDraftChange: (seed: string) => void;
}) {
  const [lastError, submit, pending] = useActionState(
    async (_previous: string | null, send: () => Promise<void>) => {
      try {
        await send();
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    },
    null,
  );
  const submitError = pending ? null : lastError;
  const answer = (response: WalletSetupResponse) =>
    startTransition(() =>
      submit(() => resolveSetup(request.request_id, response)),
    );

  const unavailable = pending || request.answered;
  if (request.step.type === "Introduction") {
    return <SetupPreparing step={0} route={null} />;
  }

  if (request.step.type === "ChooseSeed") {
    return (
      <ChooseSeed
        wallets={request.step.content.wallets}
        pending={unavailable}
        submitError={submitError}
        onAnswer={answer}
      />
    );
  }

  if (
    request.step.type === "SeedDetails" &&
    request.step.content.route === WalletSetupRoute.New
  ) {
    return <SetupPreparing step={1} route={WalletSetupRoute.New} />;
  }

  if (request.step.type === "SeedDetails") {
    if (request.step.content.route === WalletSetupRoute.Backup) {
      return (
        <RestoreBackup
          error={request.step.content.error}
          pending={unavailable}
          submitError={submitError}
          onRestore={(file) =>
            startTransition(() =>
              submit(() => restoreWalletBackup(request.request_id, file)),
            )
          }
          onAnswer={answer}
        />
      );
    }
    if (request.step.content.route === WalletSetupRoute.Open) {
      return (
        <OpenSavedWallet
          wallets={request.step.content.wallets}
          pending={unavailable}
          submitError={submitError}
          onAnswer={answer}
        />
      );
    }
    return (
      <RestoreFromPhrase
        error={request.step.content.error}
        seed={existingSeedDraft}
        pending={unavailable}
        submitError={submitError}
        onSeedChange={onExistingSeedDraftChange}
        onAnswer={answer}
      />
    );
  }

  return (
    <BackupSeed
      key={request.request_id}
      requestId={request.request_id}
      firstWalletSetup={request.step.content.first_wallet_setup}
      pending={unavailable}
      submitError={submitError}
      onAnswer={answer}
    />
  );
}

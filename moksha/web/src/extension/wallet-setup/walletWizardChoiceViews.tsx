import { Box, Button } from "@mui/material";
import { useState } from "react";
import { Jdenticon } from "gui-shared/components";
import type {
  FinishedSwapCount,
  RememberedWallet,
  WalletSetupResponse,
} from "gui-shared/models";
import { WalletSetupRoute } from "gui-shared/models";
import { formatAgo } from "@/shared/lib/formatTime";
import { useNow } from "@/shared/lib/useNow";
import { useBrowserSelector } from "@/state/store";
import { buildChoice } from "./walletSetupAnswers";
import { walletName } from "@/features/wallet/walletNames";
import {
  OptionList,
  OptionRow,
  ROUTES,
  ROUTE_ORDER,
  StepHeading,
  WizardFrame,
} from "./walletWizardFrameViews";
import { selectWallet } from "@/state/walletSlice";

export function ChooseSeed({
  wallets,
  pending,
  submitError,
  onAnswer,
}: {
  wallets: RememberedWallet[];
  pending: boolean;
  submitError: string | null;
  onAnswer: (response: WalletSetupResponse) => void;
}) {
  const walletIsOpen = useBrowserSelector(
    (state) => selectWallet(state) != null,
  );
  const [route, setRoute] = useState(
    wallets.length > 0 ? WalletSetupRoute.Open : WalletSetupRoute.New,
  );
  const detail: Record<WalletSetupRoute, string> = {
    [WalletSetupRoute.New]: "Get a new seed phrase",
    [WalletSetupRoute.Existing]: "Enter your 12 words",
    [WalletSetupRoute.Open]:
      wallets.length === 0
        ? "No wallet saved in this browser"
        : wallets.length === 1
          ? "1 wallet saved in this browser"
          : `${wallets.length} wallets saved in this browser`,
    [WalletSetupRoute.Backup]: walletIsOpen
      ? "Close the wallet in Settings to restore a backup"
      : "Your eigenwallet.zip, with swap data",
  };
  const unavailable: Record<WalletSetupRoute, boolean> = {
    [WalletSetupRoute.New]: false,
    [WalletSetupRoute.Existing]: false,
    [WalletSetupRoute.Open]: wallets.length === 0,
    [WalletSetupRoute.Backup]: walletIsOpen,
  };

  return (
    <WizardFrame
      screenTestId="setup-screen-choices"
      step={0}
      route={route}
      error={submitError}
      main={
        <Button
          variant="contained"
          data-testid="setup-route-continue"
          disabled={pending || unavailable[route]}
          onClick={() => onAnswer({ type: "Route", content: route })}
        >
          Continue
        </Button>
      }
    >
      <StepHeading>How do you want to start?</StepHeading>
      <OptionList
        name="wallet-route"
        value={route}
        onChange={(value) => setRoute(value as WalletSetupRoute)}
      >
        {ROUTE_ORDER.map((option) => {
          const { title, step, testId } = ROUTES[option];
          return (
            <OptionRow
              key={option}
              value={option}
              testId={testId}
              disabled={pending || unavailable[option]}
              media={<step.Icon sx={{ fontSize: 22 }} />}
              title={title}
              detail={detail[option]}
            />
          );
        })}
      </OptionList>
    </WizardFrame>
  );
}

const createdFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function FinishedSwaps({ count }: { count: FinishedSwapCount }) {
  if (count.type === "Unreadable") {
    return <span title={count.content}>Swaps unknown</span>;
  }
  if (count.content === 0) return "No swaps yet";
  return count.content === 1 ? "1 swap" : `${count.content} swaps`;
}

export function OpenSavedWallet({
  wallets,
  pending,
  submitError,
  onAnswer,
  now,
}: {
  wallets: RememberedWallet[];
  pending: boolean;
  submitError: string | null;
  onAnswer: (response: WalletSetupResponse) => void;
  now?: number;
}) {
  const clock = useNow(60_000);
  const [selected, setSelected] = useState(wallets[0]?.id ?? null);
  const choice = buildChoice(WalletSetupRoute.Open, selected, "");

  return (
    <WizardFrame
      screenTestId={`setup-screen-${WalletSetupRoute.Open}`}
      step={1}
      route={WalletSetupRoute.Open}
      error={submitError}
      errorTestId="setup-submit-error"
      onBack={pending ? undefined : () => onAnswer({ type: "Back" })}
      main={
        <Button
          variant="contained"
          data-testid="setup-choose-continue"
          disabled={choice == null || pending}
          onClick={() => choice != null && onAnswer(choice)}
        >
          Open wallet
        </Button>
      }
    >
      <StepHeading>Open a saved wallet</StepHeading>
      <OptionList
        name="saved-wallet"
        value={selected ?? ""}
        onChange={setSelected}
        testId="setup-wallet-list"
      >
        {wallets.map((wallet) => (
          <OptionRow
            key={wallet.id}
            value={wallet.id}
            testId={`setup-wallet-${wallet.id}`}
            disabled={pending}
            media={<Jdenticon value={wallet.id} size={28} />}
            title={walletName(wallet.id)}
            detail={
              <>
                <span title={createdFormat.format(wallet.created_at_ms)}>
                  Created {formatAgo(wallet.created_at_ms, now ?? clock)}
                </span>
                {" · "}
                <FinishedSwaps count={wallet.finished_swaps} />
                {" · "}
                <Box
                  component="span"
                  sx={{ fontFamily: "monospace", fontSize: 12 }}
                >
                  {wallet.id.slice(0, 8)}
                </Box>
              </>
            }
          />
        ))}
      </OptionList>
    </WizardFrame>
  );
}

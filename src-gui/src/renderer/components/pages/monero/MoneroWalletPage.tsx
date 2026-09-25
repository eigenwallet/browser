import { useEffect } from "react";
import { Box } from "@mui/material";
import { ActionableMonospaceTextBox } from "gui-shared/components";
import { useAppSelector } from "gui-shared/store";
import { initializeMoneroWallet } from "renderer/rpc";
import {
  WalletOverview,
  TransactionHistory,
  WalletActionButtons,
} from "./components";
import WalletPageLoadingState from "./components/WalletPageLoadingState";

// Main MoneroWalletPage component
export default function MoneroWalletPage() {
  const { mainAddress, balance, syncProgress, history } = useAppSelector(
    (state) => state.wallet.state,
  );

  useEffect(() => {
    initializeMoneroWallet();
  }, []);

  const isLoading = balance === null;

  if (isLoading) {
    return <WalletPageLoadingState />;
  }

  return (
    <Box
      sx={{
        maxWidth: 800,
        mx: "auto",
        display: "flex",
        flexDirection: "column",
        gap: 2,
        pb: 2,
      }}
    >
      <WalletOverview balance={balance} syncProgress={syncProgress} />
      <ActionableMonospaceTextBox
        content={mainAddress}
        displayCopyIcon={true}
      />
      <WalletActionButtons balance={balance} />
      <TransactionHistory history={history} />
    </Box>
  );
}

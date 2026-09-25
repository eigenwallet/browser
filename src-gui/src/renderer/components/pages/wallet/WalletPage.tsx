import { Box } from "@mui/material";
import { ActionableMonospaceTextBox } from "gui-shared/components";
import { useAppSelector } from "gui-shared/store";
import WalletOverview from "./components/WalletOverview";
import WalletActionButtons from "./components/WalletActionButtons";

export default function WalletPage() {
  const spendableBalance = useAppSelector(
    (state) => state.bitcoinWallet.spendableBalance,
  );
  const bitcoinAddress = useAppSelector((state) => state.bitcoinWallet.address);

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
      <WalletOverview balance={spendableBalance} />
      {bitcoinAddress && (
        <ActionableMonospaceTextBox
          content={bitcoinAddress}
          displayCopyIcon={true}
        />
      )}
      <WalletActionButtons />
    </Box>
  );
}

import RefreshIcon from "@mui/icons-material/Refresh";
import { PromiseInvokeButton } from "gui-shared/components";
import { isContextWithBitcoinWallet } from "gui-shared/models";
import { useIsSyncingBitcoin } from "gui-shared/store";
import { checkBitcoinBalance } from "renderer/rpc";

export default function WalletRefreshButton() {
  const isSyncing = useIsSyncingBitcoin();

  return (
    <PromiseInvokeButton
      endIcon={<RefreshIcon />}
      isIconButton
      isLoadingOverride={isSyncing}
      onInvoke={() => checkBitcoinBalance()}
      displayErrorSnackbar
      size="small"
      contextRequirement={isContextWithBitcoinWallet}
    />
  );
}

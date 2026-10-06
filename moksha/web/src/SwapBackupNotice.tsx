import { useAppDispatch } from "gui-shared/store";
import { swapBackupReminderDismissed } from "./browserSwapsSlice";
import { useBrowserSelector } from "./store";
import { downloadWalletBackup } from "./walletBackup";
import SwapBackupPrompt from "./SwapBackupPrompt";

export default function SwapBackupNotice() {
  const dispatch = useAppDispatch();
  const wallet = useBrowserSelector((state) => state.browserTaker.wallet);
  const network = useBrowserSelector((state) => state.browserTaker.network);
  const visible = useBrowserSelector(
    (state) => state.browserSwaps.backupReminderVisible,
  );

  if (wallet == null || !visible) return null;

  return (
    <SwapBackupPrompt
      onClose={() => dispatch(swapBackupReminderDismissed())}
      onDownload={() => downloadWalletBackup(network, wallet.fingerprint)}
    />
  );
}

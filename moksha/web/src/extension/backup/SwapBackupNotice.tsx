import { useAppDispatch } from "gui-shared/store";
import {
  selectBackupReminderVisible,
  swapBackupReminderDismissed,
} from "@/state/swapCardsSlice";
import { useBrowserSelector } from "@/state/store";
import { downloadWalletBackup } from "./walletBackup";
import SwapBackupPrompt from "./SwapBackupPrompt";
import { selectWallet } from "@/state/walletSlice";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";

export default function SwapBackupNotice() {
  const dispatch = useAppDispatch();
  const wallet = useBrowserSelector(selectWallet);
  const visible = useBrowserSelector(selectBackupReminderVisible);

  if (wallet == null || !visible) return null;

  return (
    <SwapBackupPrompt
      onClose={() => dispatch(swapBackupReminderDismissed())}
      onDownload={() => downloadWalletBackup(BUILD_NETWORK, wallet.fingerprint)}
    />
  );
}

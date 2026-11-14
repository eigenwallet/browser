import { Box, DialogContentText } from "@mui/material";
import { TauriSwapProgressEventContent } from "#models/tauriModelExt.ts";
import { captionLinkSx } from "#renderer/components/other/captionLinkSx.ts";
import { SwapMoneroRecoveryButton } from "#renderer/components/pages/history/table/SwapMoneroRecoveryButton.tsx";
import { useActiveSwapInfo } from "#store/hooks.ts";
import { useConfirmationProgress } from "#renderer/components/other/confirmationProgress.ts";
import MoneroTransactionInfoBox from "../components/MoneroTransactionInfoBox";

export default function WaitingForXmrConfirmationsBeforeRedeemPage({
  xmr_lock_txid,
  xmr_lock_tx_confirmations,
  xmr_lock_tx_target_confirmations,
}: TauriSwapProgressEventContent<"WaitingForXmrConfirmationsBeforeRedeem">) {
  const swap = useActiveSwapInfo();
  const progress = useConfirmationProgress(
    xmr_lock_tx_confirmations,
    xmr_lock_tx_target_confirmations,
  );

  return (
    <Box>
      <DialogContentText color="text.primary">
        We are waiting for the Monero lock transaction to receive enough
        confirmations before we can sweep them to your address.
      </DialogContentText>

      <MoneroTransactionInfoBox
        title="Monero Lock Transaction"
        txId={xmr_lock_txid}
        additionalContent={`Confirmations: ${xmr_lock_tx_confirmations}/${xmr_lock_tx_target_confirmations}`}
        loading
        progress={progress}
      />
      {swap && (
        <SwapMoneroRecoveryButton swap={swap} variant="text" sx={captionLinkSx}>
          Redeem manually
        </SwapMoneroRecoveryButton>
      )}
    </Box>
  );
}

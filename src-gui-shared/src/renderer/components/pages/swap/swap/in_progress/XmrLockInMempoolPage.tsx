import { Box, DialogContentText } from "@mui/material";
import { TauriSwapProgressEventContent } from "#models/tauriModelExt.ts";
import { formatConfirmations } from "#utils/formatUtils.ts";
import { useConfirmationProgress } from "#renderer/components/other/confirmationProgress.ts";
import MoneroTransactionInfoBox from "../components/MoneroTransactionInfoBox";

export default function XmrLockTxInMempoolPage({
  xmr_lock_tx_confirmations,
  xmr_lock_txid,
  xmr_lock_tx_target_confirmations,
}: TauriSwapProgressEventContent<"XmrLockTxInMempool">) {
  const progress = useConfirmationProgress(
    xmr_lock_tx_confirmations ?? null,
    xmr_lock_tx_target_confirmations,
  );

  return (
    <>
      <DialogContentText color="text.primary">
        They have locked the Monero. The swap will proceed once the transaction
        has been fully confirmed.
      </DialogContentText>

      <MoneroTransactionInfoBox
        title="Monero Lock Transaction"
        txId={xmr_lock_txid}
        additionalContent={formatConfirmations(
          xmr_lock_tx_confirmations,
          xmr_lock_tx_target_confirmations,
        )}
        loading
        progress={progress}
      />
    </>
  );
}

import MoneroIcon from "#renderer/components/icons/MoneroIcon.tsx";
import { isTestnet } from "#host/host.ts";
import { getMoneroTxExplorerUrl } from "#utils/conversionUtils.ts";
import TransactionInfoBox, {
  TransactionInfoBoxProps,
} from "./TransactionInfoBox";

export default function MoneroTransactionInfoBox({
  txId,
  ...props
}: Omit<TransactionInfoBoxProps, "icon" | "explorerUrlCreator">) {
  return (
    <TransactionInfoBox
      txId={txId}
      explorerUrlCreator={(txid) => getMoneroTxExplorerUrl(txid, isTestnet())}
      icon={<MoneroIcon />}
      {...props}
    />
  );
}

import type { BitcoinNetwork } from "gui-shared/models";
import { exportWalletBackup } from "@/engine-client/engine";
import { downloadBlob } from "@/shared/lib/downloadBlob";

export async function downloadWalletBackup(
  network: BitcoinNetwork,
  fingerprint: string,
): Promise<void> {
  const file = await exportWalletBackup(network, fingerprint);
  downloadBlob(file, file.name);
}

import type { BitcoinNetwork } from "gui-shared/models";
import { exportWalletBackup } from "@/engine-client/engine";

export async function downloadWalletBackup(
  network: BitcoinNetwork,
  fingerprint: string,
): Promise<void> {
  const { filename, archive } = await exportWalletBackup(network, fingerprint);
  const url = URL.createObjectURL(
    new Blob([new Uint8Array(archive)], { type: "application/zip" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

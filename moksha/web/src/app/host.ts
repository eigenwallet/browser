import type { Host } from "gui-shared/host";
import { writeClipboard } from "@/shared/lib/clipboard";
import { logSource, resolveApproval } from "@/engine-client/engine";
import { observeScrollback } from "@/engine-client/logScrollback";

function notInBrowser(command: string): never {
  throw new Error(
    `The browser taker has no "${command}" command: it runs its swaps in the worker rather than through a backend.`,
  );
}

export const browserHost: Host = {
  isTestnet: () => import.meta.env.VITE_NETWORK !== "mainnet",

  copyToClipboard: writeClipboard,

  openExternalUrl: async (url) => {
    const opened = window.open("", "_blank");
    if (opened == null) {
      throw new Error(`The browser blocked the new tab for ${url}`);
    }
    opened.opener = null;
    opened.location.href = url;
  },

  getVersion: async () => undefined,

  observeLogs: (listener) => observeScrollback(listener, logSource),

  swap: {
    buyXmr: () => notInBrowser("buy_xmr"),

    resolveApproval: async (requestId, accept) => {
      await resolveApproval(requestId, (accept as unknown) === true);
    },

    refreshP2P: () => notInBrowser("refresh_p2p"),
    getMoneroRecoveryKeys: () => notInBrowser("monero_recovery"),
    getLogsOfSwap: () => notInBrowser("get_logs"),
    redactLogs: () => notInBrowser("redact"),
  },
};

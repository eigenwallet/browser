import { getVersion } from "@tauri-apps/api/app";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Host } from "gui-shared/host";
import type { HashedLog } from "gui-shared/store";
import {
  buyXmr,
  getLogsOfSwap,
  getMoneroRecoveryKeys,
  redactLogs,
  refreshP2P,
  resolveApproval,
} from "renderer/rpc";
import { store } from "renderer/store/storeRenderer";
import { isTestnet } from "store/config";

export const tauriHost: Host = {
  isTestnet,

  copyToClipboard: writeText,

  openExternalUrl: openUrl,

  getVersion,

  observeLogs: (listener) => {
    let published: HashedLog[] | null = null;

    const publish = () => {
      const logs = store.getState().logs.state.logs;
      if (logs === published) {
        return;
      }
      published = logs;
      listener({ logs, failure: null });
    };

    publish();
    return store.subscribe(publish);
  },

  swap: {
    buyXmr,
    resolveApproval,
    refreshP2P,
    getMoneroRecoveryKeys,
    getLogsOfSwap,
    redactLogs,
  },
};

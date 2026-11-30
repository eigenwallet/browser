import type { EngineDelegate } from "@/engine-client/engineConnection";
import { setWalletUiForwarding, store } from "@/state/store";
import { extensionApi } from "@/shared/lib/extensionApi";
import {
  backgroundStartupFailure,
  recoverBackground,
} from "@/background/backgroundBootstrap";
import { connectWalletUi } from "./walletUiClient";

export function connectWalletTab(): EngineDelegate {
  const client = connectWalletUi({
    runtime: extensionApi().runtime,
    dispatch: store.dispatch,
    reload: () => location.reload(),
    startupFailure: () => backgroundStartupFailure(),
  });
  setWalletUiForwarding(client);
  return {
    kind: "delegate",
    call: client.call,
    restartOwner: client.reloadOwner,
    async reloadEngine() {
      if (client.connectionLost()) {
        await recoverBackground(() => location.reload());
        return;
      }
      await client.reloadOwner("reloadEngine");
    },
    observeLogs: client.observeLogs,
  };
}

import { startApplication } from "@/app/main";
import { forwardUiJsLogs, installJsLogCapture } from "@/engine-client/jsLog";
import { expectWalletUiForwarding } from "@/state/store";

export function start(): Promise<void> {
  installJsLogCapture("ui", forwardUiJsLogs);
  expectWalletUiForwarding();
  return startApplication(async () => {
    const [{ installEngineConnection }, { connectWalletUiEngine }] =
      await Promise.all([
        import("@/engine-client/engine"),
        import("./engineConnection"),
      ]);
    installEngineConnection(connectWalletUiEngine());
  });
}

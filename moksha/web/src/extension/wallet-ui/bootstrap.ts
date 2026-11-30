import { startApplication } from "@/app/main";
import { expectWalletUiForwarding } from "@/state/store";

export function start(): Promise<void> {
  expectWalletUiForwarding();
  return startApplication(async () => {
    const [{ installEngineConnection }, { connectWalletTab }] =
      await Promise.all([
        import("@/engine-client/engine"),
        import("./engineConnection"),
      ]);
    installEngineConnection(connectWalletTab());
  });
}

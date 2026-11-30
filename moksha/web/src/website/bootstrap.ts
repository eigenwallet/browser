import localStorage from "redux-persist/lib/storage";
import { startApplication } from "@/app/main";
import { persistSettings, store } from "@/state/store";

export function start(): Promise<void> {
  void persistSettings(localStorage);
  return startApplication(async () => {
    const [{ installEngineConnection }, { ExtensionTransport }] =
      await Promise.all([
        import("@/engine-client/engine"),
        import("./engineConnection"),
      ]);
    installEngineConnection(new ExtensionTransport(store.dispatch));
  });
}

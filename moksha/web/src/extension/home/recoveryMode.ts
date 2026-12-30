import { extensionApi } from "@/shared/lib/extensionApi";

const RECOVERY_STARTUP_KEY = "moksha-recovery-startup";

export async function requestRecovery(): Promise<void> {
  if (import.meta.env.VITE_EXTENSION_BROWSER === "chrome") {
    sessionStorage.setItem(RECOVERY_STARTUP_KEY, "1");
    return;
  }
  await extensionApi().storage.session.set({ [RECOVERY_STARTUP_KEY]: true });
}

export async function consumeRecoveryRequest(): Promise<boolean> {
  if (import.meta.env.VITE_EXTENSION_BROWSER === "chrome") {
    if (sessionStorage.getItem(RECOVERY_STARTUP_KEY) !== "1") return false;
    sessionStorage.removeItem(RECOVERY_STARTUP_KEY);
    return true;
  }
  const session = extensionApi().storage.session;
  const stored = await session.get(RECOVERY_STARTUP_KEY);
  if (stored[RECOVERY_STARTUP_KEY] !== true) return false;
  await session.remove(RECOVERY_STARTUP_KEY);
  return true;
}

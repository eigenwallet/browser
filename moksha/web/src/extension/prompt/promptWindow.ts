import { extensionApi } from "@/shared/lib/extensionApi";
import { PROMPT_IDLE, PROMPT_SHOWN } from "@/extension/platform/walletTab";

export const PROMPT_WINDOW =
  import.meta.env.VITE_FIREFOX_EXTENSION === true &&
  location.search === "?prompt";

export function closeIdlePrompt(): Promise<unknown> {
  return extensionApi().runtime.sendMessage({ type: PROMPT_IDLE });
}

export function reportShownSteps(ids: string[]): Promise<unknown> {
  return extensionApi().runtime.sendMessage({ type: PROMPT_SHOWN, ids });
}

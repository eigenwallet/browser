import { extensionApi } from "@/shared/lib/extensionApi";
import { PROMPT_IDLE, PROMPT_SHOWN } from "@/extension/platform/walletTab";

export const PROMPT_WINDOW = location.search === "?prompt";

export async function closeIdlePrompt() {
  const { runtime, tabs } = extensionApi();
  const tabId = await runtime.sendMessage({ type: PROMPT_IDLE });
  if (tabId === null) return { closed: false };
  if (typeof tabId !== "number" || !Number.isInteger(tabId) || tabId < 0)
    throw new Error("Missing prompt tab ID");
  await tabs.remove(tabId);
  return { closed: true };
}

export function reportShownSteps(ids: string[]): Promise<unknown> {
  return extensionApi().runtime.sendMessage({ type: PROMPT_SHOWN, ids });
}

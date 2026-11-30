import type { AppPage } from "@/app/BrowserAppShell";
import { extensionApi, type ExtensionPort } from "@/shared/lib/extensionApi";

export const PROMPT_PAGE = "index.html?prompt";
export const PROMPT_IDLE = "moksha-prompt-idle";
export const PROMPT_SHOWN = "moksha-prompt-shown";

export function fromWalletTab(
  sender: ExtensionPort["sender"],
  api: { runtime: { id: string; getURL(path: string): string } },
) {
  const wallet = api.runtime.getURL("index.html");
  const page = sender?.url?.split("#")[0];
  return (
    sender?.id === api.runtime.id &&
    (page === wallet || page === api.runtime.getURL(PROMPT_PAGE)) &&
    sender.tab?.id !== undefined &&
    sender.frameId === 0
  );
}

async function openWalletTab(focus: boolean) {
  const { runtime, tabs } = extensionApi();
  const url = runtime.getURL("index.html");
  const [tab] = await tabs.query({ url });
  if (tab !== undefined) return tab;
  return tabs.create({ url, active: focus });
}

let opening: ReturnType<typeof openWalletTab> | null = null;
export async function openMoksha(focus = true, page?: AppPage) {
  if (opening === null)
    opening = openWalletTab(focus).finally(() => {
      opening = null;
    });
  const tab = await opening;
  const { runtime, tabs, windows } = extensionApi();
  if (page !== undefined)
    await tabs.update(tab.id, {
      url: `${runtime.getURL("index.html")}#${page}`,
    });
  if (focus) {
    await tabs.update(tab.id, { active: true });
    await windows.update(tab.windowId, { focused: true });
  }
  return tab;
}

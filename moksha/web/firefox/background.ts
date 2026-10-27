import { installSiteAccess, type SiteAccessConfig } from "./site-access";

async function openWalletTab(focus: boolean): Promise<ExtensionTab> {
  const url = browser.runtime.getURL("index.html");
  const [tab] = await browser.tabs.query({ url });
  if (tab !== undefined) return tab;
  return browser.tabs.create({ url, active: focus });
}

let opening: Promise<ExtensionTab> | null = null;
export async function openMoksha(focus = true): Promise<ExtensionTab> {
  if (opening === null)
    opening = openWalletTab(focus).finally(() => {
      opening = null;
    });
  const tab = await opening;
  if (focus) {
    await browser.tabs.update(tab.id, { active: true });
    await browser.windows.update(tab.windowId, { focused: true });
  }
  return tab;
}

async function attachExistingPages(siteMatches: string[]) {
  const tabs = await browser.tabs.query({ url: siteMatches });
  for (const tab of tabs) {
    try {
      await browser.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [0] },
        files: ["content.js"],
      });
    } catch (error) {
      console.warn(
        "Could not attach the wallet bridge to an existing page",
        error,
      );
    }
  }
}

export function installBackground({
  standardOrigins,
  defaultSites,
  network,
  development,
  siteMatches,
  websites,
}: Omit<SiteAccessConfig, "openWallet"> & { siteMatches: string[] }) {
  installSiteAccess({
    standardOrigins,
    defaultSites,
    network,
    development,
    openWallet: openMoksha,
    websites,
  });
  browser.browserAction.onClicked.addListener(() => {
    void openMoksha().catch(console.error);
  });
  void attachExistingPages(siteMatches).catch(console.error);
}

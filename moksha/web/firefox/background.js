import { installStorageHost, findWalletTab, OPENING_KEY } from "./storage.js";
import { installSiteAccess } from "./site-access.js";
import {
  standardOrigins,
  defaultSites,
  network,
  development,
  siteMatches,
} from "./site-config.js";
installStorageHost();
installSiteAccess({
  standardOrigins,
  defaultSites,
  network,
  development,
  openWallet: openMoksha,
});
async function openWalletTab(focus) {
  const url = browser.runtime.getURL("index.html");
  const tab = await findWalletTab();
  if (tab === undefined) {
    const created = await browser.tabs.create({ url, active: focus });
    await browser.storage.session.set({ [OPENING_KEY]: created.id });
    return created;
  }
  return tab;
}

let opening = null;
export async function openMoksha(focus = true) {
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
browser.action.onClicked.addListener(() => {
  void openMoksha().catch(console.error);
});

async function attachExistingPages() {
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
browser.runtime.onInstalled.addListener(() => void attachExistingPages());
browser.runtime.onStartup.addListener(() => void attachExistingPages());

void attachExistingPages().catch(console.error);

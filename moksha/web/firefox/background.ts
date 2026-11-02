import { openMoksha, PROMPT_PAGE } from "../src/walletTab";
import { installSiteAccess, type SiteAccessConfig } from "./site-access";

export { openMoksha };

const PROMPT_WIDTH = 420;
const PROMPT_HEIGHT = 760;
let promptWindow: number | null = null;
let openingPrompt: Promise<void> | null = null;

async function promptPosition() {
  const { left, top, width } = await browser.windows.getLastFocused({
    windowTypes: ["normal"],
  });
  if (left === undefined || top === undefined || width === undefined)
    throw new Error("Firefox did not report the browser window's position");
  return { left: left + width - PROMPT_WIDTH, top };
}

async function raisePrompt(id: number) {
  const { focused } = await browser.windows.get(id);
  if (focused) return;
  await browser.windows.update(id, { state: "minimized" });
  await browser.windows.update(id, { state: "normal", focused: true });
}

async function showPrompt() {
  if (promptWindow !== null) {
    await raisePrompt(promptWindow);
    return;
  }
  const position = await promptPosition();
  const { id } = await browser.windows.create({
    url: browser.runtime.getURL(PROMPT_PAGE),
    type: "popup",
    width: PROMPT_WIDTH,
    height: PROMPT_HEIGHT,
    ...position,
    incognito: false,
  });
  if (id === undefined) throw new Error("Firefox opened a popup without an id");
  promptWindow = id;
  await browser.windows.update(id, position);
}
export function openPrompt(): Promise<void> {
  openingPrompt ??= showPrompt().finally(() => {
    openingPrompt = null;
  });
  return openingPrompt;
}

let promptPending = () => false;
export function setPromptPending(pending: () => boolean) {
  promptPending = pending;
}

const openFromSite = () => (promptPending() ? openPrompt() : openMoksha());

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
    openWallet: openFromSite,
    websites,
  });
  browser.windows.onRemoved.addListener((windowId) => {
    if (windowId === promptWindow) promptWindow = null;
  });
  browser.browserAction.onClicked.addListener(() => {
    void openMoksha().catch(console.error);
  });
  void attachExistingPages(siteMatches).catch(console.error);
}

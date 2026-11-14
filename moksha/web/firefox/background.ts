import {
  openMoksha,
  PROMPT_IDLE,
  PROMPT_PAGE,
  PROMPT_SHOWN,
} from "../src/walletTab";
import { installSiteAccess, type SiteAccessConfig } from "./site-access";

export { openMoksha };

const PROMPT_WIDTH = 420;
const PROMPT_HEIGHT = 760;
const PROMPT_SHOWN_LIMIT = 64;
let promptWindow: {
  id: number;
  shown: Set<string>;
} | null = null;
let openingPrompt: Promise<void> | null = null;

async function promptCorner() {
  const { left, top, width } = await browser.windows.getLastFocused({
    windowTypes: ["normal"],
  });
  if (left === undefined || top === undefined || width === undefined)
    throw new Error("Firefox did not report the browser window's position");
  return { right: left + width, top };
}

async function raisePrompt(id: number) {
  const { focused } = await browser.windows.get(id);
  if (focused) return;
  await browser.windows.update(id, { state: "minimized" });
  await browser.windows.update(id, { state: "normal", focused: true });
}

async function showPrompt() {
  if (promptWindow !== null) {
    await raisePrompt(promptWindow.id);
    return;
  }
  const { right, top } = await promptCorner();
  const { id, width } = await browser.windows.create({
    url: browser.runtime.getURL(PROMPT_PAGE),
    type: "popup",
    width: PROMPT_WIDTH,
    height: PROMPT_HEIGHT,
    left: right - PROMPT_WIDTH,
    top,
    incognito: false,
  });
  if (id === undefined) throw new Error("Firefox opened a popup without an id");
  if (width === undefined)
    throw new Error("Firefox opened a popup without a width");
  promptWindow = { id, shown: new Set() };
  await browser.windows.update(id, { left: right - width, top });
}
export function openPrompt(): Promise<void> {
  openingPrompt ??= showPrompt().finally(() => {
    openingPrompt = null;
  });
  return openingPrompt;
}

interface PromptQuestions {
  pending(): boolean;
  waiting(): string[];
  cancel(shown: ReadonlySet<string>): Promise<void>;
}
let questions: PromptQuestions | null = null;
export function setPromptQuestions(engine: PromptQuestions) {
  questions = engine;
}

function openFromSite({ granted }: { granted: boolean }) {
  if (!granted) return openMoksha(true, "settings");
  return questions?.pending() === true ? openPrompt() : openMoksha();
}

async function promptClosed(windowId: number) {
  if (windowId !== promptWindow?.id) return;
  const { shown } = promptWindow;
  promptWindow = null;
  if (questions === null)
    throw new Error("The prompt window closed before the engine loaded");
  const engine = questions;
  const results = [
    ...(await Promise.allSettled([engine.cancel(shown)])),
    ...(await Promise.allSettled([reopenForUnshown(engine, shown)])),
  ];
  const failures = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  if (failures.length > 0)
    throw new AggregateError(failures, "The closed prompt did not end cleanly");
}

async function reopenForUnshown(
  engine: PromptQuestions,
  shown: ReadonlySet<string>,
) {
  if (!engine.waiting().some((id) => !shown.has(id))) return;
  if (openingPrompt !== null) await Promise.allSettled([openingPrompt]);
  await openPrompt();
}

function promptSender(sender: ExtensionSender): ExtensionTab {
  if (
    sender.id !== browser.runtime.id ||
    sender.url !== browser.runtime.getURL(PROMPT_PAGE) ||
    sender.frameId !== 0 ||
    sender.tab === undefined
  )
    throw new Error("Only the prompt window can send this message");
  return sender.tab;
}

async function promptShown(ids: unknown, sender: ExtensionSender) {
  const { windowId } = promptSender(sender);
  if (
    !Array.isArray(ids) ||
    ids.length > PROMPT_SHOWN_LIMIT ||
    !ids.every((id) => typeof id === "string" && id.length <= 100)
  )
    throw new Error("Invalid list of shown prompt steps");
  if (windowId !== promptWindow?.id) return { tracked: false };
  for (const id of ids as string[]) promptWindow.shown.add(id);
  return { tracked: true };
}

async function closeIdlePrompt(sender: ExtensionSender) {
  const { windowId } = promptSender(sender);
  if (questions === null)
    throw new Error("The wallet engine has not loaded yet");
  if (questions.pending()) return { closed: false };
  if (windowId === promptWindow?.id) promptWindow = null;
  await browser.windows.remove(windowId);
  return { closed: true };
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
    openWallet: openFromSite,
    websites,
  });
  browser.windows.onRemoved.addListener((windowId) => {
    void promptClosed(windowId).catch((error: unknown) => {
      console.error(
        "Could not cancel the questions of the closed prompt",
        error,
      );
    });
  });
  browser.runtime.onMessage.addListener((message, sender) => {
    if (message?.type === PROMPT_IDLE) return closeIdlePrompt(sender);
    if (message?.type === PROMPT_SHOWN) return promptShown(message.ids, sender);
    return undefined;
  });
  browser.browserAction.onClicked.addListener(() => {
    void openMoksha().catch(console.error);
  });
  void attachExistingPages(siteMatches).catch(console.error);
}

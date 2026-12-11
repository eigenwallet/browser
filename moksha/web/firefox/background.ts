import {
  OPEN_EXTENSION_TAB,
  openMoksha,
  openMokshaSwaps,
  PROMPT_IDLE,
  PROMPT_PAGE,
  PROMPT_SHOWN,
} from "../src/extension/platform/walletTab";
import type { VerifyPopup, WidgetVerification } from "../src/widgetHost";
import { VERIFY_GREEN } from "../src/widgetProtocol";
import {
  installSiteAccess,
  siteOrigin,
  type SiteAccessConfig,
} from "./site-access";
import { siteAllowed } from "./site-policy";

export { openMoksha, openMokshaSwaps };

const PROMPT_WIDTH = 420;
const PROMPT_HEIGHT = 760;
const VERIFY_PAGE = "verify-widget.html";
const VERIFY_WIDTH = 400;
const VERIFY_HEIGHT = 740;
const VERIFY_BADGE_MS = 5_000;
const PROMPT_SHOWN_LIMIT = 64;
let promptWindow: {
  id: number;
  shown: Set<string>;
} | null = null;
let openingPrompt: Promise<void> | null = null;
type VerifyInfo = WidgetVerification & { wallet: string | null };
interface VerifyRequest {
  url: string;
  info: VerifyInfo;
  popup: VerifyPopup;
  id: number | null;
}
let verifyWindow: VerifyRequest | null = null;
let verifyRequests = 0;
let openingVerify: Promise<unknown> = Promise.resolve();
let verifyBadgeTimer: ReturnType<typeof setTimeout> | null = null;

async function promptCorner() {
  const { left, top, width } = await browser.windows.getLastFocused({
    windowTypes: ["normal"],
  });
  if (left === undefined || top === undefined || width === undefined)
    throw new Error("Firefox did not report the browser window's position");
  return { right: left + width, top };
}

async function windowOpen(id: number) {
  try {
    await browser.windows.get(id);
    return true;
  } catch (error) {
    if (isWindowGone(error, id)) return false;
    throw error;
  }
}

async function raisePrompt(id: number) {
  try {
    const { focused } = await browser.windows.get(id);
    if (focused) return;
    await browser.windows.update(id, { state: "minimized" });
    await browser.windows.update(id, { state: "normal", focused: true });
  } catch (error) {
    if (await windowOpen(id)) throw error;
  }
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

function verifyWindowGone() {
  if (verifyWindow === null) return;
  const { popup } = verifyWindow;
  verifyWindow = null;
  popup.closed();
}

function isWindowGone(error: unknown, id: number) {
  return error instanceof Error && error.message === `Invalid window ID: ${id}`;
}

export function openVerifyWidget(
  info: VerifyInfo,
  privateWindow: boolean,
  popup: VerifyPopup,
): Promise<void> {
  if (verifyBadgeTimer !== null) clearTimeout(verifyBadgeTimer);
  void browser.browserAction.setBadgeBackgroundColor?.({
    color: VERIFY_GREEN,
  });
  void browser.browserAction.setBadgeTextColor?.({ color: "#ffffff" });
  void browser.browserAction.setBadgeText?.({ text: "✓" });
  verifyBadgeTimer = setTimeout(() => {
    verifyBadgeTimer = null;
    void browser.browserAction.setBadgeText?.({ text: "" });
  }, VERIFY_BADGE_MS);

  const opening = Promise.allSettled([openingVerify]).then(() =>
    showVerify(info, privateWindow, popup),
  );
  openingVerify = opening;
  return opening;
}

async function createVerifyWindow(url: string, privateWindow: boolean) {
  const { right, top } = await promptCorner();
  const { id, width } = await browser.windows.create({
    url,
    type: "popup",
    width: VERIFY_WIDTH,
    height: VERIFY_HEIGHT,
    left: right - VERIFY_WIDTH,
    top,
    incognito: privateWindow,
  });
  if (id === undefined) throw new Error("Firefox opened a popup without an id");
  return { id, width, right, top };
}

async function removeVerifyWindow(id: number) {
  try {
    await browser.windows.remove(id);
  } catch (error) {
    if (!isWindowGone(error, id)) throw error;
  }
  if (verifyWindow?.id === id) verifyWindowGone();
}

async function showVerify(
  info: VerifyInfo,
  privateWindow: boolean,
  popup: VerifyPopup,
) {
  if (verifyWindow !== null) {
    const { id } = verifyWindow;
    if (id === null) throw new Error("The verification popup has no window");
    await removeVerifyWindow(id);
  }
  verifyRequests += 1;
  const request: VerifyRequest = {
    url: `${browser.runtime.getURL(VERIFY_PAGE)}?${verifyRequests}`,
    info,
    popup,
    id: null,
  };
  verifyWindow = request;
  const { id, width, right, top } = await createVerifyWindow(
    request.url,
    privateWindow,
  ).catch((error: unknown) => {
    verifyWindow = null;
    throw error;
  });
  request.id = id;
  if (verifyWindow === request) popup.opened();
  try {
    if (width === undefined)
      throw new Error("Firefox opened a popup without a width");
    await browser.windows.update(id, { left: right - width, top });
  } catch (error) {
    if (isWindowGone(error, id)) {
      if (verifyWindow === request) verifyWindowGone();
      return;
    }
    await removeVerifyWindow(id).catch((removal: unknown) => {
      throw new AggregateError(
        [error, removal],
        "The verification popup did not open right and stays open",
      );
    });
    throw error;
  }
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

export interface BackgroundConfig extends SiteAccessConfig {
  installOrigins: string[];
}

export function installBackground({
  standardOrigins,
  defaultOrigins,
  installOrigins,
  network,
  development,
  grantLoopback,
  widgets,
  reportFailure,
}: BackgroundConfig) {
  async function openFromInstallPage(sender: ExtensionSender) {
    const origin = siteOrigin(sender, browser.runtime.id);
    if (!siteAllowed(origin, installOrigins, development && !grantLoopback))
      throw new Error("Only an install page can open the extension tab");
    await openMoksha();
    return { ok: true };
  }
  installSiteAccess({
    standardOrigins,
    defaultOrigins,
    network,
    development,
    grantLoopback,
    widgets,
    reportFailure,
  });
  browser.windows.onRemoved.addListener((windowId) => {
    if (windowId === verifyWindow?.id) verifyWindowGone();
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
    if (message?.type === OPEN_EXTENSION_TAB)
      return openFromInstallPage(sender);
    if (
      message?.type === "moksha-verify-info" &&
      verifyWindow !== null &&
      sender.id === browser.runtime.id &&
      sender.url === verifyWindow.url &&
      sender.frameId === 0
    ) {
      return Promise.resolve(verifyWindow.info);
    }
    return undefined;
  });
  browser.browserAction.onClicked.addListener(() => {
    void openMoksha().catch(console.error);
  });
}

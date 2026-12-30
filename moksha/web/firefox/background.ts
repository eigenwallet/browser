import {
  OPEN_EXTENSION_TAB,
  openMoksha,
  openMokshaSwaps,
  PROMPT_IDLE,
  PROMPT_PAGE,
  PROMPT_SHOWN,
} from "../src/extension/platform/walletTab";
import { BROWSER_NAME } from "../src/shared/lib/browserName";
import type { VerifyPopup, WidgetVerification } from "../src/widgetHost";
import { FAILED_RED, VERIFY_GREEN } from "../src/widgetProtocol";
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
let lastClosedPromptId: number | null = null;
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
    throw new Error(`${BROWSER_NAME} did not report the browser window's position`);
  return { left, right: left + width, top };
}

function outsideScreen(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message ===
      "Invalid value for bounds. Bounds must be at least 50% within visible screen space."
  );
}

async function createPopup(options: Parameters<typeof browser.windows.create>[0]) {
  try {
    return await browser.windows.create(options);
  } catch (error) {
    if (!outsideScreen(error)) throw error;
    const { url, type, width, height, incognito } = options;
    return browser.windows.create({ url, type, width, height, incognito });
  }
}

async function alignPopup(
  id: number,
  width: number,
  requestedWidth: number,
  parent: Awaited<ReturnType<typeof promptCorner>>,
) {
  if (BROWSER_NAME === "Chrome") {
    width = (await browser.windows.get(id)).width ?? width;
    if (width === requestedWidth) return;
  }
  const vertical = BROWSER_NAME === "Chrome" ? {} : { top: parent.top };
  try {
    await browser.windows.update(id, { left: parent.right - width, ...vertical });
  } catch (error) {
    if (!outsideScreen(error)) throw error;
    try {
      await browser.windows.update(id, { left: parent.left, ...vertical });
    } catch (retry) {
      if (!outsideScreen(retry)) throw retry;
    }
  }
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
    handlePromptClose(id);
  }
}

async function showPrompt() {
  if (promptWindow !== null) {
    await raisePrompt(promptWindow.id);
    return;
  }
  const parent = await promptCorner();
  const { id, width } = await createPopup({
    url: browser.runtime.getURL(PROMPT_PAGE),
    type: "popup",
    width: PROMPT_WIDTH,
    height: PROMPT_HEIGHT,
    left: parent.right - PROMPT_WIDTH,
    top: parent.top,
    incognito: false,
  });
  if (id === undefined) throw new Error(`${BROWSER_NAME} opened a popup without an id`);
  if (width === undefined)
    throw new Error(`${BROWSER_NAME} opened a popup without a width`);
  promptWindow = { id, shown: new Set() };
  try {
    await alignPopup(id, width, PROMPT_WIDTH, parent);
  } catch (error) {
    if (!isWindowGone(error, id) && (await windowOpen(id))) throw error;
    handlePromptClose(id);
  }
}
export function openPrompt(): Promise<void> {
  if (openingPrompt !== null) return openingPrompt;
  const opening = Promise.resolve()
    .then(showPrompt)
    .finally(() => {
      if (openingPrompt === opening) openingPrompt = null;
    });
  openingPrompt = opening;
  return opening;
}

function verifyWindowGone() {
  if (verifyWindow === null) return;
  const { popup } = verifyWindow;
  verifyWindow = null;
  popup.closed();
}

function isWindowGone(error: unknown, id: number) {
  if (!(error instanceof Error)) return false;
  return (
    error.message === `Invalid window ID: ${id}` ||
    error.message === `No window with id: ${id}.`
  );
}


export function showStartupFailure(): void {
  const button = browser.browserAction as
    | ExtensionBrowser["browserAction"]
    | undefined;
  if (button === undefined) return;
  const ignore = () => undefined;
  void button.setBadgeBackgroundColor?.({ color: FAILED_RED }).catch(ignore);
  void button.setBadgeTextColor?.({ color: "#ffffff" }).catch(ignore);
  void button.setBadgeText?.({ text: "!" }).catch(ignore);
}

export function clearStartupFailure(): void {
  const button = browser.browserAction as
    | ExtensionBrowser["browserAction"]
    | undefined;
  void button?.setBadgeText?.({ text: "" }).catch(() => undefined);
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
  const parent = await promptCorner();
  const { id, width } = await createPopup({
    url,
    type: "popup",
    width: VERIFY_WIDTH,
    height: VERIFY_HEIGHT,
    left: parent.right - VERIFY_WIDTH,
    top: parent.top,
    incognito: privateWindow && BROWSER_NAME !== "Chrome",
  });
  if (id === undefined) throw new Error(`${BROWSER_NAME} opened a popup without an id`);
  return { id, width, parent };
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
  const { id, width, parent } = await createVerifyWindow(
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
      throw new Error(`${BROWSER_NAME} opened a popup without a width`);
    await alignPopup(id, width, VERIFY_WIDTH, parent);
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

function handlePromptClose(windowId: number) {
  void promptClosed(windowId).catch((error: unknown) => {
    console.error("Could not cancel the questions of the closed prompt", error);
  });
}

async function promptClosed(windowId: number) {
  if (windowId !== promptWindow?.id) return;
  lastClosedPromptId = windowId;
  const { shown } = promptWindow;
  const closedOpening = openingPrompt;
  openingPrompt = null;
  promptWindow = null;
  if (questions === null)
    throw new Error("The prompt window closed before the engine loaded");
  const engine = questions;
  const results = await Promise.allSettled([engine.cancel(shown)]);
  if (closedOpening !== null) await Promise.allSettled([closedOpening]);
  if (lastClosedPromptId === windowId)
    results.push(...(await Promise.allSettled([reopenForUnshown(engine, shown)])));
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
  if (promptWindow !== null || openingPrompt !== null) return;
  if (!engine.waiting().some((id) => !shown.has(id))) return;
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

async function idlePromptTab(sender: ExtensionSender) {
  const { id, windowId } = promptSender(sender);
  if (questions === null)
    throw new Error("The wallet engine has not loaded yet");
  if (openingPrompt !== null) await Promise.allSettled([openingPrompt]);
  if (questions.pending()) return null;
  if (windowId === promptWindow?.id) promptWindow = null;
  return id;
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
    handlePromptClose(windowId);
  });
  browser.runtime.onMessage.addListener((message, sender) => {
    if (message?.type === PROMPT_IDLE) return idlePromptTab(sender);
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

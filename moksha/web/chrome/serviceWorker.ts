import { FAILED_RED, WIDGET_PAGE, WIDGET_REGISTER } from "../src/widgetProtocol";
import { fromWalletUi } from "../src/extension/platform/walletTab";
import {
  ENSURE_OFFSCREEN,
  OFFSCREEN_ALARM,
  OFFSCREEN_CHECK,
  OFFSCREEN_PAGE,
  OFFSCREEN_FAILED,
  OFFSCREEN_IDLE,
  OFFSCREEN_PING,
  UPDATE_WAITING_KEY,
  PING_TIMEOUT_MS,
  WALLET_READY_WAIT_MS,
  PLATFORM_CALLS,
  PLATFORM_EVENT,
  PLATFORM_CALL,
  errorText,
  extensionUrl,
  type PlatformCall,
  type PlatformEvent,
  type PlatformRequest,
} from "./protocol";

const CALLS: ReadonlySet<string> = new Set<PlatformCall>(PLATFORM_CALLS);

let creating: Promise<void> | null = null;

async function offscreenContext(): Promise<chrome.runtime.ExtensionContext | undefined> {
  const [context] = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_PAGE)],
  });
  return context;
}

async function walletAnswers(): Promise<boolean> {
  try {
    const answer = await Promise.race([
      chrome.runtime.sendMessage({ type: OFFSCREEN_PING }),
      new Promise((resolve) => setTimeout(resolve, PING_TIMEOUT_MS)),
    ]);
    return (answer as { ready?: boolean } | undefined)?.ready === true;
  } catch {
    return false;
  }
}

async function createOffscreen(): Promise<void> {
  try {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_PAGE,
      reasons: ["WORKERS"],
      justification:
        "Runs the wallet's WebAssembly swap engine so a swap continues with every extension tab closed.",
    });
  } catch (error) {
    if (!/single offscreen document/i.test(errorText(error))) throw error;
  }
}

function ensureOffscreen(): Promise<void> {
  creating ??= offscreenContext()
    .then((context) => {
      if (!context) return createOffscreen();
    })
    .finally(() => {
      creating = null;
    });
  return creating;
}

function startWallet(): Promise<void> {
  return ensureOffscreen().catch((error: unknown) => {
    console.error("The wallet could not be started", error);
  });
}

async function isOffscreen(
  sender: chrome.runtime.MessageSender,
): Promise<boolean> {
  if (sender.id !== chrome.runtime.id) return false;
  if (sender.tab !== undefined || sender.frameId !== undefined) return false;
  if (sender.url !== chrome.runtime.getURL(OFFSCREEN_PAGE)) return false;
  return (await offscreenContext()) !== undefined;
}

async function makeCall(call: PlatformCall, args: unknown[]): Promise<unknown> {
  const parts = call.split(".");
  const method = parts.pop() as string;
  let namespace: Record<string, unknown> = chrome as unknown as Record<
    string,
    unknown
  >;
  for (const part of parts)
    namespace = namespace[part] as Record<string, unknown>;
  const target = namespace[method] as
    | ((...values: unknown[]) => unknown)
    | undefined;
  if (typeof target !== "function")
    throw new Error(`Chrome has no ${call} in this version`);
  return await target.apply(namespace, args);
}

let sequence = 0;
let confirmedAt = 0;

function fromSite(sender: chrome.runtime.MessageSender): boolean {
  return (
    sender.id === chrome.runtime.id &&
    sender.tab?.id !== undefined &&
    sender.frameId === 0 &&
    sender.url !== undefined &&
    (sender.url.startsWith("https://") || sender.url.startsWith("http://"))
  );
}

chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
  const asked = message as { type?: string } | undefined;
  if (asked?.type === WIDGET_REGISTER) {
    if (fromSite(sender)) void startWallet();
    return undefined;
  }
  if (asked?.type === ENSURE_OFFSCREEN) {
    const widget =
      sender.id === chrome.runtime.id &&
      sender.url?.split("#", 1)[0] === extensionUrl(WIDGET_PAGE) &&
      sender.tab?.id !== undefined &&
      sender.frameId !== undefined &&
      sender.frameId > 0;
    if (!widget && !fromSite(sender) && !fromWalletUi(sender, chrome))
      return undefined;
    void startWallet();
    respond(null);
    return undefined;
  }
  if (asked?.type === PLATFORM_CALL) {
    const receivedAt = ++sequence;
    const request = message as PlatformRequest;
    void (async () => {
      try {
        if (!(await isOffscreen(sender)))
          throw new Error("Only the offscreen document may make platform calls");
        if (receivedAt < confirmedAt)
          throw new Error("The offscreen document was replaced before the call");
        if (!CALLS.has(request.call))
          throw new Error(`${request.call} is not a proxied call`);
        respond({ value: await makeCall(request.call, request.args ?? []) });
      } catch (error) {
        respond({ error: errorText(error) });
      }
    })();
    return true;
  }
  if (asked?.type === OFFSCREEN_FAILED) {
    void isOffscreen(sender).then((offscreen) => {
      if (!offscreen) return;
      void chrome.action.setBadgeBackgroundColor({ color: FAILED_RED });
      void chrome.action.setBadgeText({ text: "!" });
    });
    return undefined;
  }
  if (asked?.type !== OFFSCREEN_CHECK) return undefined;
  const receivedAt = ++sequence;
  void isOffscreen(sender).then(
    (offscreen) => {
      if (offscreen) confirmedAt = Math.max(confirmedAt, receivedAt);
      respond({ offscreen });
    },
    (error: unknown) => {
      console.error("The offscreen check failed", error);
      respond({ offscreen: false, retry: true });
    },
  );
  return true;
});

function forward(event: PlatformEvent, args: unknown[]): void {
  void (async () => {
    if ((await offscreenContext()) === undefined) return;
    await chrome.runtime.sendMessage({
      type: PLATFORM_EVENT,
      event,
      args,
    } satisfies { type: string; event: PlatformEvent; args: unknown[] });
  })().catch(() => {
  });
}

chrome.tabs.onUpdated.addListener((tabId, change) =>
  forward("tabs.onUpdated", [tabId, change]),
);
chrome.tabs.onRemoved.addListener((tabId) =>
  forward("tabs.onRemoved", [tabId]),
);
chrome.windows.onRemoved.addListener((windowId) =>
  forward("windows.onRemoved", [windowId]),
);
chrome.permissions.onRemoved.addListener((permissions) =>
  forward("permissions.onRemoved", [permissions]),
);
chrome.action.onClicked.addListener(() => void openWallet());

async function openWallet(): Promise<void> {
  await startWallet();
  const deadline = Date.now() + WALLET_READY_WAIT_MS;
  while (!(await walletAnswers())) {
    if (Date.now() > deadline) {
      await chrome.tabs.create({ url: chrome.runtime.getURL("index.html") });
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  forward("action.onClicked", []);
}

chrome.runtime.onStartup.addListener(() => void startWallet());
chrome.runtime.onInstalled.addListener(() => void startWallet());

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== OFFSCREEN_ALARM) return;
  void startWallet();
  void installUpdate();
});

chrome.runtime.onUpdateAvailable.addListener(() => {
  void chrome.storage.session
    .set({ [UPDATE_WAITING_KEY]: true })
    .then(installUpdate);
});

async function installUpdate(): Promise<void> {
  const stored = await chrome.storage.session.get(UPDATE_WAITING_KEY);
  if (stored[UPDATE_WAITING_KEY] !== true) return;
  const open = await chrome.runtime.getContexts({ contextTypes: ["TAB"] });
  if (open.length > 0) return;
  const idle = await chrome.runtime
    .sendMessage({ type: OFFSCREEN_IDLE })
    .catch(() => false);
  if (idle === true) chrome.runtime.reload();
}

void chrome.storage.local
  .setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })
  .catch((error: unknown) => {
    console.warn("Could not restrict storage to trusted contexts", error);
  });
void chrome.alarms.get(OFFSCREEN_ALARM).then((alarm) => {
  if (!alarm) chrome.alarms.create(OFFSCREEN_ALARM, { periodInMinutes: 1 });
});

void startWallet();

console.info("Moksha service worker started");

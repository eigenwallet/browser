import { WIDGET_REGISTER } from "../src/widgetProtocol";
import { WALLET_UI_PORT } from "../src/extension/platform/walletTab";
import {
  ANSWER,
  ENSURE_OFFSCREEN,
  errorText,
  isRuntimeAnswer,
  type RuntimeAnswer,
} from "./protocol";

type Listener = (message: never, sender: never) => unknown;

const NOT_MINE = undefined;

const wrapped = new WeakMap<Listener, Parameters<
  typeof chrome.runtime.onMessage.addListener
>[0]>();

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as PromiseLike<unknown>).then === "function"
  );
}

function adaptListener(listener: Listener) {
  const existing = wrapped.get(listener);
  if (existing !== undefined) return existing;
  const adapted = (
    message: unknown,
    sender: unknown,
    sendResponse: (answer: RuntimeAnswer) => void,
  ): boolean | undefined => {
    let result: unknown;
    try {
      result = listener(message as never, sender as never);
    } catch (error) {
      sendResponse({ [ANSWER]: "error", error: errorText(error) });
      return true;
    }
    if (result === undefined) return NOT_MINE;
    if (!isThenable(result)) {
      sendResponse({ [ANSWER]: "value", value: result });
      return true;
    }
    result.then(
      (value) => sendResponse({ [ANSWER]: "value", value }),
      (error: unknown) =>
        sendResponse({ [ANSWER]: "error", error: errorText(error) }),
    );
    return true;
  };
  wrapped.set(listener, adapted);
  return adapted;
}

export function unwrap(answer: unknown): unknown {
  if (!isRuntimeAnswer(answer)) return answer;
  if (answer[ANSWER] === "error") throw new Error(answer.error);
  return answer.value;
}

async function sendUnwrapped(message: unknown): Promise<unknown> {
  let answer: unknown;
  try {
    answer = await chrome.runtime.sendMessage(message);
  } finally {
    if (
      answer === undefined &&
      (message as { type?: unknown } | null)?.type === WIDGET_REGISTER
    )
      void requestWallet();
  }
  return unwrap(answer);
}

async function requestWallet(): Promise<void> {
  try {
    await chrome.runtime.sendMessage({ type: ENSURE_OFFSCREEN });
  } catch (error) {
    console.warn("Could not request the wallet", error);
  }
}

export function mergedManifest(manifest: {
  permissions?: string[];
  host_permissions?: string[];
}): { permissions: string[] } {
  return {
    permissions: [
      ...(manifest.permissions ?? []),
      ...(manifest.host_permissions ?? []),
    ],
  };
}

export function adaptedRuntime(manifest?: { permissions: string[] }) {
  return {
    get id() {
      return chrome.runtime.id;
    },
    getURL: (path: string) => chrome.runtime.getURL(path),
    getManifest: () =>
      manifest ?? mergedManifest(chrome.runtime.getManifest()),
    connect: (options?: { name: string }) => {
      if (options?.name === WALLET_UI_PORT) void requestWallet();
      return chrome.runtime.connect(options);
    },
    sendMessage: sendUnwrapped,
    onMessage: {
      addListener: (listener: Listener) =>
        chrome.runtime.onMessage.addListener(adaptListener(listener)),
      removeListener: (listener: Listener) => {
        const adapted = wrapped.get(listener);
        if (adapted !== undefined)
          chrome.runtime.onMessage.removeListener(adapted);
      },
    },
    onConnect: chrome.runtime.onConnect,
    onStartup: chrome.runtime.onStartup,
    onInstalled: chrome.runtime.onInstalled,
  };
}

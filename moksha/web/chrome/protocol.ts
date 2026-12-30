export const OFFSCREEN_PAGE = "offscreen.html";

export const ENSURE_OFFSCREEN = "moksha-ensure-offscreen";

export const SERVICE_WORKER_SCRIPT = "service-worker.js";

export const PLATFORM_CALL = "moksha-platform-call";

export const PLATFORM_EVENT = "moksha-platform-event";

export const OFFSCREEN_CHECK = "moksha-platform-offscreen-check";

export const OFFSCREEN_PING = "moksha-platform-offscreen-ping";

export const OFFSCREEN_IDLE = "moksha-platform-offscreen-idle";

export const PING_TIMEOUT_MS = 2_000;

export const WALLET_READY_WAIT_MS = 10_000;

export const OFFSCREEN_FAILED = "moksha-platform-offscreen-failed";

export const UPDATE_WAITING_KEY = "moksha-update-waiting";

export const OFFSCREEN_ALARM = "moksha-offscreen-health";

export const PLATFORM_CALLS = [
  "storage.local.get",
  "storage.local.set",
  "storage.local.remove",
  "storage.session.get",
  "storage.session.set",
  "storage.session.remove",
  "tabs.query",
  "tabs.create",
  "tabs.update",
  "tabs.remove",
  "tabs.reload",
  "tabs.sendMessage",
  "windows.create",
  "windows.get",
  "windows.getLastFocused",
  "windows.update",
  "windows.remove",
  "scripting.executeScript",
  "scripting.registerContentScripts",
  "scripting.getRegisteredContentScripts",
  "scripting.unregisterContentScripts",
  "permissions.contains",
  "permissions.remove",
  "permissions.getAll",
  "action.setBadgeText",
  "action.setBadgeBackgroundColor",
  "action.setBadgeTextColor",
  "action.getUserSettings",
] as const;

export type PlatformCall = (typeof PLATFORM_CALLS)[number];

export const PLATFORM_EVENTS = [
  "tabs.onUpdated",
  "tabs.onRemoved",
  "windows.onRemoved",
  "permissions.onRemoved",
  "action.onClicked",
] as const;

export type PlatformEvent = (typeof PLATFORM_EVENTS)[number];

export interface PlatformRequest {
  type: typeof PLATFORM_CALL;
  call: PlatformCall;
  args: unknown[];
}

export type PlatformResponse = { value: unknown } | { error: string };

export interface PlatformEventMessage {
  type: typeof PLATFORM_EVENT;
  event: PlatformEvent;
  args: unknown[];
}

export const ANSWER = "__mokshaAnswer";

export type RuntimeAnswer =
  | { [ANSWER]: "value"; value: unknown }
  | { [ANSWER]: "error"; error: string };

export function isRuntimeAnswer(value: unknown): value is RuntimeAnswer {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as Record<string, unknown>)[ANSWER] !== undefined
  );
}

export const extensionUrl = (path: string) =>
  `chrome-extension://${chrome.runtime.id}/${path}`;

export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ExtensionSetupChecklist from "./ExtensionSetupChecklist";

let element: HTMLDivElement;
let root: Root;
const getUserSettings = vi.fn();
const isAllowedIncognitoAccess = vi.fn();
const addListener = vi.fn();
const removeListener = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(20, 20, 140, 32),
  );
  getUserSettings.mockReset().mockResolvedValue({ isOnToolbar: false });
  isAllowedIncognitoAccess.mockReset().mockResolvedValue(false);
  addListener.mockReset();
  removeListener.mockReset();
  vi.stubGlobal("browser", {
    browserAction: {
      getUserSettings,
      onUserSettingsChanged: { addListener, removeListener },
    },
    extension: { isAllowedIncognitoAccess },
  });
  element = document.createElement("div");
  document.body.appendChild(element);
  root = createRoot(element);
});

afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function showList() {
  await act(async () =>
    element.querySelector<HTMLButtonElement>("button")!.click(),
  );
}

it.each([
  ["a toolbar settings event", true, { isOnToolbar: true }, async () => {
    await act(async () => addListener.mock.calls[0][0]());
  }],
  ["returning to the tab", false, { isOnToolbar: true }, async () => {
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  }],
  ["window focus", true, { isOnToolbar: true }, async () => {
    await act(async () => window.dispatchEvent(new Event("focus")));
  }],
  ["the periodic poll", true, {}, async () => {
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
  }],
] as const)(
  "completes after %s (toolbar events: %s)",
  async (_, toolbarEvents, toolbar, trigger) => {
    if (!toolbarEvents)
      vi.stubGlobal("browser", {
        browserAction: { getUserSettings },
        extension: { isAllowedIncognitoAccess },
      });
    await act(async () => root.render(<ExtensionSetupChecklist />));
    expect(element.textContent).toBe("Finish setting up");
    getUserSettings.mockResolvedValue(toolbar);
    isAllowedIncognitoAccess.mockResolvedValue(true);
    await trigger();
    expect(element.textContent).toBe("");
    if (!toolbarEvents) return;
    const listener = addListener.mock.calls[0][0];
    await act(async () => root.unmount());
    expect(removeListener).toHaveBeenCalledWith(listener);
  },
);

it("shows read errors only inside the list and retries automatically", async () => {
  getUserSettings.mockRejectedValueOnce(new Error("Settings read failed"));
  await act(async () => root.render(<ExtensionSetupChecklist />));
  expect(element.textContent).toBe("Finish setting up");
  await showList();
  expect(document.body.textContent).toContain("Settings read failed");
  expect(document.body.textContent).not.toContain("Pin to your toolbar");
  await act(async () => vi.advanceTimersByTimeAsync(2_000));
  expect(document.body.textContent).not.toContain("Settings read failed");
  expect(document.body.textContent).toContain("Pin to your toolbar");
});

it("ignores an older read that finishes after a refresh", async () => {
  let resolve!: (settings: { isOnToolbar: boolean }) => void;
  getUserSettings.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  await act(async () => root.render(<ExtensionSetupChecklist />));
  getUserSettings.mockResolvedValue({ isOnToolbar: true });
  isAllowedIncognitoAccess.mockResolvedValue(true);
  await act(async () => window.dispatchEvent(new Event("focus")));
  await act(async () => resolve({ isOnToolbar: false }));
  expect(element.textContent).toBe("");
});

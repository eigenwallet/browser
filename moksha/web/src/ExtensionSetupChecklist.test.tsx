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

it("keeps instructions hidden until clicked and completes automatically", async () => {
  await act(async () => root.render(<ExtensionSetupChecklist />));
  expect(element.textContent).toBe("Finish setting up");
  expect(document.body.textContent).not.toContain("Pin to your toolbar");
  await showList();
  expect(document.body.textContent).toContain("Pin to your toolbar");
  expect(document.body.textContent).toContain("Allow in private windows");
  expect(document.body.textContent).not.toContain("Check again");

  getUserSettings.mockResolvedValue({ isOnToolbar: true });
  await act(async () => vi.advanceTimersByTimeAsync(2_000));
  expect(document.body.textContent).not.toContain("Pin to your toolbar");
  expect(document.body.textContent).toContain("Run in Private Windows");

  isAllowedIncognitoAccess.mockResolvedValue(true);
  await act(async () => vi.advanceTimersByTimeAsync(2_000));
  expect(element.textContent).toBe("");
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
});

it("updates on browser events and removes its listener on unmount", async () => {
  isAllowedIncognitoAccess.mockResolvedValue(true);
  await act(async () => root.render(<ExtensionSetupChecklist />));
  const listener = addListener.mock.calls[0][0];
  getUserSettings.mockResolvedValue({ isOnToolbar: true });
  await act(async () => listener());
  expect(element.textContent).toBe("");
  await act(async () => root.unmount());
  expect(removeListener).toHaveBeenCalledWith(listener);
});

it("does not misreport unavailable toolbar information as unpinned", async () => {
  getUserSettings.mockResolvedValue({});
  await act(async () => root.render(<ExtensionSetupChecklist />));
  await showList();
  expect(document.body.textContent).not.toContain("Pin to your toolbar");
  expect(document.body.textContent).toContain("Run in Private Windows");
});

it("supports browsers without toolbar events and refreshes when returning to the tab", async () => {
  vi.stubGlobal("browser", {
    browserAction: { getUserSettings },
    extension: { isAllowedIncognitoAccess },
  });
  await act(async () => root.render(<ExtensionSetupChecklist />));
  getUserSettings.mockResolvedValue({ isOnToolbar: true });
  isAllowedIncognitoAccess.mockResolvedValue(true);
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(element.textContent).toBe("");
});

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

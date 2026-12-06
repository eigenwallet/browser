// @vitest-environment jsdom
import { act, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SetupTips, setupTipsOpen, useSetupTips } from "./SetupTips";

function AppearanceTips() {
  return <SetupTips settings={useSetupTips(true)} />;
}

let element: HTMLDivElement;
let root: Root;
const getUserSettings = vi.fn();
const isAllowedIncognitoAccess = vi.fn();
const addListener = vi.fn();
const removeListener = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
  ["the periodic poll", false, {}, async () => {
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
    await act(async () => root.render(<AppearanceTips />));
    expect(element.textContent).toContain("Finish setting up Eigenwallet");
    expect(element.textContent).toContain("Pin to your toolbar");
    expect(element.textContent).toContain("Allow in private windows");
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

it("shows read errors only inside the block and retries automatically", async () => {
  getUserSettings.mockRejectedValueOnce(new Error("Settings read failed"));
  await act(async () => root.render(<AppearanceTips />));
  expect(element.textContent).toContain("Finish setting up Eigenwallet");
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
  await act(async () => root.render(<AppearanceTips />));
  getUserSettings.mockResolvedValue({ isOnToolbar: true });
  isAllowedIncognitoAccess.mockResolvedValue(true);
  await act(async () => window.dispatchEvent(new Event("focus")));
  await act(async () => resolve({ isOnToolbar: false }));
  expect(element.textContent).toBe("");
});

it("polls only without the toolbar settings event", async () => {
  await act(async () => root.render(<AppearanceTips />));
  expect(vi.getTimerCount()).toBe(0);
  await act(async () => root.unmount());
  vi.stubGlobal("browser", {
    browserAction: { getUserSettings },
    extension: { isAllowedIncognitoAccess },
  });
  root = createRoot(element);
  await act(async () => root.render(<AppearanceTips />));
  expect(vi.getTimerCount()).toBe(1);
});

it("renders nothing again when a read gives the same answer", async () => {
  vi.stubGlobal("browser", {
    browserAction: { getUserSettings },
    extension: { isAllowedIncognitoAccess },
  });
  const commits = vi.fn();
  await act(async () =>
    root.render(
      <Profiler id="checklist" onRender={commits}>
        <AppearanceTips />
      </Profiler>,
    ),
  );
  await act(async () => vi.advanceTimersByTimeAsync(2_000));
  const settled = commits.mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(6_000));
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(getUserSettings).toHaveBeenCalledTimes(6);
  expect(commits).toHaveBeenCalledTimes(settled);
  getUserSettings.mockResolvedValue({ isOnToolbar: true });
  await act(async () => vi.advanceTimersByTimeAsync(2_000));
  expect(commits.mock.calls.length).toBeGreaterThan(settled);
});

it("lets the poll read again after a failure, with no extra retry", async () => {
  vi.stubGlobal("browser", {
    browserAction: { getUserSettings },
    extension: { isAllowedIncognitoAccess },
  });
  getUserSettings.mockRejectedValue(new Error("Settings read failed"));
  await act(async () => root.render(<AppearanceTips />));
  expect(vi.getTimerCount()).toBe(1);
  await act(async () => vi.advanceTimersByTimeAsync(6_000));
  expect(vi.getTimerCount()).toBe(1);
  expect(getUserSettings).toHaveBeenCalledTimes(4);
});

it("schedules one retry after a failure and clears it on unmount", async () => {
  getUserSettings.mockRejectedValueOnce(new Error("Settings read failed"));
  await act(async () => root.render(<AppearanceTips />));
  expect(vi.getTimerCount()).toBe(1);
  await act(async () => root.unmount());
  expect(vi.getTimerCount()).toBe(0);
  root = createRoot(element);
});

it.each([
  [{ type: "loading" } as const, false],
  [{ type: "failed", error: "no" } as const, true],
  [{ type: "ready", pinned: undefined, privateWindows: true } as const, false],
  [{ type: "ready", pinned: false, privateWindows: true } as const, true],
  [{ type: "ready", pinned: true, privateWindows: false } as const, true],
])("calls the tips of %j open: %s", (settings, open) => {
  expect(setupTipsOpen(settings)).toBe(open);
});

it("shows only the tip that is still open", async () => {
  getUserSettings.mockResolvedValue({ isOnToolbar: true });
  await act(async () => root.render(<AppearanceTips />));
  expect(element.textContent).not.toContain("Pin to your toolbar");
  expect(element.textContent).toContain("Allow in private windows");
  expect(element.querySelector("button")).toBeNull();
});

it("reads nothing without watch, as in the popup window", async () => {
  function Popup() {
    return <SetupTips settings={useSetupTips(false)} />;
  }
  await act(async () => root.render(<Popup />));
  expect(getUserSettings).not.toHaveBeenCalled();
  expect(addListener).not.toHaveBeenCalled();
  expect(element.textContent).toBe("");
});

it("says why it cannot read the settings where the extension's API is missing", async () => {
  vi.stubGlobal("browser", undefined);
  await act(async () => root.render(<AppearanceTips />));
  expect(element.textContent).toContain("Could not check extension settings");
  expect(element.textContent).toContain("browserAction");
});

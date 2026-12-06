// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Theme } from "gui-shared/components";
import {
  browserSettingsSlice,
  sharedSettingsReducer,
} from "@/state/browserSettingsSlice";
import AppearanceSettings from "./AppearanceSettings";

vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("picks System, Light or Dark, and keeps the picked theme under System", async () => {
  const store = configureStore({
    reducer: {
      settings: sharedSettingsReducer,
      browserSettings: browserSettingsSlice.reducer,
    },
  });
  await act(async () =>
    root.render(
      <Provider store={store}>
        <AppearanceSettings />
      </Provider>,
    ),
  );
  const choice = (value: string) =>
    container.querySelector<HTMLButtonElement>(
      `[data-testid="settings-theme-${value}"]`,
    )!;
  const pressed = () =>
    ["system", "light", "dark"].filter(
      (value) => choice(value).getAttribute("aria-pressed") === "true",
    );
  const chosen = () => [
    store.getState().browserSettings.themeFollowsSystem,
    store.getState().settings.theme,
  ];
  expect(pressed()).toEqual(["light"]);

  await act(async () => choice("dark").click());
  expect(chosen()).toEqual([false, Theme.Dark]);
  expect(pressed()).toEqual(["dark"]);

  await act(async () => choice("system").click());
  expect(chosen()).toEqual([true, Theme.Dark]);
  expect(pressed()).toEqual(["system"]);
  await act(async () => choice("system").click());
  expect(pressed()).toEqual(["system"]);

  await act(async () => choice("light").click());
  expect(chosen()).toEqual([false, Theme.Light]);
});

it("picks a light and a dark theme and leaves the mode as it is", async () => {
  const store = configureStore({
    reducer: {
      settings: sharedSettingsReducer,
      browserSettings: browserSettingsSlice.reducer,
    },
  });
  await act(async () =>
    root.render(
      <Provider store={store}>
        <AppearanceSettings />
      </Provider>,
    ),
  );
  const press = (testId: string) =>
    act(async () =>
      container
        .querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!
        .click(),
    );
  const pressed = (group: string) =>
    [
      ...container.querySelectorAll(
        `[data-testid="${group}"] [aria-pressed="true"]`,
      ),
    ].map((button) => button.getAttribute("data-testid"));
  const chosen = () => {
    const { settings, browserSettings } = store.getState();
    return [
      settings.theme,
      browserSettings.lightTheme,
      browserSettings.darkTheme,
    ];
  };
  expect([
    pressed("settings-light-theme"),
    pressed("settings-dark-theme"),
  ]).toEqual([
    ["settings-light-theme-paper"],
    ["settings-dark-theme-charcoal"],
  ]);

  await press("settings-light-theme-sand");
  await press("settings-dark-theme-midnight");
  expect(chosen()).toEqual([Theme.Light, "sand", "midnight"]);
  expect([
    pressed("settings-light-theme"),
    pressed("settings-dark-theme"),
  ]).toEqual([["settings-light-theme-sand"], ["settings-dark-theme-midnight"]]);
  await press("settings-dark-theme-midnight");
  expect(chosen()).toEqual([Theme.Light, "sand", "midnight"]);
});

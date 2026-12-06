// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import {
  Button,
  FormControlLabel,
  Radio,
  Typography,
} from "@mui/material";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Theme } from "gui-shared/components";
import { setTheme, settingsReducer } from "gui-shared/store";
import {
  browserSettingsSlice,
  setDarkTheme,
} from "@/state/browserSettingsSlice";
import AppWindow from "./AppWindow";
import { Shell } from "./Shell";
import { browserThemes, namedBrowserThemes } from "./theme";

let container: HTMLDivElement;
let root: Root;
let pageStyles: HTMLStyleElement[] = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  pageStyles.forEach((style) => style.remove());
  pageStyles = [];
  vi.unstubAllGlobals();
});

function inlineStyles(file: string): string[] {
  const html = readFileSync(resolve(import.meta.dirname, "../..", file), "utf8");
  return [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(
    ([, css]) => css,
  );
}

const rgb = (hex: string) =>
  `rgb(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;

it.each(["index.html", "widget.html"])(
  "leaves the text colours of %s to the theme, also in light mode",
  async (file) => {
    const store = configureStore({
      reducer: {
        settings: settingsReducer,
        browserSettings: browserSettingsSlice.reducer,
      },
    });
    store.dispatch(setTheme(Theme.Light));
    await act(async () =>
      root.render(
        <Provider store={store}>
          <Shell>
            <Typography variant="h5" data-testid="title">
              Where should the XMR go?
            </Typography>
            <Typography fontWeight={700} data-testid="card-title">
              Monero receive address
            </Typography>
            <FormControlLabel
              data-testid="radio"
              control={<Radio />}
              label="Extension wallet"
            />
            <Button variant="outlined" color="inherit" data-testid="cancel">
              Cancel
            </Button>
          </Shell>
        </Provider>,
      ),
    );
    for (const css of inlineStyles(file)) {
      const style = document.createElement("style");
      style.textContent = css;
      document.head.append(style);
      pageStyles.push(style);
    }
    const ink = rgb(browserThemes[Theme.Light].palette.text.primary);
    const colour = (testId: string) => {
      const element = container.querySelector(`[data-testid="${testId}"]`)!;
      const own = getComputedStyle(element).color;
      return own === "inherit"
        ? getComputedStyle(element.parentElement!).color
        : own;
    };
    expect(
      ["title", "card-title", "radio", "cancel"].map(colour),
    ).toEqual([ink, ink, ink, ink]);
  },
);

it("gives the wallet page's HTML the light colour scheme without a stored mode", () => {
  for (const css of inlineStyles("index.html")) {
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
    pageStyles.push(style);
  }
  const scheme = () =>
    getComputedStyle(document.documentElement).getPropertyValue("color-scheme");
  expect(scheme()).toBe("light");
  document.documentElement.dataset.theme = "dark";
  expect(scheme()).toBe("dark");
  delete document.documentElement.dataset.theme;
});

it("puts the wallet window on the desk of the chosen theme", async () => {
  const store = configureStore({
    reducer: {
      settings: settingsReducer,
      browserSettings: browserSettingsSlice.reducer,
    },
  });
  store.dispatch(setTheme(Theme.Dark));
  store.dispatch(setDarkTheme("midnight"));
  await act(async () =>
    root.render(
      <Provider store={store}>
        <Shell>
          <AppWindow />
        </Shell>
      </Provider>,
    ),
  );
  const desk = container.querySelector('[data-testid="app-desk"]')!;
  const expected = rgb(
    namedBrowserThemes[Theme.Dark].midnight.palette.background.desk,
  );
  expect([
    getComputedStyle(desk).backgroundColor,
    getComputedStyle(document.documentElement).backgroundColor,
  ]).toEqual([expected, expected]);
});

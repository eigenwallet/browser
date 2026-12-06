// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { Button, Tab, Tabs } from "@mui/material";
import {
  alpha,
  decomposeColor,
  getContrastRatio,
  recomposeColor,
  useTheme,
  type Theme as MuiTheme,
} from "@mui/material/styles";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Theme } from "gui-shared/components";
import { setTheme, settingsReducer } from "gui-shared/store";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Shell } from "./Shell";
import { DESK_HINT_KEY, THEME_HINT_KEY } from "./themeHint";
import { BOLD_LINE, INSET_FOCUS } from "@/shared/ui/lines";
import { browserThemes, namedBrowserThemes } from "./theme";
import {
  browserSettingsSlice,
  setDarkTheme,
  setLightTheme,
  setThemeFollowsSystem,
} from "@/state/browserSettingsSlice";
import type { DarkThemeName } from "@/shared/lib/themeNames";

describe("the providers", () => {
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

  async function renderIn(mode: Theme) {
    const store = configureStore({
      reducer: {
        settings: settingsReducer,
        browserSettings: browserSettingsSlice.reducer,
      },
    });
    store.dispatch(setTheme(mode));
    function Probe() {
      const theme = useTheme();
      return (
        <>
          <span data-testid="background">
            {theme.palette.background.default}
          </span>
          <Button>Press</Button>
        </>
      );
    }
    await act(async () =>
      root.render(
        <Provider store={store}>
          <Shell>
            <Probe />
          </Shell>
        </Provider>,
      ),
    );
    await act(async () =>
      container
        .querySelector("button")!
        .dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
    );
    return {
      background: container.querySelector('[data-testid="background"]')!
        .textContent,
      ripple: container.querySelector("button .MuiTouchRipple-root") !== null,
    };
  }

  it.each([Theme.Dark, Theme.Light])(
    "give every page the browser theme without ripples in %s mode",
    async (mode) => {
      expect(await renderIn(mode)).toEqual({
        background: browserThemes[mode].palette.background.default,
        ripple: false,
      });
    },
  );

  it.each([Theme.Dark, Theme.Light])(
    "shows a failed view in the colours of the %s theme",
    async (mode) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const store = configureStore({
        reducer: {
          settings: settingsReducer,
          browserSettings: browserSettingsSlice.reducer,
        },
      });
      store.dispatch(setTheme(mode));
      function Failing(): never {
        throw new Error("The view failed");
      }
      await act(async () =>
        root.render(
          <Provider store={store}>
            <Shell>
              <Failing />
            </Shell>
          </Provider>,
        ),
      );
      const { palette } = browserThemes[mode];
      expect(container.textContent).toContain("The view failed");
      const body = getComputedStyle(document.body);
      expect([body.color, body.backgroundColor]).toEqual(
        [palette.text.primary, palette.background.default].map(rgb),
      );
      vi.restoreAllMocks();
    },
  );

  it("remembers the shown mode for the page's HTML of the next visit", async () => {
    localStorage.clear();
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
            <span />
          </Shell>
        </Provider>,
      ),
    );
    expect(localStorage.getItem(THEME_HINT_KEY)).toBe("light");
    await act(async () => store.dispatch(setTheme(Theme.Dark)));
    await act(async () => store.dispatch(setDarkTheme("midnight")));
    const { desk } = namedBrowserThemes[Theme.Dark].midnight.palette.background;
    expect([
      localStorage.getItem(THEME_HINT_KEY),
      localStorage.getItem(DESK_HINT_KEY),
    ]).toEqual(["dark", desk]);

    const hint = readFileSync(
      resolve(import.meta.dirname, "../../public/theme-hint.js"),
      "utf8",
    );
    const html = document.documentElement;
    new Function(hint)();
    expect([
      html.dataset.theme,
      html.style.getPropertyValue("--moksha-desk"),
    ]).toEqual(["dark", desk]);
    delete html.dataset.theme;
    html.style.removeProperty("--moksha-desk");
    localStorage.clear();
    new Function(hint)();
    expect([
      html.dataset.theme,
      html.style.getPropertyValue("--moksha-desk"),
    ]).toEqual([undefined, ""]);
  });

  it("shows the page when the storage refuses the theme hint", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("The quota is full", "QuotaExceededError");
    });
    const store = configureStore({
      reducer: {
        settings: settingsReducer,
        browserSettings: browserSettingsSlice.reducer,
      },
    });
    try {
      await act(async () =>
        root.render(
          <Provider store={store}>
            <Shell>
              <span>The wallet</span>
            </Shell>
          </Provider>,
        ),
      );
      expect(container.textContent).toBe("The wallet");
      expect(warn).toHaveBeenCalledWith(
        "Could not save the theme hint",
        expect.any(DOMException),
      );

      vi.stubGlobal("localStorage", null);
      const hint = readFileSync(
        resolve(import.meta.dirname, "../../public/theme-hint.js"),
        "utf8",
      );
      new Function(hint)();
      expect(document.documentElement.dataset.theme).toBeUndefined();
      expect(warn).toHaveBeenCalledWith(
        "Could not read the theme hint",
        expect.any(TypeError),
      );
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("shows the plain error page when the theme setup fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const store = configureStore({ reducer: { settings: settingsReducer } });
    try {
      await act(async () =>
        root.render(
          <Provider store={store}>
            <Shell>
              <span>The wallet</span>
            </Shell>
          </Provider>,
        ),
      );
      const page = container.querySelector('[data-testid="app-crashed"]');
      expect(page?.querySelector("h1")?.textContent).toBe("The page failed");
      expect(page?.querySelector("button")?.textContent).toBe("Reload page");
    } finally {
      vi.restoreAllMocks();
    }
  });

  describe("the theme choice of Settings", () => {
    function fakeSystem(dark: boolean) {
      const listeners = new Set<() => void>();
      const query = {
        get matches() {
          return dark;
        },
        media: "(prefers-color-scheme: dark)",
        addEventListener: (_: string, listener: () => void) =>
          listeners.add(listener),
        removeEventListener: (_: string, listener: () => void) =>
          listeners.delete(listener),
        addListener: (listener: () => void) => listeners.add(listener),
        removeListener: (listener: () => void) => listeners.delete(listener),
      };
      vi.stubGlobal("matchMedia", () => query);
      return {
        set: (next: boolean) => {
          dark = next;
          listeners.forEach((listener) => listener());
        },
      };
    }

    async function renderChoice(followsSystem: boolean, picked: Theme) {
      const store = configureStore({
        reducer: {
          settings: settingsReducer,
          browserSettings: browserSettingsSlice.reducer,
        },
      });
      store.dispatch(setTheme(picked));
      store.dispatch(setThemeFollowsSystem(followsSystem));
      function Probe() {
        return <span data-testid="mode">{useTheme().palette.mode}</span>;
      }
      await act(async () =>
        root.render(
          <Provider store={store}>
            <Shell>
              <Probe />
            </Shell>
          </Provider>,
        ),
      );
      return () => container.querySelector('[data-testid="mode"]')!.textContent;
    }

    it.each([
      [Theme.Light, "light"],
      [Theme.Dark, "dark"],
    ])(
      "shows the picked %s theme whatever the system's mode",
      async (picked, mode) => {
        fakeSystem(picked !== Theme.Dark);
        const shown = await renderChoice(false, picked);
        expect(shown()).toBe(mode);
      },
    );

    it("shows the chosen theme of each mode, also under System", async () => {
      const system = fakeSystem(false);
      const store = configureStore({
        reducer: {
          settings: settingsReducer,
          browserSettings: browserSettingsSlice.reducer,
        },
      });
      store.dispatch(setThemeFollowsSystem(true));
      store.dispatch(setLightTheme("sand"));
      store.dispatch(setDarkTheme("midnight"));
      function Probe() {
        return (
          <span data-testid="window">
            {useTheme().palette.background.default}
          </span>
        );
      }
      await act(async () =>
        root.render(
          <Provider store={store}>
            <Shell>
              <Probe />
            </Shell>
          </Provider>,
        ),
      );
      const shown = () =>
        container.querySelector('[data-testid="window"]')!.textContent;
      const windowOf = (theme: MuiTheme) => theme.palette.background.default;
      const { light, dark } = namedBrowserThemes;
      expect(shown()).toBe(windowOf(light.sand));
      await act(async () => system.set(true));
      expect(shown()).toBe(windowOf(dark.midnight));
      await act(async () => store.dispatch(setDarkTheme("black")));
      expect(shown()).toBe(windowOf(dark.black));
    });

    it("offers a reset of a saved theme name that names no theme", async () => {
      const store = configureStore({
        reducer: {
          settings: settingsReducer,
          browserSettings: browserSettingsSlice.reducer,
        },
      });
      store.dispatch(setTheme(Theme.Dark));
      store.dispatch(setLightTheme("sand"));
      store.dispatch(setDarkTheme("Sepia" as DarkThemeName));
      await act(async () =>
        root.render(
          <Provider store={store}>
            <Shell>
              <span>The wallet</span>
            </Shell>
          </Provider>,
        ),
      );
      const blocked = container.querySelector('[data-testid="app-blocked"]');
      expect(blocked?.textContent).toContain("“Sepia”");
      await act(async () =>
        container
          .querySelector<HTMLButtonElement>('[data-testid="app-theme-reset"]')!
          .click(),
      );
      const { settings, browserSettings } = store.getState();
      expect([
        settings.theme,
        browserSettings.lightTheme,
        browserSettings.darkTheme,
      ]).toEqual([Theme.Dark, "sand", "charcoal"]);
      expect(container.textContent).toBe("The wallet");
    });

    it("follows the system's mode, also when it changes", async () => {
      const system = fakeSystem(false);
      const shown = await renderChoice(true, Theme.Dark);
      expect(shown()).toBe("light");
      await act(async () => system.set(true));
      expect(shown()).toBe("dark");
      await act(async () => system.set(false));
      expect(shown()).toBe("light");
    });
  });

  it("makes every tab row scroll and keeps the weight of a selected tab", async () => {
    const store = configureStore({
      reducer: {
        settings: settingsReducer,
        browserSettings: browserSettingsSlice.reducer,
      },
    });
    await act(async () =>
      root.render(
        <Provider store={store}>
          <Shell>
            <Tabs value={0}>
              <Tab label="One" icon={<span />} iconPosition="start" />
              <Tab label="Two" />
            </Tabs>
          </Shell>
        </Provider>,
      ),
    );
    expect(container.querySelector(".MuiTabs-scrollableX")).not.toBeNull();
    const [selected, other] = container.querySelectorAll(".MuiTab-root");
    expect(selected.classList).toContain("Mui-selected");
    expect(getComputedStyle(selected).fontWeight).toBe(
      getComputedStyle(other).fontWeight,
    );
    expect(getComputedStyle(selected).minHeight).toBe("48px");
  });
});

describe("the browser theme", () => {
  const EVERY_THEME = Object.values(namedBrowserThemes).flatMap((byName) =>
    Object.entries<MuiTheme>(byName),
  );

  it.each(EVERY_THEME)(
    "draws the focus outline of tabs and row items inside them in the %s theme",
    (_name, { components }) => {
      const base = components?.MuiButtonBase?.styleOverrides?.root as Record<
        string,
        unknown
      >;
      const inside = { "&&.Mui-focusVisible": { outlineOffset: -BOLD_LINE } };
      expect(base["&.Mui-focusVisible"]).toMatchObject({ outlineOffset: 2 });
      expect(base[`&.${INSET_FOCUS}`]).toEqual(inside);
      expect(components?.MuiTab?.styleOverrides?.root).toMatchObject(inside);
      expect(components?.MuiMenuItem?.styleOverrides?.root).toEqual(inside);
      expect(components?.MuiListItemButton?.styleOverrides?.root).toEqual(
        inside,
      );
    },
  );

  it.each(EVERY_THEME)(
    "draws the focus outline at 3:1 or more on every surface in the %s theme",
    (_name, { palette, components }) => {
      const base = components?.MuiButtonBase?.styleOverrides?.root as Record<
        string,
        { outline: string }
      >;
      const colour = base["&.Mui-focusVisible"].outline.split(" ").at(-1)!;
      for (const surface of [
        palette.background.paper,
        palette.background.default,
        palette.action.hover,
      ])
        expect(
          getContrastRatio(colour, surface),
          surface,
        ).toBeGreaterThanOrEqual(3);
    },
  );

  it.each(EVERY_THEME)(
    "fills a pressed toggle button with ink at 3:1 or more in the %s theme",
    (_name, { palette, components }) => {
      const root = components?.MuiToggleButton?.styleOverrides?.root as Record<
        string,
        { backgroundColor: string; color: string }
      >;
      const pressed = root["&.Mui-selected, &.Mui-selected:hover"];
      expect(
        getContrastRatio(pressed.backgroundColor, palette.background.paper),
      ).toBeGreaterThanOrEqual(3);
      const hovered = root["&.Mui-selected:hover"];
      for (const fill of [pressed.backgroundColor, hovered.backgroundColor])
        expect(
          getContrastRatio(pressed.color, fill),
          fill,
        ).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(EVERY_THEME)(
    "fills secondary buttons with its own grey in the %s theme",
    (_name, { palette, components }) => {
      const outlined = components?.MuiButton?.styleOverrides?.outlined as {
        backgroundColor: string;
      };
      expect(outlined.backgroundColor).toBe(palette.action.hover);
    },
  );

  it.each(EVERY_THEME)(
    "draws lines at 3:1 or more on the paper and the window in the %s theme",
    (_name, { palette }) => {
      for (const surface of [
        palette.background.paper,
        palette.background.default,
      ])
        expect(
          getContrastRatio(palette.divider, surface),
          surface,
        ).toBeGreaterThanOrEqual(3);
    },
  );

  it.each(EVERY_THEME)(
    "puts text at 4.5:1 or more on the window, the paper and the fields in the %s theme",
    (_name, { palette }) => {
      for (const text of [palette.text.primary, palette.text.secondary])
        for (const surface of [
          palette.background.default,
          palette.background.paper,
          palette.action.hover,
          palette.action.selected,
        ])
          expect(
            getContrastRatio(text, surface),
            `${text} on ${surface}`,
          ).toBeGreaterThanOrEqual(4.5);
    },
  );

  const COLOURS = [
    "primary",
    "secondary",
    "error",
    "warning",
    "info",
    "success",
  ] as const;

  it.each(EVERY_THEME)(
    "puts text on every palette colour at 4.5:1 or better in the %s theme",
    (_name, { palette }) => {
      for (const name of COLOURS) {
        const { main, contrastText } = palette[name];
        expect(
          getContrastRatio(over(contrastText, main), main),
          name,
        ).toBeGreaterThanOrEqual(4.5);
      }
    },
  );

  it.each(EVERY_THEME)(
    "has a text colour of each status colour that reads in the %s theme",
    (_name, { palette }) => {
      const paper = palette.background.paper;
      for (const name of ["primary", "error", "warning", "success"] as const) {
        const { main, tint } = palette[name];
        for (const surface of [
          paper,
          palette.action.hover,
          over(alpha(main, 0.16), paper),
        ])
          expect(
            getContrastRatio(tint!, surface),
            `${name} on ${surface}`,
          ).toBeGreaterThanOrEqual(4.5);
      }
    },
  );
});

function over(color: string, background: string): string {
  const { values } = decomposeColor(color);
  if (values.length !== 4) return color;
  const base = decomposeColor(background).values;
  const opacity = values[3];
  return recomposeColor({
    type: "rgb",
    values: [0, 1, 2].map((index) =>
      Math.round(values[index] * opacity + base[index] * (1 - opacity)),
    ) as [number, number, number],
  });
}

function rgb(color: string): string {
  const { values } = decomposeColor(color);
  return `rgb(${values.slice(0, 3).join(", ")})`;
}

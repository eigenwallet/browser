// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { Theme } from "gui-shared/components";
import { setTheme, settingsReducer } from "gui-shared/store";
import { browserSettingsSlice } from "@/state/browserSettingsSlice";

const where = vi.hoisted(() => ({ prompt: false }));
vi.mock("@/extension/prompt/promptWindow", () => ({
  get PROMPT_WINDOW() {
    return where.prompt;
  },
}));

beforeAll(async () => {
  await import("./Shell");
}, 20_000);

let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
});
afterEach(() => {
  container.remove();
  vi.unstubAllGlobals();
});

async function renderInvalidTheme() {
  const { Shell } = await import("./Shell");
  const store = configureStore({
    reducer: {
      settings: settingsReducer,
      browserSettings: browserSettingsSlice.reducer,
    },
  });
  store.dispatch(setTheme("Sepia" as Theme));
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <Shell>
          <span />
        </Shell>
      </Provider>,
    ),
  );
  const shown = {
    blocked: container.querySelector('[data-testid="app-blocked"]') !== null,
    window: container.querySelector('[data-testid="app-desk"]') !== null,
  };
  await act(async () => root.unmount());
  return shown;
}

it.each([
  [false, true],
  [true, false],
])(
  "shows a blocked page in the wallet window only outside the popup (popup: %s)",
  async (prompt, framed) => {
    where.prompt = prompt;
    expect(await renderInvalidTheme()).toEqual({ blocked: true, window: framed });
  },
);

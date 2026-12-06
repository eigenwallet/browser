// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { Button, IconButton } from "@mui/material";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { settingsReducer } from "gui-shared/store";
import { browserSettingsSlice } from "@/state/browserSettingsSlice";
import { Shell } from "./Shell";
import { BaseControls, WalletWindowTheme } from "./walletWindowTheme";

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

async function sizesIn(wrap: (controls: ReactNode) => ReactNode) {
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
          {wrap(
            <>
              <Button data-testid="medium">Medium</Button>
              <Button data-testid="small" size="small">
                Small
              </Button>
              <IconButton data-testid="icon" size="small">
                ×
              </IconButton>
            </>,
          )}
        </Shell>
      </Provider>,
    ),
  );
  const style = (testId: string) =>
    getComputedStyle(container.querySelector(`[data-testid="${testId}"]`)!);
  return [
    style("medium").minHeight,
    style("small").minHeight,
    style("icon").padding,
  ];
}

it("gives the controls of the wallet window a fifth more size", async () => {
  expect(
    await sizesIn((controls) => <WalletWindowTheme>{controls}</WalletWindowTheme>),
  ).toEqual(["44px", "37px", "8px"]);
});

it("keeps the sizes of the page's theme outside the wallet window and in its swap cards", async () => {
  const page = await sizesIn((controls) => controls);
  expect(page[0]).not.toBe("44px");
  expect(page[1]).not.toBe("37px");
  expect(page[2]).toBe("5px");
  expect(
    await sizesIn((controls) => (
      <WalletWindowTheme>
        <BaseControls>{controls}</BaseControls>
      </WalletWindowTheme>
    )),
  ).toEqual(page);
});

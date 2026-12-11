// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  releaseRead,
  releaseSlice,
  selectOpenRelease,
} from "@/state/releaseSlice";
import ReleaseNotice from "./ReleaseNotice";

vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VITE_WEBSITE_URL", "https://website.test/");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function render() {
  const store = configureStore({
    reducer: { release: releaseSlice.reducer },
  });
  await act(async () =>
    root.render(
      <Provider store={store}>
        <ReleaseNotice />
      </Provider>,
    ),
  );
  return store;
}

const notice = () =>
  container.querySelector<HTMLElement>('[data-testid="release-notice"]');

it("renders nothing without a newer release", async () => {
  const store = await render();
  expect(notice()).toBeNull();

  await act(async () =>
    store.dispatch(releaseRead({ version: "1.0.0", newer: false })),
  );
  expect(notice()).toBeNull();
});

it("names the newer release and the installed version, with a link to the extension website", async () => {
  const store = await render();
  await act(async () =>
    store.dispatch(releaseRead({ version: "99.0.0", newer: true })),
  );

  expect(notice()?.textContent).toContain("Eigenwallet 99.0.0 is available");
  expect(notice()?.textContent).toContain(
    `Version ${import.meta.env.VITE_MOKSHA_VERSION} is installed.`,
  );
  const link = container.querySelector<HTMLAnchorElement>(
    '[data-testid="release-notice-link"]',
  );
  expect(link?.href).toBe("https://website.test/");
  expect(link?.target).toBe("_blank");
  expect(link?.rel).toBe("noopener");
});

it("closes the notice of this release", async () => {
  const store = await render();
  await act(async () =>
    store.dispatch(releaseRead({ version: "99.0.0", newer: true })),
  );

  await act(async () =>
    notice()?.querySelector<HTMLElement>('[aria-label="Close"]')?.click(),
  );

  expect(notice()).toBeNull();
  expect(selectOpenRelease(store.getState())).toBeNull();
});

it("renders nothing without the extension website", async () => {
  vi.stubEnv("VITE_WEBSITE_URL", undefined);
  const store = await render();
  await act(async () =>
    store.dispatch(releaseRead({ version: "99.0.0", newer: true })),
  );

  expect(notice()).toBeNull();
});

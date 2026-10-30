// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import browserTakerReducer, {
  dialErrorReceived,
  makerSubscribed,
} from "./browserTakerSlice";
import browserSwapsReducer from "./browserSwapsSlice";
import BrowserDiagnosticsPanel from "./BrowserDiagnosticsPanel";
import { deploymentMaker } from "./siteMaker";

vi.mock("./store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("./engine", () => ({
  requestMemoryUsage: vi.fn(),
  requestMoneroScannerWorkload: vi.fn(),
  requestSyncSummary: vi.fn(),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const offline = {
  connection: "Offline",
  quote: "—",
  color: "error",
  detail: null,
} as const;

async function render() {
  const store = configureStore({
    reducer: {
      browserTaker: browserTakerReducer,
      browserSwaps: browserSwapsReducer,
      rpc: () => ({ state: { approvalRequests: {} } }),
    },
  });
  await act(async () =>
    root.render(
      <Provider store={store}>
        <BrowserDiagnosticsPanel maker={offline} faucet={null} />
      </Provider>,
    ),
  );
  return store;
}

const section = (id: string) =>
  container.querySelector<HTMLElement>(
    `[data-testid="diagnostics-section-${id}"]`,
  )!;

it("names every section in the rail with its status and shows one at a time", async () => {
  await render();

  for (const id of ["overview", "maker", "sync", "log", "crashes"])
    expect(section(id)).not.toBeNull();
  expect(section("maker").textContent).toContain("Offline");
  expect(section("overview").getAttribute("aria-current")).toBe("page");
  expect(container.textContent).not.toContain("Last connection error");

  await act(async () => section("maker").click());

  expect(section("maker").getAttribute("aria-current")).toBe("page");
  expect(container.textContent).toContain("Last connection error");
  expect(container.querySelector('[data-testid="log-pane"]')).toBeNull();
});

it("names the build in its own section", async () => {
  await render();

  await act(async () => section("build").click());

  for (const id of ["moksha-version", "moksha-commit", "moksha-engine-hash"])
    expect(container.querySelector(`[data-testid="${id}"]`)).not.toBeNull();
});

it("shows the last dial error of the subscribed maker", async () => {
  const store = await render();
  await act(async () => section("maker").click());
  const lastError = () =>
    container.querySelector('[data-testid="maker-last-error"]')!.textContent;

  expect(lastError()).toContain("None");

  await act(async () => {
    store.dispatch(
      makerSubscribed({
        maker: deploymentMaker(store.getState().browserTaker.network).address,
        peer_id: "maker-peer",
      }),
    );
    store.dispatch(
      dialErrorReceived({
        peer_id: "other-peer",
        error: "not the maker",
        at_ms: 0,
      }),
    );
    store.dispatch(
      dialErrorReceived({
        peer_id: "maker-peer",
        error: "Could not read the CAPTCHA control length: broken pipe",
        at_ms: Date.now() - 5 * 60_000,
      }),
    );
  });

  expect(lastError()).toContain(
    "Could not read the CAPTCHA control length: broken pipe",
  );
  expect(lastError()).toContain("5 minutes ago");
  expect(lastError()).not.toContain("not the maker");
});

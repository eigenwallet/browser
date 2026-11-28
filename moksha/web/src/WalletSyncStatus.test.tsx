// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import WalletSyncStatus from "./WalletSyncStatus";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const item = (testId: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

async function show(errors: string[], syncing: boolean): Promise<void> {
  await act(async () =>
    root.render(
      <WalletSyncStatus
        errors={errors}
        syncing={syncing}
        retry={<button data-testid="retry">Retry now</button>}
      />,
    ),
  );
}

it("shows nothing while the wallet has no failed sync", async () => {
  await show([], false);
  expect(container.textContent).toBe("");

  await show([], true);
  expect(container.textContent).toBe("");
});

it("opens a panel that is not a dialog", async () => {
  await show(["Failed to sync with esplora"], false);
  expect(item("wallet-sync-panel")).toBeNull();

  await act(async () => item("wallet-sync-failed")!.click());

  expect(item("wallet-sync-panel")!.textContent).toContain(
    "Failed to sync with esplora",
  );
  expect(item("retry")).not.toBeNull();
  expect(document.querySelector('[aria-modal="true"]')).toBeNull();
  expect(document.querySelector(".MuiBackdrop-root")).toBeNull();
});

it("shows the retry and goes away after a sync succeeds", async () => {
  await show(["Failed to sync with esplora"], false);
  await act(async () => item("wallet-sync-failed")!.click());

  await show([], true);
  expect(item("wallet-sync-failed")).toBeNull();
  expect(item("wallet-sync-panel")).toBeNull();
  expect(item("wallet-sync-retrying")).not.toBeNull();

  await show([], false);
  expect(container.textContent).toBe("");

  await show(["Failed again"], false);
  expect(item("wallet-sync-failed")).not.toBeNull();
  expect(item("wallet-sync-panel")).toBeNull();
});

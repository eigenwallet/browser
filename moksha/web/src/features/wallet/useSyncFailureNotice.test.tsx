// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  SYNC_FAILURE_NOTICE_MS,
  shortSyncError,
  useSyncFailureNotice,
} from "./useSyncFailureNotice";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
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
  vi.useRealTimers();
});

function Probe({
  failure,
  syncing,
}: {
  failure: string | null;
  syncing: boolean;
}) {
  const notice = useSyncFailureNotice({ failure, syncing });
  return <>{notice == null ? "" : `${notice.round}:${notice.error}`}</>;
}

async function show(failure: string | null, syncing: boolean): Promise<void> {
  await act(async () =>
    root.render(<Probe failure={failure} syncing={syncing} />),
  );
}

async function pass(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

it("shows a failed Bitcoin scan and drops it after the wait", async () => {
  await show(null, false);
  expect(container.textContent).toBe("");

  await show("esplora said 503", false);
  expect(container.textContent).toBe("1:esplora said 503");

  await pass(SYNC_FAILURE_NOTICE_MS - 1);
  expect(container.textContent).toBe("1:esplora said 503");

  await pass(1);
  expect(container.textContent).toBe("");
});

it("drops the notice as soon as a Bitcoin scan succeeds", async () => {
  await show("esplora said 503", false);
  await show(null, true);
  expect(container.textContent).toBe("1:esplora said 503");

  await show(null, false);
  expect(container.textContent).toBe("");

  await pass(SYNC_FAILURE_NOTICE_MS);
  expect(container.textContent).toBe("");
});

it("shows the same error again when a later Bitcoin scan fails too", async () => {
  await show("esplora said 503", false);
  await show(null, true);
  await show("esplora said 503", false);
  expect(container.textContent).toBe("2:esplora said 503");

  await pass(SYNC_FAILURE_NOTICE_MS - 1);
  expect(container.textContent).toBe("2:esplora said 503");
  await pass(1);
  expect(container.textContent).toBe("");
});

it("keeps one failure once, however often the state is read", async () => {
  await show("esplora said 503", false);
  await show("esplora said 503", false);
  expect(container.textContent).toBe("1:esplora said 503");

  await pass(SYNC_FAILURE_NOTICE_MS);
  expect(container.textContent).toBe("");

  await show("esplora said 503", false);
  expect(container.textContent).toBe("");
});

it("shortens an error to one line, on a word", () => {
  expect(shortSyncError("Esplora refused")).toBe("Esplora refused");
  expect(shortSyncError("Esplora refused\nand the backup too")).toBe(
    "Esplora refused",
  );

  const long =
    "Esplora did not answer a chain sync within 180s, and no other backend is left to ask (https://blockstream.info/testnet/api)";
  const short = shortSyncError(long);
  expect(short).toBe(
    "Esplora did not answer a chain sync within 180s, and no other backend is left to ask…",
  );
  expect(short.length).toBeLessThan(long.length);
});

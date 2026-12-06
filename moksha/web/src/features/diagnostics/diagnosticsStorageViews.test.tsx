// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import {
  DocumentRole,
  StorageIssueReason,
  StorageIssueSeverity,
  StorageKeyClass,
  type DocumentDiagnostics,
  type StorageDiagnostics,
} from "gui-shared/models";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  StorageBridgeTelemetry,
  StorageClassTelemetry,
  StorageError,
} from "@/background/extensionStorage";
import type { BrowserStorageDiagnostics } from "@/protocol/storageDiagnostics";
import { engineEvent } from "@/protocol/engineEvent";
import {
  readBrowserStorageDiagnostics,
  requestStorageDiagnostics,
} from "@/engine-client/engine";
import engineQueriesReducer, {
  engineQueryFailed,
  engineQueryRequested,
} from "@/state/engineQueriesSlice";
import { engineResourcesSlice } from "./engineResourcesSlice";
import {
  StoragePane,
  storageStatus,
  useStorageDiagnostics,
} from "./diagnosticsStorageViews";

vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("@/engine-client/engine", () => ({
  requestStorageDiagnostics: vi.fn(),
  readBrowserStorageDiagnostics: vi.fn(),
}));

function lane(
  overrides: Partial<StorageClassTelemetry> = {},
): StorageClassTelemetry {
  return {
    queueDepth: 0,
    inFlight: 0,
    completed: 4,
    failed: 0,
    retries: 0,
    timeouts: 0,
    lastLatencyMs: 3,
    maxLatencyMs: 9,
    lastWrite: "succeeded",
    ...overrides,
  };
}

function browser(
  overrides: Partial<StorageBridgeTelemetry> = {},
): BrowserStorageDiagnostics {
  return {
    telemetry: {
      file: lane(),
      cache: lane(),
      keySizes: { "file:eigenwallet-seeds.automerge": 2048 },
      recentErrors: [],
      ...overrides,
    },
    estimate: { usage: 1_048_576, quota: 10_485_760 },
    logs: { lines: 120, maxLines: 10_000, chunks: 1, bytes: 8192 },
  };
}

function storedDocument(
  overrides: Partial<DocumentDiagnostics> = {},
): DocumentDiagnostics {
  return {
    role: DocumentRole.Swaps,
    file: "eigenwallet-browser-swaps-testnet-abc.automerge",
    bytes: 4096,
    durable: true,
    unflushed_bytes: 0,
    records: 3,
    changes: 3,
    ours_changes: 2,
    skipped_blobs: 0,
    heads: 1,
    missing_deps: 0,
    ...overrides,
  };
}

function engine(
  overrides: Partial<StorageDiagnostics> = {},
): StorageDiagnostics {
  return {
    documents: [storedDocument()],
    restore_journal: { type: "Empty" },
    swap_issues: [],
    ...overrides,
  };
}

const RECENT_ERROR: StorageError = {
  kind: "browser",
  timestampMs: 0,
  operation: "set",
  key: "file:eigenwallet-seeds.automerge",
  message: "QuotaExceededError",
};

describe("storageStatus", () => {
  it.each([
    {
      engineState: engine({ documents: [storedDocument({ durable: false })] }),
      bridge: null,
      tone: "error",
    },
    {
      engineState: engine({
        swap_issues: [
          {
            key_class: StorageKeyClass.DocumentKey,
            reason: StorageIssueReason.MalformedKey,
            severity: StorageIssueSeverity.Blocked,
          },
        ],
      }),
      bridge: null,
      tone: "error",
    },
    {
      engineState: null,
      bridge: browser({ file: lane({ lastWrite: "failed" }) }),
      tone: "error",
    },
    {
      engineState: null,
      bridge: browser({ cache: lane({ lastWrite: "failed" }) }),
      tone: "error",
    },
    {
      engineState: null,
      bridge: browser({ recentErrors: [RECENT_ERROR] }),
      tone: "warning",
    },
    {
      engineState: null,
      bridge: browser({ file: lane({ retries: 1 }) }),
      tone: "warning",
    },
    {
      engineState: null,
      bridge: browser({ cache: lane({ timeouts: 1 }) }),
      tone: "warning",
    },
    {
      engineState: engine({ documents: [storedDocument({ missing_deps: 1 })] }),
      bridge: null,
      tone: "warning",
    },
    {
      engineState: engine({
        restore_journal: { type: "Committed", content: { bytes: 9 } },
      }),
      bridge: null,
      tone: "warning",
    },
    {
      engineState: engine({
        swap_issues: [
          {
            swap_id: "11111111-1111-1111-1111-111111111111",
            key_class: StorageKeyClass.PeerAddress,
            reason: StorageIssueReason.ConcurrentValues,
            severity: StorageIssueSeverity.Warning,
          },
        ],
      }),
      bridge: browser(),
      tone: "success",
    },
    {
      engineState: engine({
        restore_journal: { type: "Staged", content: { bytes: 9 } },
      }),
      bridge: browser(),
      tone: "success",
    },
    { engineState: null, bridge: null, tone: "disabled" },
  ])("is $tone for case %#", ({ engineState, bridge, tone }) => {
    expect(storageStatus(engineState, bridge).tone).toBe(tone);
  });

  it("names an active problem before a recovered error", () => {
    const status = storageStatus(
      engine({
        documents: [storedDocument({ durable: false, missing_deps: 1 })],
      }),
      browser({ recentErrors: [RECENT_ERROR] }),
    );

    expect(status).toEqual({ tone: "error", summary: "1 document not stored" });
  });
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.mocked(requestStorageDiagnostics).mockClear();
  vi.mocked(readBrowserStorageDiagnostics).mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function makeStore() {
  return configureStore({
    reducer: {
      engineQueries: engineQueriesReducer,
      engineResources: engineResourcesSlice.reducer,
    },
  });
}

function Polled() {
  return <StoragePane storage={useStorageDiagnostics(true)} />;
}

async function render(store = makeStore()) {
  await act(async () =>
    root.render(
      <Provider store={store}>
        <Polled />
      </Provider>,
    ),
  );
  return store;
}

const byTestId = (id: string) =>
  container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

it("shows the storage state with no control that changes it", async () => {
  vi.mocked(readBrowserStorageDiagnostics).mockResolvedValue(
    browser({ file: lane({ retries: 2 }), recentErrors: [RECENT_ERROR] }),
  );
  const store = await render();
  await act(async () => {
    store.dispatch(
      engineEvent({
        channelName: "StorageDiagnostics",
        event: engine({
          documents: [
            storedDocument({
              role: DocumentRole.Seeds,
              file: "eigenwallet-seeds.automerge",
            }),
            storedDocument({
              durable: false,
              unflushed_bytes: 512,
              last_flush_error: "QuotaExceededError",
            }),
          ],
          restore_journal: { type: "Committed", content: { bytes: 2048 } },
          swap_issues: [
            {
              swap_id: "11111111-1111-1111-1111-111111111111",
              key_class: StorageKeyClass.StateEntry,
              reason: StorageIssueReason.InvalidState,
              severity: StorageIssueSeverity.Blocked,
            },
          ],
        }),
      }),
    );
  });

  const pane = byTestId("storage-pane")!;
  const text = pane.textContent;
  expect(text).toContain("1.0 MiB");
  expect(text).toContain("10.0 MiB");
  expect(text).toContain("Remembered seeds");
  expect(text).toContain("Swaps of the open wallet");
  expect(text).toContain("No. 512 B wait for storage.");
  expect(text).toContain("Committed, not finished (2.0 KiB)");
  expect(text).toContain("QuotaExceededError");
  expect(text).toContain("state entry: invalid swap state");
  expect(text).toContain("Blocks the swap");
  expect(
    pane.querySelectorAll("button, a, input, select, [role=button]"),
  ).toHaveLength(0);
});

it("keeps the extension's storage state when the engine cannot answer", async () => {
  vi.mocked(readBrowserStorageDiagnostics).mockResolvedValue(browser());
  const store = await render();
  await act(async () => {
    store.dispatch(
      engineEvent({ channelName: "StorageDiagnostics", event: engine() }),
    );
    store.dispatch(
      engineQueryRequested({ key: "storageDiagnostics", requestId: "q" }),
    );
    store.dispatch(
      engineQueryFailed({
        key: "storageDiagnostics",
        requestId: "q",
        error: "The engine has stopped",
      }),
    );
  });

  expect(byTestId("storage-engine-failure")?.textContent).toContain(
    "The engine has stopped",
  );
  expect(byTestId("storage-quota")).not.toBeNull();
  expect(byTestId("storage-bridge")).not.toBeNull();
  expect(byTestId("storage-document-swaps")).toBeNull();
  expect(byTestId("storage-pane")?.querySelectorAll("[role=progressbar]")).toHaveLength(0);
  expect(byTestId("storage-recent-errors")).toBeNull();
});

it("shows at most the five most recent storage errors, newest first", async () => {
  const recentErrors = Array.from({ length: 7 }, (_, index): StorageError => ({
    kind: index === 6 ? "timeout" : "browser",
    timestampMs: 1_700_000_000_000 + index * 1_000,
    operation: "set",
    key: `file:wallet-${index}`,
    message: `Error #${index}`,
  }));
  vi.mocked(readBrowserStorageDiagnostics).mockResolvedValue(
    browser({ recentErrors }),
  );
  await render();

  const block = byTestId("storage-recent-errors")!;
  expect(block).not.toBeNull();
  expect(block.textContent).not.toContain("Error #0");
  expect(block.textContent).not.toContain("Error #1");
  expect(block.textContent).toContain("Error #2");
  expect(block.textContent).toContain("Error #6");
  expect(block.textContent!.indexOf("Error #6")).toBeLessThan(
    block.textContent!.indexOf("Error #2"),
  );
  expect(block.firstElementChild?.textContent).toContain("· timeout ·");
  expect(block.lastElementChild?.textContent).toContain("· browser ·");
});

it("reads both sources every two seconds while it shows", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  vi.mocked(readBrowserStorageDiagnostics).mockResolvedValue(browser());
  await render();
  expect(requestStorageDiagnostics).toHaveBeenCalledTimes(1);
  expect(readBrowserStorageDiagnostics).toHaveBeenCalledTimes(1);

  await act(async () => vi.advanceTimersByTimeAsync(4_000));
  expect(requestStorageDiagnostics).toHaveBeenCalledTimes(3);
  expect(readBrowserStorageDiagnostics).toHaveBeenCalledTimes(3);

  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => vi.advanceTimersByTimeAsync(4_000));
  expect(requestStorageDiagnostics).toHaveBeenCalledTimes(3);
});

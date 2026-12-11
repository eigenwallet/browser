// @vitest-environment jsdom
import {
  type ConfiguredSyncSummary,
  type SyncChangeset,
  type SyncLocalState,
  type SyncReplicaCoverage,
  type SyncServerSummary,
  SyncStartupTargetState,
} from "gui-shared/models";
import { createTheme } from "@mui/material";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { EngineQueryFailureAlert } from "@/shared/ui/EngineQueryFailureAlert";
import {
  SYNC_ROWS_PER_PAGE,
  SyncSummaryFailureAlert,
  SyncSummaryTable,
} from "./storageSyncViews";

const palette = createTheme().palette;

const rgb = (hex: string) =>
  `rgb(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;

vi.mock("gui-shared/components", async () => ({
  ...(await import("@/shared/test/testSupport")).displayComponents,
  ActionableMonospaceTextBox: ({ content }: { content: string }) => (
    <span data-testid="copyable-text">{content}</span>
  ),
}));

describe("SyncSummaryTable", () => {
  const authored: SyncLocalState = {
    type: "Applied",
    content: { authored_here: true, received_remotely: false },
  };

  it.each<
    [string, SyncLocalState, Partial<SyncReplicaCoverage>, string | null]
  >([
    [
      "Pending download",
      { type: "Missing", content: { source_count: 1 } },
      {},
      null,
    ],
    [
      "Downloading",
      {
        type: "Downloading",
        content: { from_server_id: "server-a", source_count: 2 },
      },
      {},
      null,
    ],
    [
      "Downloaded and applied",
      {
        type: "Applied",
        content: { authored_here: false, received_remotely: true },
      },
      {},
      null,
    ],
    [
      "Pending upload",
      authored,
      { confirmed_targets: 0, missing_targets: 1 },
      "0/1 uploaded",
    ],
    [
      "Uploading",
      authored,
      { confirmed_targets: 0, uploading_targets: 1 },
      null,
    ],
    ["Uploaded", authored, {}, null],
    ["Skipped", { type: "Skipped" }, {}, null],
    [
      "Replication unconfirmed",
      authored,
      { confirmed_targets: 0, unconfirmed_targets: 1 },
      null,
    ],
    [
      "Pending upload (1/4 uploaded, 1 unconfirmed)",
      authored,
      {
        confirmed_targets: 1,
        configured_targets: 4,
        missing_targets: 2,
        unconfirmed_targets: 1,
      },
      null,
    ],
    [
      "Uploading (1/4 uploaded, 1 unconfirmed)",
      authored,
      {
        confirmed_targets: 1,
        configured_targets: 4,
        missing_targets: 1,
        uploading_targets: 1,
        unconfirmed_targets: 1,
      },
      null,
    ],
    [
      "Replication unconfirmed (1/4 uploaded, 3 unconfirmed)",
      authored,
      { confirmed_targets: 1, configured_targets: 4, unconfirmed_targets: 3 },
      null,
    ],
    [
      "Replicated to all 4 targets",
      authored,
      { confirmed_targets: 4, configured_targets: 4 },
      null,
    ],
  ])("labels a change %s", (label, local, replicas, absent) => {
    const markup = renderToStaticMarkup(
      <SyncSummaryTable
        summary={configuredSummary([syncRow("change", local, replicas)])}
        page={0}
        onPageChange={() => {}}
        noSwapStarted={false}
      />,
    );

    expect(markup).toContain(label);
    if (absent !== null) expect(markup).not.toContain(absent);
  });

  it("renders healthy, unavailable, and integrity-failure server health", () => {
    const servers: SyncServerSummary[] = [
      {
        server_id: "healthy",
        whitelist_pending: false,
        quota_exceeded: false,
        url: "https://healthy.example/",
        health: { type: "Healthy", content: { confirmed_at_ms: 1 } },
        startup: SyncStartupTargetState.Confirmed,
      },
      {
        server_id: "offline",
        whitelist_pending: true,
        quota_exceeded: true,
        url: "https://offline.example/",
        health: {
          type: "Unavailable",
          content: {
            failure: {
              reason: { type: "Timeout" },
              message: "request timed out",
            },
            retry_attempt: 2,
            retry_in_ms: 1_500,
            last_confirmation: { type: "Never" },
          },
        },
        startup: SyncStartupTargetState.Unconfirmed,
      },
      {
        server_id: "corrupt",
        whitelist_pending: false,
        quota_exceeded: false,
        url: "https://corrupt.example/",
        health: {
          type: "Untrusted",
          content: {
            failure: {
              reason: { type: "Integrity" },
              message: "body hash did not match",
            },
            last_confirmation: {
              type: "At",
              content: { confirmed_at_ms: 2 },
            },
          },
        },
        startup: SyncStartupTargetState.Unconfirmed,
      },
    ];
    const summary = configuredSummary([], {
      servers,
      startup: {
        confirmed_targets: 1,
        configured_targets: 3,
        missing_targets: 0,
        unconfirmed_targets: 2,
      },
    });

    const markup = renderToStaticMarkup(
      <SyncSummaryTable
        summary={summary}
        page={0}
        onPageChange={() => {}}
        noSwapStarted={false}
      />,
    );

    expect(markup).toContain("https://healthy.example/");
    expect(markup).toContain("Healthy");
    expect(markup).toContain("Unavailable · retry 2 in 1.5 seconds");
    expect(markup).toContain("Request timeout: request timed out");
    expect(markup).toContain("Untrusted · Integrity failure");
    expect(markup).toContain("body hash did not match");
  });

  it("renders expandable per-server replica evidence", () => {
    const servers: SyncServerSummary[] = [
      {
        server_id: "a",
        whitelist_pending: false,
        quota_exceeded: false,
        url: "https://a.example/",
        health: { type: "Healthy", content: { confirmed_at_ms: 3 } },
        startup: SyncStartupTargetState.Confirmed,
      },
      {
        server_id: "b",
        whitelist_pending: false,
        quota_exceeded: false,
        url: "https://b.example/",
        health: { type: "Healthy", content: { confirmed_at_ms: 4 } },
        startup: SyncStartupTargetState.Missing,
      },
    ];
    const row = syncRow(
      "detailed",
      {
        type: "Applied",
        content: { authored_here: false, received_remotely: true },
      },
      {
        confirmed_targets: 1,
        configured_targets: 2,
        missing_targets: 1,
      },
    );
    row.servers = [
      {
        server_id: "a",
        state: {
          type: "Present",
          content: { server_created_at_ms: 2, confirmed_at_ms: 3 },
        },
      },
      { server_id: "b", state: { type: "Missing" } },
    ];
    const summary = configuredSummary([row], { servers });

    const markup = renderToStaticMarkup(
      <SyncSummaryTable
        summary={summary}
        page={0}
        onPageChange={() => {}}
        noSwapStarted={false}
      />,
    );

    expect(markup).toContain("Server details");
    expect(markup).toContain("https://a.example/: Present");
    expect(markup).toContain("https://b.example/: Missing");
    expect(markup).toContain("Downloaded and applied");
  });

  it("reaches the last row of a summary with more than one hundred rows", () => {
    const rows = Array.from(
      { length: SYNC_ROWS_PER_PAGE * 10 + 1 },
      (_, index) =>
        syncRow(`blob-${index.toString().padStart(2, "0")}`, {
          type: "Applied",
          content: { authored_here: true, received_remotely: false },
        }),
    );
    const summary = configuredSummary(rows);

    const first = renderToStaticMarkup(
      <SyncSummaryTable
        summary={summary}
        page={0}
        onPageChange={() => {}}
        noSwapStarted={false}
      />,
    );
    const last = renderToStaticMarkup(
      <SyncSummaryTable
        summary={summary}
        page={10}
        onPageChange={() => {}}
        noSwapStarted={false}
      />,
    );

    for (const row of rows.slice(0, SYNC_ROWS_PER_PAGE)) {
      expect(first).toContain(`title="${row.blob_id}"`);
      expect(last).not.toContain(`title="${row.blob_id}"`);
    }
    expect(first).not.toContain(`title="${rows[100].blob_id}"`);
    expect(last).toContain(`title="${rows[100].blob_id}"`);
    expect(first).toContain("Page 1 of 11");
    expect(last).toContain("Page 11 of 11");
  });
});

describe("synchronization failures", () => {
  it.each([
    [
      "a rejected query instead of its empty data value",
      () => (
        <EngineQueryFailureAlert
          status={{ type: "failed", error: "actor stopped" }}
          title="Could not read synchronization state"
        />
      ),
      "actor stopped",
    ],
    [
      "nothing for a query that succeeded",
      () => (
        <EngineQueryFailureAlert
          status={{ type: "ready" }}
          title="Could not read synchronization state"
        />
      ),
      null,
    ],
    [
      "an operational sync failure emitted during backoff",
      () => (
        <SyncSummaryFailureAlert
          summary={{
            type: "Failed",
            content: { error: "Could not upload wallet changes: offline" },
          }}
        />
      ),
      "Could not upload wallet changes: offline",
    ],
  ])("renders %s", (_name, render, error) => {
    const alert = new DOMParser()
      .parseFromString(renderToStaticMarkup(render()), "text/html")
      .querySelector('[role="alert"]');
    if (error === null) {
      expect(alert).toBeNull();
      return;
    }
    expect(alert?.textContent).toContain(error);
  });
});

function configuredSummary(
  rows: ConfiguredSyncSummary["rows"],
  overrides: Partial<Omit<ConfiguredSyncSummary, "rows">> = {},
): ConfiguredSyncSummary {
  return {
    servers: [],
    startup: {
      confirmed_targets: 1,
      configured_targets: 1,
      missing_targets: 0,
      unconfirmed_targets: 0,
    },
    rows,
    ...overrides,
  };
}

function syncRow(
  blob_id: string,
  local: SyncLocalState,
  replicas: Partial<SyncReplicaCoverage> = {},
): SyncChangeset {
  return {
    blob_id,
    created_at_ms: 7,
    encrypted_size_bytes: 42,
    local,
    replicas: {
      confirmed_targets: 1,
      configured_targets: 1,
      missing_targets: 0,
      uploading_targets: 0,
      unconfirmed_targets: 0,
      ...replicas,
    },
    servers: [],
  };
}

describe("Sync server cards", () => {
  const server: SyncServerSummary = {
    server_id: "waiting",
    url: "https://sync.example",
    whitelist_pending: true,
    quota_exceeded: false,
    health: { type: "Healthy", content: { confirmed_at_ms: 1 } },
    startup: SyncStartupTargetState.Missing,
  };

  const render = (overrides: Partial<SyncServerSummary> = {}) => {
    const markup = renderToStaticMarkup(
      <SyncSummaryTable
        summary={configuredSummary([], {
          servers: [
            { ...server, server_id: "healthy", whitelist_pending: false },
            { ...server, ...overrides },
          ],
        })}
        page={0}
        onPageChange={() => {}}
        noSwapStarted={false}
      />,
    );
    return new DOMParser().parseFromString(markup, "text/html");
  };

  it.each<[boolean, Partial<SyncServerSummary>, string, string]>([
    [true, {}, "Waiting for whitelist", palette.info.main],
    [false, {}, "Waiting for whitelist", palette.warning.main],
    [
      true,
      { quota_exceeded: true },
      "Upload or storage limit reached",
      palette.warning.main,
    ],
  ])(
    "with no swap started %s, labels a server %o as %s in %s",
    async (noSwapStarted, overrides, text, colour) => {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () =>
          root.render(
            <SyncSummaryTable
              summary={configuredSummary([], {
                servers: [{ ...server, ...overrides }],
              })}
              page={0}
              onPageChange={() => {}}
              noSwapStarted={noSwapStarted}
            />,
          ),
        );
        const label = [...container.querySelectorAll("span")].find(
          (span) => span.textContent === text,
        )!;
        expect(getComputedStyle(label).color).toBe(rgb(colour));
        expect(
          container.querySelector('[data-testid="sync-whitelist-pending"]'),
        ).not.toBeNull();
      } finally {
        await act(async () => root.unmount());
        container.remove();
        vi.unstubAllGlobals();
      }
    },
  );

  it.each<[Partial<SyncServerSummary>, string | null, string | null]>([
    [
      {},
      "sync-whitelist-pending",
      "will likely admit your wallet to the whitelist once you’ve started a swap",
    ],
    [
      { whitelist_pending: false, quota_exceeded: true },
      "sync-quota-exceeded",
      "This sync server refused a change",
    ],
    [{ whitelist_pending: false }, null, null],
  ])(
    "attaches a server's notice %o only to its card",
    (overrides, noticeTestId, text) => {
      const document = render(overrides);
      expect(document.querySelector('[role="alert"]')).toBeNull();
      expect(
        document.querySelector('[data-testid="sync-server-healthy"]')!
          .textContent,
      ).not.toContain("whitelist");
      if (noticeTestId === null) {
        expect(
          document.querySelector('[data-testid="sync-quota-exceeded"]'),
        ).toBeNull();
        expect(
          document.querySelector('[data-testid="sync-whitelist-pending"]'),
        ).toBeNull();
        return;
      }
      const notice = document.querySelector(`[data-testid="${noticeTestId}"]`)!;
      expect(notice.closest("article")!.getAttribute("data-testid")).toBe(
        "sync-server-waiting",
      );
      expect(notice.textContent).toContain(text);
    },
  );
});

// @vitest-environment jsdom
import {
  StorageIssueReason,
  StorageKeyClass,
  type ConfiguredSyncSummary,
  type ResumableSwap,
  type SyncChangeset,
  type SyncLocalState,
  type SyncReplicaCoverage,
  type SyncServerSummary,
  SyncStartupTargetState,
} from "gui-shared/models";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  ResumableSwapRows,
  EngineQueryFailureAlert,
  SYNC_ROWS_PER_PAGE,
  SyncSummaryFailureAlert,
  SyncSummaryTable,
} from "./storageSyncViews";

vi.mock("gui-shared/components", () => ({
  ActionableMonospaceTextBox: ({ content }: { content: string }) => (
    <span data-testid="copyable-text">{content}</span>
  ),
  SatsAmount: ({ amount }: { amount: number }) => <span>{amount} sats</span>,
  PiconeroAmount: ({ amount }: { amount: number }) => (
    <span>{amount} piconero</span>
  ),
}));

describe("ResumableSwapRows", () => {
  it("renders ready and blocked decisions but only gives ready swaps an action", () => {
    const entries: ResumableSwap[] = [
      {
        type: "Ready",
        content: {
          swap_id: "ready-swap",
          btc_amount: 100_000,
          xmr_amount: 2_000_000_000_000,
          btc_lock_fee: 1_000,
          cancel_timelock: 20,
          punish_timelock: 40,
          state_name: "btc is locked",
          updated_at: "2026-08-10 12:00:00 UTC",
          warnings: [
            {
              key_class: StorageKeyClass.MakerPeer,
              reason: StorageIssueReason.ConcurrentValues,
            },
          ],
        },
      },
      {
        type: "Blocked",
        content: {
          swap_id: "blocked-swap",
          key_class: StorageKeyClass.StateEntry,
          reason: StorageIssueReason.InvalidState,
        },
      },
    ];

    const markup = renderToStaticMarkup(
      <ResumableSwapRows
        entries={entries}
        now={Date.parse("2026-08-10T13:00:00Z")}
        renderResume={(swap) => <button>Resume {swap.swap_id}</button>}
      />,
    );

    expect(markup).toContain("ready-swap");
    expect(markup).toContain("blocked-swap");
    expect(markup).toContain("Resume ready-swap");
    expect(markup).not.toContain("Resume blocked-swap");
    expect(markup).toContain("Replicated storage warning");
    expect(markup).toContain("Swap cannot be resumed");
    expect(markup).toContain("state entry: invalid swap state");
  });
});

describe("SyncSummaryTable", () => {
  it("renders every transfer status supplied by the engine", () => {
    const rows = [
      syncRow("pending-download", {
        type: "Missing",
        content: { source_count: 1 },
      }),
      syncRow("downloading", {
        type: "Downloading",
        content: { from_server_id: "server-a", source_count: 2 },
      }),
      syncRow("downloaded", {
        type: "Applied",
        content: { authored_here: false, received_remotely: true },
      }),
      syncRow(
        "pending-upload",
        {
          type: "Applied",
          content: { authored_here: true, received_remotely: false },
        },
        { confirmed_targets: 0, missing_targets: 1 },
      ),
      syncRow(
        "uploading",
        {
          type: "Applied",
          content: { authored_here: true, received_remotely: false },
        },
        { confirmed_targets: 0, uploading_targets: 1 },
      ),
      syncRow("uploaded", {
        type: "Applied",
        content: { authored_here: true, received_remotely: false },
      }),
      syncRow("skipped", { type: "Skipped" }),
      syncRow(
        "unconfirmed",
        {
          type: "Applied",
          content: { authored_here: true, received_remotely: false },
        },
        { confirmed_targets: 0, unconfirmed_targets: 1 },
      ),
    ];
    const summary = configuredSummary(rows);

    const markup = renderToStaticMarkup(
      <SyncSummaryTable summary={summary} page={0} onPageChange={() => {}} />,
    );

    for (const label of [
      "Pending download",
      "Downloading",
      "Downloaded and applied",
      "Pending upload",
      "Uploading",
      "Uploaded",
      "Skipped",
      "Replication unconfirmed",
    ]) {
      expect(markup).toContain(label);
    }
  });

  it("keeps configured targets in counts and marks unreachable evidence unconfirmed", () => {
    const applied: SyncLocalState = {
      type: "Applied",
      content: { authored_here: true, received_remotely: false },
    };
    const summary = configuredSummary([
      syncRow("pending", applied, {
        confirmed_targets: 1,
        configured_targets: 4,
        missing_targets: 2,
        unconfirmed_targets: 1,
      }),
      syncRow("uploading", applied, {
        confirmed_targets: 1,
        configured_targets: 4,
        missing_targets: 1,
        uploading_targets: 1,
        unconfirmed_targets: 1,
      }),
      syncRow("unknown", applied, {
        confirmed_targets: 1,
        configured_targets: 4,
        unconfirmed_targets: 3,
      }),
      syncRow("complete", applied, {
        confirmed_targets: 4,
        configured_targets: 4,
      }),
    ]);

    const markup = renderToStaticMarkup(
      <SyncSummaryTable summary={summary} page={0} onPageChange={() => {}} />,
    );

    expect(markup).toContain("Pending upload (1/4 uploaded, 1 unconfirmed)");
    expect(markup).toContain("Uploading (1/4 uploaded, 1 unconfirmed)");
    expect(markup).toContain(
      "Replication unconfirmed (1/4 uploaded, 3 unconfirmed)",
    );
    expect(markup).toContain("Replicated to all 4 targets");
  });

  it("omits the degenerate count for one configured server", () => {
    const summary = configuredSummary([
      syncRow(
        "single-pending",
        {
          type: "Applied",
          content: { authored_here: true, received_remotely: false },
        },
        { confirmed_targets: 0, missing_targets: 1 },
      ),
    ]);

    const markup = renderToStaticMarkup(
      <SyncSummaryTable summary={summary} page={0} onPageChange={() => {}} />,
    );

    expect(markup).toContain("Pending upload");
    expect(markup).not.toContain("0/1 uploaded");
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
      <SyncSummaryTable summary={summary} page={0} onPageChange={() => {}} />,
    );

    expect(markup).toContain("https://healthy.example/");
    expect(markup).toContain("Healthy");
    expect(markup).toContain("Unavailable · retry 2 in 1.5 seconds");
    expect(markup).toContain("Request timeout: request timed out");
    expect(markup).toContain("Untrusted · Integrity failure");
    expect(markup).toContain("body hash did not match");
    expect(markup).not.toContain("Local wallet changes remain durable");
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
      <SyncSummaryTable summary={summary} page={0} onPageChange={() => {}} />,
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
      <SyncSummaryTable summary={summary} page={0} onPageChange={() => {}} />,
    );
    const last = renderToStaticMarkup(
      <SyncSummaryTable summary={summary} page={10} onPageChange={() => {}} />,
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
  it("renders a rejected query instead of its empty data value", () => {
    const markup = renderToStaticMarkup(
      <EngineQueryFailureAlert
        status={{ type: "failed", error: "actor stopped" }}
        title="Could not read synchronization state"
      />,
    );

    expect(markup).toContain("Could not read synchronization state");
    expect(markup).toContain("actor stopped");
  });

  it("renders an operational sync failure emitted during backoff", () => {
    const markup = renderToStaticMarkup(
      <SyncSummaryFailureAlert
        summary={{
          type: "Failed",
          content: { error: "Could not upload wallet changes: offline" },
        }}
      />,
    );

    expect(markup).toContain("Wallet synchronization failed");
    expect(markup).toContain("Could not upload wallet changes: offline");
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
        summary={configuredSummary([], { servers: [
          { ...server, server_id: "healthy", whitelist_pending: false },
          { ...server, ...overrides },
        ] })}
        page={0}
        onPageChange={() => {}}
      />,
    );
    return new DOMParser().parseFromString(markup, "text/html");
  };

  it("attaches the whitelist explanation only to the affected server", () => {
    const document = render();
    const card = document.querySelector('[data-testid="sync-server-waiting"]')!;
    expect(card.tagName).toBe("ARTICLE");
    expect(card.textContent).toContain("will likely admit your wallet to the whitelist once you’ve started a swap");
    expect(card.querySelector('[data-testid="sync-whitelist-pending"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="sync-server-healthy"]')!.textContent).not.toContain("whitelist");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Your keys stay on this device");
  });

  it("attaches upload limits to the affected card and clears resolved notices", () => {
    const document = render({ whitelist_pending: false, quota_exceeded: true });
    const notice = document.querySelector('[data-testid="sync-quota-exceeded"]')!;
    expect(notice.closest("article")!.getAttribute("data-testid")).toBe("sync-server-waiting");
    expect(notice.textContent).toContain("This sync server refused a change");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    const resolved = render({ whitelist_pending: false });
    expect(resolved.querySelector('[data-testid="sync-quota-exceeded"]')).toBeNull();
    expect(resolved.querySelector('[data-testid="sync-whitelist-pending"]')).toBeNull();
  });
});

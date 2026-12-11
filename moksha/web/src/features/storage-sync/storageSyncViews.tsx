import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from "@mui/material";
import {
  type ConfiguredSyncSummary,
  type SyncChangeset,
  type SyncReplicaState,
  type SyncServerFailureReason,
  type SyncServerSummary,
  SyncStartupTargetState,
  type SyncSummary,
} from "gui-shared/models";
import type { ReactNode } from "react";

export const SYNC_ROWS_PER_PAGE = 10;

export function waitsOnlyForWhitelist(server: SyncServerSummary): boolean {
  return (
    server.health.type === "Healthy" &&
    !server.quota_exceeded &&
    server.whitelist_pending
  );
}

export function SyncSummaryFailureAlert({ summary }: { summary: SyncSummary }) {
  if (summary.type !== "Failed") {
    return null;
  }

  return (
    <Alert severity="error" data-testid="sync-failed">
      <AlertTitle>Wallet synchronization failed</AlertTitle>
      {summary.content.error}
    </Alert>
  );
}

function SyncChangesetStatusLabel({ row }: { row: SyncChangeset }) {
  const replicaCount = formatReplicaCount(row);
  switch (row.local.type) {
    case "Missing":
      return (
        <Status color="warning.main">
          Pending download
          {row.local.content.source_count > 1
            ? ` (${row.local.content.source_count} sources)`
            : ""}
        </Status>
      );
    case "Downloading":
      return (
        <Status color="info.main">
          Downloading
          {row.local.content.source_count > 1
            ? ` (${row.local.content.source_count} sources)`
            : ""}
        </Status>
      );
    case "Skipped":
      return <Status color="text.secondary">Skipped</Status>;
    case "Applied":
      if (row.replicas.uploading_targets > 0) {
        return <Status color="info.main">Uploading{replicaCount}</Status>;
      }
      if (row.replicas.missing_targets > 0) {
        return (
          <Status color="warning.main">Pending upload{replicaCount}</Status>
        );
      }
      if (row.replicas.unconfirmed_targets > 0) {
        return (
          <Status color="warning.main">
            Replication unconfirmed{replicaCount}
          </Status>
        );
      }
      if (row.replicas.configured_targets > 1) {
        return (
          <Status color="success.main">
            Replicated to all {row.replicas.configured_targets} targets
          </Status>
        );
      }
      if (row.local.content.received_remotely) {
        return <Status color="success.main">Downloaded and applied</Status>;
      }
      return <Status color="success.main">Uploaded</Status>;
  }
}

function formatReplicaCount(row: SyncChangeset): string {
  const coverage = row.replicas;
  if (coverage.configured_targets === 1) {
    return "";
  }
  const unconfirmed =
    coverage.unconfirmed_targets === 0
      ? ""
      : `, ${coverage.unconfirmed_targets} unconfirmed`;
  return ` (${coverage.confirmed_targets}/${coverage.configured_targets} uploaded${unconfirmed})`;
}

function LocalProvenance({ row }: { row: SyncChangeset }) {
  if (row.local.type !== "Applied" || row.replicas.configured_targets === 1) {
    return null;
  }
  const { authored_here, received_remotely } = row.local.content;
  const label = authored_here
    ? received_remotely
      ? "Created locally and received remotely"
      : "Created locally"
    : "Downloaded and applied";
  return (
    <Typography variant="caption" color="text.secondary" display="block">
      {label}
    </Typography>
  );
}

function syncFailureReason(reason: SyncServerFailureReason): string {
  switch (reason.type) {
    case "Timeout":
      return "Request timeout";
    case "Network":
      return "Network error";
    case "Http":
      return `HTTP ${reason.content.status}`;
    case "InvalidResponse":
      return "Invalid response";
    case "InvalidInventory":
      return "Invalid inventory";
    case "Integrity":
      return "Integrity failure";
    case "InconsistentSize":
      return "Inconsistent blob size";
    case "ListedBlobMissing":
      return "Listed blob missing";
  }
}

function lastConfirmation(server: SyncServerSummary): string {
  if (server.health.type === "Healthy") {
    return `confirmed ${new Date(server.health.content.confirmed_at_ms).toLocaleString()}`;
  }
  const confirmation = server.health.content.last_confirmation;
  switch (confirmation.type) {
    case "Never":
      return "never confirmed";
    case "At":
      return `last confirmed ${new Date(
        confirmation.content.confirmed_at_ms,
      ).toLocaleString()}`;
  }
}

function retryDelay(milliseconds: number): string {
  if (milliseconds < 1_000) {
    return `${milliseconds} ms`;
  }
  const seconds = milliseconds / 1_000;
  return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)} seconds`;
}

function SyncServerHealthLabel({
  server,
  noSwapStarted,
}: {
  server: SyncServerSummary;
  noSwapStarted: boolean;
}) {
  if (server.health.type === "Healthy" && server.quota_exceeded) {
    return (
      <Status color="warning.main">Upload or storage limit reached</Status>
    );
  }
  if (waitsOnlyForWhitelist(server)) {
    return (
      <Status color={noSwapStarted ? "info.main" : "warning.main"}>
        Waiting for whitelist
      </Status>
    );
  }
  switch (server.health.type) {
    case "Checking":
      return (
        <Status color="info.main">Checking · {lastConfirmation(server)}</Status>
      );
    case "Healthy":
      return (
        <Status color="success.main">
          Healthy · {lastConfirmation(server)}
        </Status>
      );
    case "Unavailable": {
      const { failure, retry_attempt, retry_in_ms } = server.health.content;
      return (
        <Status color="warning.main">
          Unavailable · retry {retry_attempt}{" "}
          {retry_in_ms === 0 ? "now" : `in ${retryDelay(retry_in_ms)}`} ·{" "}
          {syncFailureReason(failure.reason)}: {failure.message} ·{" "}
          {lastConfirmation(server)}
        </Status>
      );
    }
    case "Untrusted": {
      const { failure } = server.health.content;
      return (
        <Status color="error.main">
          Untrusted · {syncFailureReason(failure.reason)}: {failure.message} ·{" "}
          {lastConfirmation(server)}
        </Status>
      );
    }
  }
}

function startupTargetLabel(server: SyncServerSummary): string {
  switch (server.startup) {
    case SyncStartupTargetState.Confirmed:
      return "Startup set confirmed";
    case SyncStartupTargetState.Missing:
      return "Startup set incomplete";
    case SyncStartupTargetState.Unconfirmed:
      return "Startup set unconfirmed";
  }
}

function SyncServerHealthSummary({
  servers,
  noSwapStarted,
}: {
  servers: SyncServerSummary[];
  noSwapStarted: boolean;
}) {
  return (
    <Box
      data-testid="sync-server-health"
      sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}
    >
      {servers.map((server) => (
        <Box
          component="article"
          key={server.server_id}
          data-testid={`sync-server-${server.server_id}`}
          sx={{
            border: 1,
            borderColor: "divider",
            borderRadius: 2,
            bgcolor: "background.paper",
            overflow: "hidden",
          }}
        >
          <Box sx={{ p: 2, display: "flex", flexDirection: "column", gap: 0.75 }}>
            <Typography
              variant="body2"
              title={server.url}
              sx={{ overflowWrap: "anywhere", fontWeight: 600 }}
            >
              {server.url}
            </Typography>
            <SyncServerHealthLabel
              server={server}
              noSwapStarted={noSwapStarted}
            />
            <Typography variant="caption" color="text.secondary">
              {startupTargetLabel(server)}
            </Typography>
          </Box>
          {(server.whitelist_pending || server.quota_exceeded) && (
            <Box sx={{ px: 2, py: 1.5, borderTop: 1, borderColor: "divider", bgcolor: "action.hover" }}>
              {server.whitelist_pending && (
                <Typography variant="body2" data-testid="sync-whitelist-pending">
                  This sync server will likely admit your wallet to the whitelist
                  once you’ve started a swap. Uploads will retry automatically.
                </Typography>
              )}
              {server.quota_exceeded && (
                <Typography variant="body2" data-testid="sync-quota-exceeded" sx={{ mt: server.whitelist_pending ? 1 : 0 }}>
                  This sync server refused a change because it exceeds an upload
                  or storage limit. Some changes are not stored on this server.
                </Typography>
              )}
            </Box>
          )}
        </Box>
      ))}
    </Box>
  );
}

function replicaStateLabel(state: SyncReplicaState): string {
  switch (state.type) {
    case "Present":
      return `Present · stored ${new Date(
        state.content.server_created_at_ms,
      ).toLocaleString()} · confirmed ${new Date(
        state.content.confirmed_at_ms,
      ).toLocaleString()}`;
    case "Missing":
      return "Missing";
    case "Uploading":
      return "Uploading";
    case "Unknown":
      return "Unconfirmed while checking";
    case "Unavailable":
      return "Unconfirmed because server is unavailable";
    case "Untrusted":
      return "Unconfirmed because server is untrusted";
  }
}

function SyncReplicaDetails({
  row,
  servers,
}: {
  row: SyncChangeset;
  servers: Map<string, SyncServerSummary>;
}) {
  return (
    <details>
      <summary>Server details</summary>
      <Box component="ul" sx={{ margin: 0, paddingLeft: 2.5 }}>
        {row.servers.map((target) => {
          const server = servers.get(target.server_id);
          if (server == null) {
            throw new Error(
              `Sync row names unknown server ${target.server_id}`,
            );
          }
          return (
            <li key={target.server_id}>
              <Typography component="span" variant="caption" title={server.url}>
                {server.url}: {replicaStateLabel(target.state)}
              </Typography>
            </li>
          );
        })}
      </Box>
    </details>
  );
}

function Status({ color, children }: { color: string; children: ReactNode }) {
  return (
    <Typography
      component="span"
      variant="body2"
      color={color}
      sx={{ overflowWrap: "anywhere" }}
    >
      {children}
    </Typography>
  );
}

export function SyncSummaryTable({
  summary,
  page,
  onPageChange,
  noSwapStarted,
}: {
  summary: ConfiguredSyncSummary;
  page: number;
  onPageChange: (page: number) => void;
  noSwapStarted: boolean;
}) {
  const pageCount = Math.max(
    1,
    Math.ceil(summary.rows.length / SYNC_ROWS_PER_PAGE),
  );
  const visiblePage = Math.min(page, pageCount - 1);
  const rows = summary.rows.slice(
    visiblePage * SYNC_ROWS_PER_PAGE,
    (visiblePage + 1) * SYNC_ROWS_PER_PAGE,
  );
  const servers = new Map<string, SyncServerSummary>();
  for (const server of summary.servers) {
    if (servers.has(server.server_id)) {
      throw new Error(`Sync summary repeats server ${server.server_id}`);
    }
    servers.set(server.server_id, server);
  }

  return (
    <Box
      data-testid="sync-pane"
      sx={{ borderRadius: 3, bgcolor: "action.hover", overflow: "hidden" }}
    >
      <Box sx={{ padding: 1.5 }}>
        <SyncServerHealthSummary
          servers={summary.servers}
          noSwapStarted={noSwapStarted}
        />
      </Box>
      <TableContainer>
        <Table
          size="small"
          data-testid="sync-table"
          sx={{
            "@media (max-width: 599.95px)": {
              "& thead": { display: "none" },
              "& tbody tr": {
                display: "grid",
                gridTemplateColumns: "minmax(0, 1fr) auto",
                columnGap: 2,
                rowGap: 0.5,
                py: 1.5,
                px: 2,
                borderBottom: 1,
                borderColor: "divider",
              },
              "& tbody td": { border: 0, p: 0 },
              "& tbody td:nth-of-type(2)": { order: 1, fontWeight: 700 },
              "& tbody td:nth-of-type(3)": { order: 2 },
              "& tbody td:nth-of-type(1)": {
                order: 3,
                gridColumn: "1 / -1",
                color: "text.secondary",
              },
              "& tbody td:nth-of-type(4)": { order: 4, gridColumn: "1 / -1" },
              "& tbody td[colspan]": { gridColumn: "1 / -1" },
            },
          }}
        >
          <TableHead>
            <TableRow>
              <TableCell>Created</TableCell>
              <TableCell>Blob</TableCell>
              <TableCell align="right">Size</TableCell>
              <TableCell>Status</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={4}>No synchronized changes</TableCell>
              </TableRow>
            ) : (
              rows.map((row) => (
                <TableRow key={row.blob_id}>
                  <TableCell>
                    {new Date(row.created_at_ms).toLocaleString()}
                  </TableCell>
                  <TableCell
                    title={row.blob_id}
                    sx={{ fontFamily: "monospace" }}
                  >
                    {row.blob_id.slice(0, 12)}
                  </TableCell>
                  <TableCell align="right">
                    {row.encrypted_size_bytes} bytes
                  </TableCell>
                  <TableCell>
                    <SyncChangesetStatusLabel row={row} />
                    <LocalProvenance row={row} />
                    <SyncReplicaDetails row={row} servers={servers} />
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </TableContainer>
      <Box
        sx={{
          padding: 1.5,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 2,
        }}
      >
        <Button
          size="small"
          disabled={visiblePage === 0}
          onClick={() => onPageChange(visiblePage - 1)}
        >
          Previous
        </Button>
        <Typography variant="body2" data-testid="sync-page">
          Page {visiblePage + 1} of {pageCount}
        </Typography>
        <Button
          size="small"
          disabled={visiblePage + 1 === pageCount}
          onClick={() => onPageChange(visiblePage + 1)}
        >
          Next
        </Button>
      </Box>
    </Box>
  );
}

import { Alert, Box, Skeleton, Typography } from "@mui/material";
import { useState } from "react";
import type { SyncChangeset, SyncSummary } from "gui-shared/models";
import { requestSyncSummary } from "@/engine-client/engine";
import {
  SyncSummaryFailureAlert,
  SyncSummaryTable,
} from "@/features/storage-sync/storageSyncViews";
import { EngineQueryFailureAlert } from "@/shared/ui/EngineQueryFailureAlert";
import { useBrowserSelector } from "@/state/store";
import { selectSyncSummary } from "@/state/walletSyncSlice";
import { selectEngineQuery } from "@/state/engineQueriesSlice";
import {
  Empty,
  SkeletonTile,
  TILE_SX,
  Waiting,
  type Tone,
} from "./diagnosticsCommonViews";

function changeSynced({ local, replicas }: SyncChangeset): boolean {
  if (local.type === "Skipped") return true;
  return (
    local.type === "Applied" &&
    replicas.confirmed_targets === replicas.configured_targets
  );
}

export function syncStatus(summary: SyncSummary | null): {
  tone: Tone;
  summary: string;
} {
  switch (summary?.type) {
    case undefined:
      return { tone: "disabled", summary: "Not read yet" };
    case "NotConfigured":
      return { tone: "disabled", summary: "Not configured" };
    case "Checking":
      return { tone: "warning", summary: "Checking" };
    case "Failed":
      return { tone: "error", summary: "Failed" };
    case "Configured":
      if (
        !summary.content.servers.every(
          (server) =>
            server.health.type === "Healthy" &&
            !server.quota_exceeded &&
            !server.whitelist_pending,
        )
      )
        return { tone: "warning", summary: "Needs attention" };
      return summary.content.rows.every(changeSynced)
        ? { tone: "success", summary: "Synced" }
        : { tone: "warning", summary: "Syncing" };
  }
}

export function SyncSummaryStatus() {
  const summary = useBrowserSelector(selectSyncSummary);
  const status = useBrowserSelector((state) =>
    selectEngineQuery(state, "syncSummary"),
  );
  const [page, setPage] = useState(0);

  if (status.type === "failed") {
    return (
      <EngineQueryFailureAlert
        status={status}
        title="Could not read synchronization state"
        onRetry={requestSyncSummary}
      />
    );
  }
  if (status.type === "pending") {
    return <SyncSkeleton label="Loading sync state" />;
  }
  if (status.type === "idle") {
    return <Empty>synchronization state has not been read</Empty>;
  }
  if (summary == null) {
    return (
      <Alert severity="error">
        The synchronization query succeeded without a summary.
      </Alert>
    );
  }

  switch (summary.type) {
    case "Checking":
      return <Waiting label="Checking synchronization servers" />;
    case "Failed":
      return <SyncSummaryFailureAlert summary={summary} />;
    case "NotConfigured":
      return (
        <Box sx={TILE_SX} data-testid="sync-pane">
          <Typography variant="body2">Not configured</Typography>
        </Box>
      );
    case "Configured":
      return (
        <SyncSummaryTable
          summary={summary.content}
          page={page}
          onPageChange={setPage}
        />
      );
  }
}

function SyncSkeleton({ label }: { label: string }) {
  return (
    <SkeletonTile label={label}>
      <Typography variant="body2">
        <Skeleton variant="text" sx={{ width: "8rem" }} />
      </Typography>
    </SkeletonTile>
  );
}

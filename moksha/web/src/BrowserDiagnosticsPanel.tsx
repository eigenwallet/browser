import {
  Alert,
  Box,
  CircularProgress,
  LinearProgress,
  Skeleton,
  Typography,
} from "@mui/material";
import { useState } from "react";
import { CliLogsBox } from "gui-shared/components";
import type { MoneroScanJob } from "gui-shared/models";
import { useAppSelector, useLogScrollback } from "gui-shared/store";
import {
  requestMemoryUsage,
  requestMoneroScannerWorkload,
  requestSyncSummary,
} from "./engine";
import {
  EngineQueryFailureAlert,
  SyncPeerIdBox,
  SyncSummaryFailureAlert,
  SyncSummaryTable,
} from "./storageSyncViews";
import { useBrowserSelector } from "./store";
import EngineCrashesPanel from "./EngineCrashesPanel";
import SectionHeading from "./SectionHeading";

const TILE_SX = { p: 2, borderRadius: 3, bgcolor: "action.hover" } as const;
import DismissedSwapFailures from "./DismissedSwapFailures";

export default function BrowserDiagnosticsPanel() {
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 3 }}>
      <DismissedSwapFailures />
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: {
            xs: "minmax(0, 1fr)",
            sm: "repeat(2, minmax(0, 1fr))",
          },
          gap: 3,
        }}
      >
        <MemoryPane />
        <MoneroScanPane />
      </Box>
      <SyncSummaryPane />
      <Box
        data-testid="log-pane"
        sx={{
          minWidth: 0,
          "& *": { minWidth: 0 },
          "& [style*='white-space: nowrap']": {
            whiteSpace: "normal !important",
            overflowX: "hidden !important",
          },
          "& [role='region'] [style*='align-items: center']": {
            flexWrap: "wrap",
          },
          "& .MuiTypography-root": {
            overflowWrap: "anywhere",
            whiteSpace: "normal",
          },
        }}
      >
        <LogPane />
      </Box>
      <EngineCrashesPanel />
      <Typography
        variant="caption"
        color="text.secondary"
        data-testid="moksha-version"
      >
        Version {import.meta.env.VITE_MOKSHA_VERSION}
      </Typography>
    </Box>
  );
}

function SyncSummaryPane() {
  const peerId = useBrowserSelector(
    (state) => state.browserTaker.wallet?.peer_id,
  );

  return (
    <Section title="Sync">
      <SyncPeerIdBox peerId={peerId} />
      <SyncSummaryStatus />
    </Section>
  );
}

function SyncSummaryStatus() {
  const summary = useBrowserSelector((state) => state.browserTaker.syncSummary);
  const status = useBrowserSelector(
    (state) => state.browserTaker.syncSummaryStatus,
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

function MemoryPane() {
  const samples = useBrowserSelector((state) => state.browserTaker.memory);
  const status = useBrowserSelector((state) => state.browserTaker.memoryStatus);

  if (status.type === "failed") {
    return (
      <Section title="Engine memory">
        <EngineQueryFailureAlert
          status={status}
          title="Could not read engine memory"
          onRetry={requestMemoryUsage}
        />
      </Section>
    );
  }
  if (samples.length === 0) {
    return (
      <Section title="Engine memory">
        {status.type === "pending" ? (
          <MemorySkeleton />
        ) : (
          <Empty>engine memory has not been read</Empty>
        )}
      </Section>
    );
  }

  const latest = samples[samples.length - 1];
  return (
    <Section title="Engine memory">
      <Box sx={TILE_SX} data-testid="memory-pane">
        <Typography
          variant="h5"
          fontWeight={700}
          data-testid="memory-latest"
          sx={{ fontVariantNumeric: "tabular-nums" }}
        >
          {(latest.bytes / 1024 / 1024).toFixed(1)} MiB
        </Typography>
      </Box>
    </Section>
  );
}

function MoneroScanPane() {
  const workload = useBrowserSelector(
    (state) => state.browserTaker.moneroScannerWorkload,
  );
  const status = useBrowserSelector(
    (state) => state.browserTaker.moneroScannerWorkloadStatus,
  );

  if (status.type === "failed") {
    return (
      <Section title="Monero scans">
        <EngineQueryFailureAlert
          status={status}
          title="Could not read the Monero scanners"
          onRetry={requestMoneroScannerWorkload}
        />
      </Section>
    );
  }
  if (workload == null) {
    return (
      <Section title="Monero scans">
        {status.type === "pending" ? (
          <MoneroScanSkeleton />
        ) : (
          <Empty>Monero scanners have not been read</Empty>
        )}
      </Section>
    );
  }

  const jobs = Object.entries(workload.jobs).sort(
    ([left], [right]) => Number(left) - Number(right),
  );

  if (jobs.length === 0) {
    return (
      <Section title="Monero scans">
        <Empty>no scans in progress</Empty>
      </Section>
    );
  }

  return (
    <Section title="Monero scans">
      <Box
        data-testid="monero-scan-pane"
        sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}
      >
        {jobs.map(([id, job]) => (
          <MoneroScanRow key={id} job={job} />
        ))}
      </Box>
    </Section>
  );
}

function MoneroScanRow({ job }: { job: MoneroScanJob }) {
  return (
    <Box sx={TILE_SX} data-testid="monero-scan-job">
      <Typography variant="body2" fontWeight={700}>
        {job.name}
      </Typography>
      <Typography variant="caption" color="text.secondary">
        {job.description}
      </Typography>
      <Box sx={{ mt: 1.5 }}>
        <MoneroScanBar job={job} />
      </Box>
    </Box>
  );
}

function MoneroScanBar({ job }: { job: MoneroScanJob }) {
  const { progress } = job;

  if (progress.type === "CatchingUp") {
    const { scanned_height, target_height } = progress.content;

    const total = target_height - job.start_height;
    const done = scanned_height - job.start_height;
    const percent = total > 0 ? Math.min(100, (done / total) * 100) : 100;
    const behind = target_height - scanned_height;

    return (
      <>
        <LinearProgress
          variant="determinate"
          value={percent}
          data-testid="monero-scan-progress-determinate"
        />
        <Typography variant="caption" color="text.secondary">
          block {scanned_height.toLocaleString()} of{" "}
          {target_height.toLocaleString()} — {behind.toLocaleString()} behind
        </Typography>
      </>
    );
  }

  if (progress.type === "FollowingTip") {
    return (
      <>
        <LinearProgress data-testid="monero-scan-progress-indeterminate" />
        <Typography variant="caption" color="text.secondary">
          caught up at block {progress.content.height.toLocaleString()},
          scanning each new block
        </Typography>
      </>
    );
  }

  return (
    <>
      <LinearProgress data-testid="monero-scan-progress-indeterminate" />
      <Typography variant="caption" color="text.secondary">
        starting from block {job.start_height.toLocaleString()}
      </Typography>
    </>
  );
}

function LogPane() {
  const { logs, failure } = useLogScrollback();

  let body: React.ReactNode;
  if (failure != null) {
    body = (
      <Alert severity="error">
        The log could not be read: {failure.message}
      </Alert>
    );
  } else if (logs == null) {
    body = <Waiting label="Reading the log" />;
  } else if (logs.length === 0) {
    body = <Empty>No log entries</Empty>;
  } else {
    body = (
      <CliLogsBox
        label="Log"
        logs={logs}
        minHeight="20rem"
        showTitle={false}
        searchLabel="Search log"
      />
    );
  }
  return <Section title="Log">{body}</Section>;
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <SectionHeading>{title}</SectionHeading>
      {children}
    </Box>
  );
}

const VISUALLY_HIDDEN_SX = {
  position: "absolute",
  width: "1px",
  height: "1px",
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
} as const;

function SkeletonTile({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <Box role="status" sx={TILE_SX}>
      <Typography component="span" sx={VISUALLY_HIDDEN_SX}>
        {label}
      </Typography>
      <Box aria-hidden>{children}</Box>
    </Box>
  );
}

function MemorySkeleton() {
  return (
    <SkeletonTile label="Loading engine memory">
      <Typography variant="h5" fontWeight={700}>
        <Skeleton variant="text" sx={{ width: "7rem" }} />
      </Typography>
    </SkeletonTile>
  );
}

function MoneroScanSkeleton() {
  return (
    <Box role="status">
      <Typography component="span" sx={VISUALLY_HIDDEN_SX}>
        Loading Monero scans
      </Typography>
      <Typography variant="body2" aria-hidden>
        <Skeleton variant="text" sx={{ width: "9rem" }} />
      </Typography>
    </Box>
  );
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

function Waiting({ label }: { label: string }) {
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, py: 1 }}>
      <CircularProgress size={20} />
      <Typography variant="body2" color="text.secondary">
        {label}
      </Typography>
    </Box>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <Typography variant="body2" color="text.secondary">
      {children}
    </Typography>
  );
}

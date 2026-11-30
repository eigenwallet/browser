import { Box, ButtonBase, LinearProgress, Typography } from "@mui/material";
import { ChevronRight } from "@mui/icons-material";
import type { MoneroScanJob } from "gui-shared/models";
import { requestMemoryUsage, requestMoneroScannerWorkload } from "@/engine-client/engine";
import { EngineQueryFailureAlert } from "@/features/storage-sync/storageSyncViews";
import { useBrowserSelector } from "@/state/store";
import { selectMoneroScannerWorkload } from "./engineResourcesSlice";
import { selectEngineQuery } from "@/state/engineQueriesSlice";
import {
  Section,
  TILE_SX,
  TONE_COLOR,
  type DiagnosticsSection,
  type Tone,
} from "./diagnosticsCommonViews";
import { selectEngineLifecycle } from "@/state/engineSlice";

export function MemoryFailure() {
  const status = useBrowserSelector((state) =>
    selectEngineQuery(state, "memoryUsage"),
  );
  if (status.type !== "failed") return null;
  return (
    <EngineQueryFailureAlert
      status={status}
      title="Could not read engine memory"
      onRetry={requestMemoryUsage}
    />
  );
}

export function OverviewList({
  rows,
  memory,
  onOpen,
}: {
  rows: { id: DiagnosticsSection; tone: Tone; summary: string }[];
  memory: number | undefined;
  onOpen: (section: DiagnosticsSection) => void;
}) {
  const died = useBrowserSelector(
    (state) => selectEngineLifecycle(state).phase === "dead",
  );
  const scans = useBrowserSelector((state) => {
    const workload = selectMoneroScannerWorkload(state);
    return workload == null ? null : Object.keys(workload.jobs).length;
  });
  return (
    <Box
      data-testid="diagnostics-overview"
      sx={{
        ...TILE_SX,
        p: 0,
        "& > * + *": { borderTop: "1px solid rgba(127, 127, 127, 0.25)" },
      }}
    >
      <OverviewRow
        tone={died ? "error" : "success"}
        title="Wallet engine"
        detail={`${died ? "Stopped" : "Running"}${memory == null ? "" : ` · ${(memory / 1024 / 1024).toFixed(1)} MiB`} · v${import.meta.env.VITE_MOKSHA_VERSION}`}
      />
      <OverviewRow
        tone={scans == null || scans === 0 ? "disabled" : "warning"}
        title="Monero scans"
        detail={
          scans == null
            ? "Not read yet"
            : scans === 0
              ? "None running"
              : `${scans} running`
        }
      />
      {rows.map(({ id, tone, summary }) => (
        <OverviewRow
          key={id}
          tone={tone}
          title={id}
          detail={summary}
          onOpen={() => onOpen(id)}
        />
      ))}
    </Box>
  );
}

function OverviewRow({
  tone,
  title,
  detail,
  onOpen,
}: {
  tone: Tone;
  title: string;
  detail: string;
  onOpen?: () => void;
}) {
  return (
    <ButtonBase
      focusRipple
      disabled={onOpen == null}
      onClick={onOpen}
      sx={{
        width: "100%",
        display: "flex",
        alignItems: "center",
        gap: 1.5,
        px: 2,
        py: 1.5,
        textAlign: "left",
        "&:hover": { bgcolor: "rgba(255, 255, 255, 0.03)" },
      }}
    >
      <Box
        sx={{
          width: 8,
          height: 8,
          flexShrink: 0,
          borderRadius: "50%",
          bgcolor: TONE_COLOR[tone],
        }}
      />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography fontWeight={500}>{title}</Typography>
        <Typography variant="body2" color="text.secondary" noWrap>
          {detail}
        </Typography>
      </Box>
      {onOpen != null && (
        <ChevronRight sx={{ color: "text.secondary" }} fontSize="small" />
      )}
    </ButtonBase>
  );
}

export function MoneroScanPane() {
  const workload = useBrowserSelector(selectMoneroScannerWorkload);
  const status = useBrowserSelector((state) =>
    selectEngineQuery(state, "moneroScannerWorkload"),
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
  if (workload == null) return null;

  const jobs = Object.entries(workload.jobs).sort(
    ([left], [right]) => Number(left) - Number(right),
  );

  if (jobs.length === 0) return null;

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

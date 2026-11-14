import {
  Alert,
  Box,
  Button,
  ButtonBase,
  CircularProgress,
  LinearProgress,
  Skeleton,
  Typography,
} from "@mui/material";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { ChevronRight } from "@mui/icons-material";
import type {
  ApolloStatus,
  ApolloSwapStatus,
  MoneroScanJob,
  SyncChangeset,
  SyncSummary,
} from "gui-shared/models";
import { useAppSelector, useLogScrollback } from "gui-shared/store";
import {
  requestApolloStatus,
  requestMemoryUsage,
  requestMoneroScannerWorkload,
  requestSyncSummary,
} from "./engine";
import { PiconeroAmount, SatsAmount } from "gui-shared/components";
import { SwapIdentity } from "./SwapCardFrame";
import { selectSwapAmounts } from "./SwapAmountsToolbar";
import SwapDetailsDialog, {
  runningSwapPrivateDetails,
} from "./SwapDetailsDialog";
import { PastSwapDetailsDialog } from "./pastSwapViews";
import {
  EngineQueryFailureAlert,
  SyncSummaryFailureAlert,
  SyncSummaryTable,
  formatRelativeMs,
} from "./storageSyncViews";
import { useBrowserSelector } from "./store";
import EngineCrashesPanel from "./EngineCrashesPanel";
import { browserCrashes } from "./engineCrashes";
import { writeClipboard } from "./clipboard";
import SectionHeading from "./SectionHeading";

const TILE_SX = { p: 2, borderRadius: 3, bgcolor: "action.hover" } as const;
import DismissedSwapFailures from "./DismissedSwapFailures";
import DiagnosticsLogView from "./DiagnosticsLogView";

export interface MakerDiagnostics {
  connection: string;
  quote: string;
  color: "default" | "success" | "warning" | "error";
  detail: string | null;
}

type DiagnosticsSection =
  | "Overview"
  | "Maker"
  | "Sync"
  | "Backups"
  | "Log"
  | "Crashes"
  | "Build";
type Tone = "success" | "warning" | "error" | "disabled";

const TONE_COLOR: Record<Tone, string> = {
  success: "success.main",
  warning: "warning.main",
  error: "error.main",
  disabled: "text.disabled",
};

export default function BrowserDiagnosticsPanel({
  maker,
  faucet,
}: {
  maker: MakerDiagnostics;
  faucet: ReactNode;
}) {
  const [section, setSection] = useState<DiagnosticsSection>("Overview");
  const memory = useBrowserSelector(
    (state) => state.browserTaker.memory.at(-1)?.bytes,
  );
  const sync = useBrowserSelector((state) =>
    syncStatus(state.browserTaker.syncSummary),
  );
  const backups = useBrowserSelector((state) =>
    backupsStatus(
      state.browserTaker.apolloStatus,
      state.browserTaker.onChainBackup,
    ),
  );
  const crashes = useSyncExternalStore(
    browserCrashes.subscribe,
    browserCrashes.getSnapshot,
    browserCrashes.getSnapshot,
  ).reports.length;

  const sections: { id: DiagnosticsSection; tone: Tone; summary: string }[] = [
    {
      id: "Overview",
      tone: "disabled",
      summary:
        memory == null
          ? "Engine and scans"
          : `Engine ${(memory / 1024 / 1024).toFixed(1)} MiB`,
    },
    {
      id: "Maker",
      tone: maker.color === "default" ? "disabled" : maker.color,
      summary: maker.connection,
    },
    { id: "Sync", ...sync },
    { id: "Backups", ...backups },
    { id: "Log", tone: "disabled", summary: "Engine log" },
    {
      id: "Crashes",
      tone: crashes === 0 ? "success" : "warning",
      summary: crashes === 0 ? "None" : `${crashes} recorded`,
    },
    {
      id: "Build",
      tone: "disabled",
      summary: `v${import.meta.env.VITE_MOKSHA_VERSION}`,
    },
  ];

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 3 }}>
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: {
            xs: "minmax(0, 1fr)",
            sm: "11rem minmax(0, 1fr)",
          },
          gap: 2,
          alignItems: "start",
        }}
      >
        <Box
          component="nav"
          aria-label="Diagnostics sections"
          sx={{
            display: "flex",
            flexDirection: { xs: "row", sm: "column" },
            gap: 0.25,
            overflowX: { xs: "auto", sm: "visible" },
            position: { sm: "sticky" },
            top: 0,
          }}
        >
          {sections.map(({ id, tone, summary }) => (
            <ButtonBase
              key={id}
              focusRipple
              data-testid={`diagnostics-section-${id.toLowerCase()}`}
              aria-current={section === id ? "page" : undefined}
              onClick={() => setSection(id)}
              sx={{
                justifyContent: "flex-start",
                gap: 1.25,
                px: 1.5,
                py: 1.25,
                borderRadius: 2.5,
                textAlign: "left",
                whiteSpace: "nowrap",
                color: section === id ? "text.primary" : "text.secondary",
                bgcolor: section === id ? "action.hover" : "transparent",
                "&:hover": { bgcolor: "action.hover", color: "text.primary" },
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
              <Box sx={{ minWidth: 0 }}>
                <Typography fontWeight={500} fontSize="0.875rem">
                  {id}
                </Typography>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  noWrap
                  sx={{ display: { xs: "none", sm: "block" } }}
                >
                  {summary}
                </Typography>
              </Box>
            </ButtonBase>
          ))}
        </Box>
        <Box
          sx={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 3 }}
        >
          {section === "Overview" && (
            <>
              <DismissedSwapFailures />
              <OverviewList
                rows={sections.filter(
                  ({ id }) =>
                    id === "Maker" ||
                    id === "Sync" ||
                    id === "Backups" ||
                    id === "Crashes",
                )}
                memory={memory}
                onOpen={setSection}
              />
              {faucet != null && (
                <Box
                  sx={{
                    ...TILE_SX,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 2,
                  }}
                >
                  <Box>
                    <Typography fontWeight={500}>Test Bitcoin</Typography>
                    <Typography variant="body2" color="text.secondary">
                      Testnet only
                    </Typography>
                  </Box>
                  {faucet}
                </Box>
              )}
              <MemoryFailure />
              <MoneroScanPane />
            </>
          )}
          {section === "Maker" && <MakerPane maker={maker} />}
          {section === "Sync" && (
            <Section title="Sync">
              <SyncSummaryStatus />
            </Section>
          )}
          {section === "Backups" && <BackupsPane />}
          {section === "Log" && (
            <Box data-testid="log-pane" sx={{ minWidth: 0 }}>
              <LogPane />
            </Box>
          )}
          {section === "Crashes" && <EngineCrashesPanel />}
          {section === "Build" && <BuildPane />}
        </Box>
      </Box>
    </Box>
  );
}

function changeSynced({ local, replicas }: SyncChangeset): boolean {
  if (local.type === "Skipped") return true;
  return (
    local.type === "Applied" &&
    replicas.confirmed_targets === replicas.configured_targets
  );
}

function syncStatus(summary: SyncSummary | null): {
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

const BACKUP_STATE_LABEL: Record<ApolloSwapStatus["state"], string> = {
  Waiting: "Waiting",
  Publishing: "Publishing",
  Published: "Published, not confirmed",
  Confirmed: "Confirmed",
  Abandoned: "Abandoned",
  Retrying: "Retrying",
};

const BACKUP_STATE_TONE: Record<ApolloSwapStatus["state"], Tone> = {
  Waiting: "warning",
  Publishing: "warning",
  Published: "warning",
  Confirmed: "success",
  Abandoned: "error",
  Retrying: "warning",
};

function backupsStatus(
  status: ApolloStatus | null,
  enabled: boolean,
): { tone: Tone; summary: string } {
  if (status == null) {
    return {
      tone: "disabled",
      summary: enabled ? "Not read yet" : "Off for new swaps",
    };
  }
  const unfinished = status.swaps.filter(
    (swap) => swap.state !== "Confirmed" && swap.state !== "Abandoned",
  );
  const abandoned = status.swaps.filter((swap) => swap.state === "Abandoned");
  if (unfinished.length > 0) {
    return {
      tone: "warning",
      summary: `${unfinished.length} in progress`,
    };
  }
  if (abandoned.length > 0) {
    return { tone: "error", summary: `${abandoned.length} abandoned` };
  }
  if (status.swaps.length === 0) {
    return {
      tone: "disabled",
      summary: enabled ? "None yet" : "Off for new swaps",
    };
  }
  return {
    tone: "success",
    summary: `${status.swaps.length} confirmed`,
  };
}

function BackupsPane() {
  const status = useBrowserSelector((state) => state.browserTaker.apolloStatus);
  const query = useBrowserSelector(
    (state) => state.browserTaker.apolloStatusStatus,
  );
  const enabled = useBrowserSelector(
    (state) => state.browserTaker.onChainBackup,
  );
  useEffect(() => {
    requestApolloStatus();
  }, []);

  let body: ReactNode;
  if (query.type === "failed") {
    body = (
      <EngineQueryFailureAlert
        status={query}
        title="Could not read the on-chain backups"
        onRetry={requestApolloStatus}
      />
    );
  } else if (status == null) {
    body = <Waiting label="Reading the on-chain backups" />;
  } else if (status.swaps.length === 0) {
    body = (
      <Box sx={TILE_SX} data-testid="backups-pane">
        <Typography variant="body2">
          {enabled
            ? "No swap of this wallet has an on-chain backup yet."
            : "Off. New swaps store no backup on the Bitcoin chain."}
        </Typography>
      </Box>
    );
  } else {
    body = (
      <Box
        data-testid="backups-pane"
        sx={{
          ...TILE_SX,
          p: 0,
          "& > * + *": { borderTop: "1px solid rgba(127, 127, 127, 0.25)" },
        }}
      >
        {status.swaps.map((swap) => (
          <BackupRow key={swap.swap_id} swap={swap} />
        ))}
      </Box>
    );
  }
  return (
    <Section title="On-chain backups">
      <Typography variant="body2" color="text.secondary">
        Each swap that has the backup on stores its encrypted state in one
        Bitcoin transaction. A confirmed backup lets the recovery phrase restore
        the swap.
      </Typography>
      {body}
    </Section>
  );
}

function BackupRow({ swap }: { swap: ApolloSwapStatus }) {
  const resumable = useBrowserSelector(
    (state) => state.browserTaker.resumableSwaps,
  );
  const approvedAmounts = useBrowserSelector(
    (state) => state.browserSwaps.approvedAmounts,
  );
  const approvedDetails = useBrowserSelector(
    (state) => state.browserSwaps.approvedDetails[swap.swap_id],
  );
  const stored = useBrowserSelector(
    (state) =>
      state.browserTaker.walletTransactions.find(
        (transaction) => transaction.swap?.swap_id === swap.swap_id,
      )?.swap ?? null,
  );
  const pastRow = useBrowserSelector((state) =>
    state.browserTaker.pastSwaps.find(
      (past) =>
        past.type === "Readable" && past.content.swap_id === swap.swap_id,
    ),
  );
  const pastSwap = pastRow?.type === "Readable" ? pastRow.content : undefined;
  const ready = resumable.find(
    (entry) => entry.type === "Ready" && entry.content.swap_id === swap.swap_id,
  );
  const durable = ready?.type === "Ready" ? ready.content : null;
  const amounts =
    selectSwapAmounts(resumable, approvedAmounts, swap.swap_id) ??
    (pastSwap == null
      ? null
      : { btc_amount: pastSwap.btc_amount, xmr_amount: pastSwap.xmr_amount });

  return (
    <Box
      data-testid="backup-row"
      data-backup-state={swap.state}
      data-swap-id={swap.swap_id}
      sx={{
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 1.5,
        px: 2,
        py: 1.5,
      }}
    >
      <Box
        sx={{
          width: 8,
          height: 8,
          flexShrink: 0,
          borderRadius: "50%",
          bgcolor: TONE_COLOR[BACKUP_STATE_TONE[swap.state]],
        }}
      />
      <SwapIdentity swapId={swap.swap_id} />
      <Typography
        component="span"
        sx={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}
      >
        {amounts == null ? null : (
          <>
            <SatsAmount amount={amounts.btc_amount} /> →{" "}
            <PiconeroAmount amount={amounts.xmr_amount} />
          </>
        )}
      </Typography>
      <Typography color="text.secondary" sx={{ textAlign: "right" }}>
        {BACKUP_STATE_LABEL[swap.state]}
      </Typography>
      {pastSwap != null ? (
        <PastSwapDetailsDialog swap={pastSwap} />
      ) : amounts != null || approvedDetails != null || durable != null ? (
        <SwapDetailsDialog
          swapId={swap.swap_id}
          details={{
            makerAddress: null,
            btcAmount:
              approvedDetails?.btc_lock_amount ?? amounts?.btc_amount ?? null,
            xmrAmount:
              approvedDetails?.xmr_receive_amount ??
              amounts?.xmr_amount ??
              null,
            btcLockFee:
              approvedDetails?.btc_network_fee ?? durable?.btc_lock_fee ?? null,
            cancelTimelock:
              approvedDetails?.cancel_timelock ??
              durable?.cancel_timelock ??
              null,
            punishTimelock:
              approvedDetails?.punish_timelock ??
              durable?.punish_timelock ??
              null,
            ...runningSwapPrivateDetails(approvedDetails ?? null, stored),
          }}
        />
      ) : null}
    </Box>
  );
}

function MakerPane({ maker }: { maker: MakerDiagnostics }) {
  const lastError = useBrowserSelector((state) => {
    const subscription = state.browserTaker.makerSubscription;
    if (subscription?.type !== "subscribed") return null;
    return state.browserTaker.lastDialErrors[subscription.peer_id] ?? null;
  });
  const now = useNow();
  return (
    <Section title="Maker">
      <Box
        data-testid="app-connection-status"
        sx={{
          ...TILE_SX,
          p: 0,
          "& > * + *": { borderTop: "1px solid rgba(127, 127, 127, 0.25)" },
        }}
      >
        <Box role="status">
          <MakerRow
            label="Connection"
            value={maker.connection}
            color={
              maker.color === "default" ? "text.primary" : `${maker.color}.main`
            }
          />
        </Box>
        <MakerRow label="Quote" value={maker.quote} color="text.primary" />
        <Box data-testid="maker-last-error" sx={{ px: 2, py: 1.5 }}>
          <Box
            sx={{ display: "flex", justifyContent: "space-between", gap: 2 }}
          >
            <Typography color="text.secondary">
              Last connection error
            </Typography>
            <Typography color="text.secondary">
              {lastError == null
                ? "None"
                : formatRelativeMs(lastError.at_ms, now)}
            </Typography>
          </Box>
          {lastError != null && (
            <Typography
              variant="body2"
              sx={{
                mt: 1,
                fontFamily: "monospace",
                overflowWrap: "anywhere",
                color: "error.main",
              }}
            >
              {lastError.error}
            </Typography>
          )}
        </Box>
      </Box>
      {maker.detail != null && (
        <Typography
          data-testid="app-connection-detail"
          variant="body2"
          color="text.secondary"
          sx={{ overflowWrap: "anywhere" }}
        >
          {maker.detail}
        </Typography>
      )}
    </Section>
  );
}

function BuildPane() {
  return (
    <Section title="Build">
      <Box
        data-testid="diagnostics-build"
        sx={{
          ...TILE_SX,
          p: 0,
          "& > * + *": { borderTop: "1px solid rgba(127, 127, 127, 0.25)" },
        }}
      >
        <BuildRow
          label="Release"
          value={import.meta.env.VITE_MOKSHA_VERSION}
          testId="moksha-version"
        />
        <BuildRow
          label="eigenwallet/core"
          value={import.meta.env.VITE_CORE_VERSION}
          testId="moksha-core-version"
        />
        <BuildRow
          label="Git commit"
          value={import.meta.env.VITE_GIT_COMMIT}
          testId="moksha-commit"
        />
        <BuildRow
          label="Engine wasm hash"
          value={import.meta.env.VITE_ENGINE_WASM_HASH}
          testId="moksha-engine-hash"
        />
      </Box>
    </Section>
  );
}

function BuildRow({
  label,
  value,
  testId,
}: {
  label: string;
  value: string;
  testId: string;
}) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    writeClipboard(value).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1_500);
    });
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 2, px: 2, py: 1.5 }}>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography color="text.secondary" variant="body2">
          {label}
        </Typography>
        <Typography
          data-testid={testId}
          sx={{
            fontFamily: "monospace",
            fontSize: "0.8125rem",
            overflowWrap: "anywhere",
          }}
        >
          {value}
        </Typography>
      </Box>
      <Button
        variant="outlined"
        size="small"
        onClick={() => void copy()}
        sx={{ flexShrink: 0 }}
      >
        {copied ? "Copied" : "Copy"}
      </Button>
    </Box>
  );
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function MakerRow({
  label,
  value,
  color,
}: {
  label: string;
  value: string;
  color: string;
}) {
  return (
    <Box
      sx={{
        display: "flex",
        justifyContent: "space-between",
        gap: 2,
        px: 2,
        py: 1.5,
      }}
    >
      <Typography color="text.secondary">{label}</Typography>
      <Typography sx={{ color, textAlign: "right" }}>{value}</Typography>
    </Box>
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

function MemoryFailure() {
  const status = useBrowserSelector((state) => state.browserTaker.memoryStatus);
  if (status.type !== "failed") return null;
  return (
    <EngineQueryFailureAlert
      status={status}
      title="Could not read engine memory"
      onRetry={requestMemoryUsage}
    />
  );
}

function OverviewList({
  rows,
  memory,
  onOpen,
}: {
  rows: { id: DiagnosticsSection; tone: Tone; summary: string }[];
  memory: number | undefined;
  onOpen: (section: DiagnosticsSection) => void;
}) {
  const died = useBrowserSelector(
    (state) => state.browserTaker.lifecycle.phase === "dead",
  );
  const scans = useBrowserSelector((state) => {
    const workload = state.browserTaker.moneroScannerWorkload;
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
    body = <DiagnosticsLogView logs={logs} />;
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

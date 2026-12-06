import {
  Alert,
  Box,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from "@mui/material";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  DocumentRole,
  StorageIssueSeverity,
  type DocumentDiagnostics,
  type RestoreJournalStatus,
  type StorageDiagnostics,
  type SwapStorageIssue,
} from "gui-shared/models";
import type {
  LastWriteStatus,
  StorageClassTelemetry,
} from "@/background/extensionStorage";
import {
  readBrowserStorageDiagnostics,
  requestStorageDiagnostics,
} from "@/engine-client/engine";
import type { BrowserStorageDiagnostics } from "@/protocol/storageDiagnostics";
import {
  storageIssueReasonLabel,
  storageKeyClassLabel,
} from "@/features/swap/ResumableSwapRows";
import { useBrowserSelector } from "@/state/store";
import { selectEngineQuery } from "@/state/engineQueriesSlice";
import { selectStorageDiagnostics } from "./engineResourcesSlice";
import {
  Empty,
  Section,
  TILE_SX,
  ToneDot,
  Waiting,
  type Tone,
} from "./diagnosticsCommonViews";

const POLL_INTERVAL_MS = 2_000;

export type BrowserStorageReading =
  | { type: "waiting" }
  | { type: "read"; diagnostics: BrowserStorageDiagnostics }
  | { type: "failed"; error: string };

export interface StorageDiagnosticsState {
  browser: BrowserStorageReading;
  engine: StorageDiagnostics | null;
  engineError: string | null;
  status: { tone: Tone; summary: string };
}

export function useStorageDiagnostics(
  polling: boolean,
): StorageDiagnosticsState {
  const [browser, setBrowser] = useState<BrowserStorageReading>({
    type: "waiting",
  });
  const answer = useBrowserSelector(selectStorageDiagnostics);
  const query = useBrowserSelector((state) =>
    selectEngineQuery(state, "storageDiagnostics"),
  );
  const inFlight = useRef(false);
  const didMount = useRef(false);
  useEffect(() => {
    let stopped = false;
    const read = () => {
      requestStorageDiagnostics();
      if (inFlight.current) return;
      inFlight.current = true;
      readBrowserStorageDiagnostics()
        .then(
          (diagnostics) => {
            if (!stopped) setBrowser({ type: "read", diagnostics });
          },
          (error: unknown) => {
            if (!stopped)
              setBrowser({
                type: "failed",
                error: error instanceof Error ? error.message : String(error),
              });
          },
        )
        .finally(() => {
          inFlight.current = false;
        });
    };
    const isInitial = !didMount.current;
    didMount.current = true;
    if (isInitial || polling) read();
    if (!polling) return () => { stopped = true; };
    const timer = setInterval(read, POLL_INTERVAL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [polling]);

  const engineError = query.type === "failed" ? query.error : null;
  const engine = engineError === null ? answer : null;
  const status = storageStatus(
    engine,
    browser.type === "read" ? browser.diagnostics : null,
    {
      engineFailed: engineError !== null,
      browserFailed: browser.type === "failed",
    },
  );
  return { browser, engine, engineError, status };
}

export function storageStatus(
  engine: StorageDiagnostics | null,
  browser: BrowserStorageDiagnostics | null,
  failures: { engineFailed?: boolean; browserFailed?: boolean } = {},
): { tone: Tone; summary: string } {
  if (failures.engineFailed || failures.browserFailed)
    return { tone: "error", summary: "Could not read storage" };
  if (engine === null && browser === null)
    return { tone: "disabled", summary: "Not read yet" };
  const telemetry = browser === null ? null : browser.telemetry;
  const documents = engine === null ? [] : engine.documents;
  const blocked =
    engine === null
      ? []
      : engine.swap_issues.filter(
          (issue) => issue.severity === StorageIssueSeverity.Blocked,
        );

  const unstored = documents.filter((document) => !document.durable);
  if (unstored.length > 0)
    return {
      tone: "error",
      summary: `${unstored.length} ${unstored.length === 1 ? "document" : "documents"} not stored`,
    };
  if (blocked.length > 0)
    return {
      tone: "error",
      summary: `${blocked.length} blocked swap ${blocked.length === 1 ? "issue" : "issues"}`,
    };
  if (
    telemetry !== null &&
    (telemetry.file.lastWrite === "failed" ||
      telemetry.cache.lastWrite === "failed")
  )
    return { tone: "error", summary: "Last storage write failed" };

  if (
    telemetry !== null &&
    (telemetry.recentErrors.length > 0 ||
      telemetry.file.retries + telemetry.cache.retries > 0 ||
      telemetry.file.timeouts + telemetry.cache.timeouts > 0)
  )
    return { tone: "warning", summary: "Recovered from errors" };
  if (documents.some((document) => document.missing_deps > 0))
    return { tone: "warning", summary: "Missing changes" };
  if (engine !== null && engine.restore_journal.type === "Committed")
    return { tone: "warning", summary: "Restore not finished" };
  return { tone: "success", summary: "No problems" };
}

export function StoragePane({
  storage: { browser, engine, engineError },
}: {
  storage: StorageDiagnosticsState;
}) {
  const engineFailed = engineError !== null;
  const diagnostics = browser.type === "read" ? browser.diagnostics : null;
  return (
    <Box
      data-testid="storage-pane"
      sx={{ display: "flex", flexDirection: "column", gap: 3 }}
    >
      {engineFailed && (
        <Alert severity="error" data-testid="storage-engine-failure">
          The engine could not read its storage: {engineError}
        </Alert>
      )}
      {browser.type === "failed" && (
        <Alert severity="error" data-testid="storage-browser-failure">
          The extension could not read its storage state: {browser.error}
        </Alert>
      )}
      {browser.type === "waiting" && (
        <Waiting label="Reading the browser's storage" />
      )}
      {diagnostics !== null && (
        <>
          <Section title="Browser storage">
            <QuotaTile diagnostics={diagnostics} />
          </Section>
          <Section title="Storage bridge">
            <BridgeTelemetry diagnostics={diagnostics} />
          </Section>
        </>
      )}
      <Section title="Stored documents">
        <StoredDocuments
          engine={engine}
          engineFailed={engineFailed}
          browser={browser}
        />
      </Section>
      {diagnostics !== null && (
        <Section title="Log storage">
          <LogStorageTile diagnostics={diagnostics} />
        </Section>
      )}
      <Section title="Swap data issues">
        <SwapIssues engine={engine} engineFailed={engineFailed} />
      </Section>
      <RecentErrors browser={browser} />
    </Box>
  );
}

function QuotaTile({
  diagnostics: { estimate },
}: {
  diagnostics: BrowserStorageDiagnostics;
}) {
  return (
    <Rows testId="storage-quota">
      <Row
        label="Used (estimated)"
        value={
          estimate === null || estimate.usage === null
            ? "Not reported"
            : formatBytes(estimate.usage)
        }
      />
      <Row
        label="Quota (estimated)"
        value={
          estimate === null || estimate.quota === null
            ? "Not reported"
            : formatBytes(estimate.quota)
        }
      />
    </Rows>
  );
}

const LAST_WRITE_LABEL: Record<LastWriteStatus, string> = {
  none: "None yet",
  succeeded: "Succeeded",
  failed: "Failed",
};

const BRIDGE_METRICS: {
  label: string;
  value: (lane: StorageClassTelemetry) => string;
}[] = [
  { label: "Queued", value: (lane) => `${lane.queueDepth}` },
  { label: "In flight", value: (lane) => `${lane.inFlight}` },
  { label: "Completed", value: (lane) => `${lane.completed}` },
  { label: "Retries", value: (lane) => `${lane.retries}` },
  { label: "Failed", value: (lane) => `${lane.failed}` },
  { label: "Timeouts", value: (lane) => `${lane.timeouts}` },
  {
    label: "Last latency",
    value: (lane) =>
      lane.lastLatencyMs === null ? "None yet" : `${lane.lastLatencyMs} ms`,
  },
  { label: "Max latency", value: (lane) => `${lane.maxLatencyMs} ms` },
  { label: "Last write", value: (lane) => LAST_WRITE_LABEL[lane.lastWrite] },
];

function BridgeTelemetry({
  diagnostics: { telemetry },
}: {
  diagnostics: BrowserStorageDiagnostics;
}) {
  if (telemetry === null) return <Empty>No engine worker started yet</Empty>;
  return (
    <TableContainer
      data-testid="storage-bridge"
      sx={{ borderRadius: 3, bgcolor: "action.hover" }}
    >
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell />
            <TableCell align="right">Wallet files</TableCell>
            <TableCell align="right">Caches</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {BRIDGE_METRICS.map(({ label, value }) => (
            <TableRow key={label}>
              <TableCell sx={{ color: "text.secondary" }}>{label}</TableCell>
              <TableCell align="right">{value(telemetry.file)}</TableCell>
              <TableCell align="right">{value(telemetry.cache)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

const MAX_SHOWN_ERRORS = 5;

function RecentErrors({ browser }: { browser: BrowserStorageReading }) {
  if (browser.type !== "read" || browser.diagnostics.telemetry === null)
    return null;
  const errors = browser.diagnostics.telemetry.recentErrors
    .slice(-MAX_SHOWN_ERRORS)
    .reverse();
  if (errors.length === 0) return null;
  return (
    <Section title="Recent errors">
      <Rows testId="storage-recent-errors">
        {errors.map((error, index) => (
          <Box key={index} sx={{ px: 2, py: 1.5 }}>
            <Typography variant="body2" color="text.secondary">
              {new Date(error.timestampMs).toLocaleString()} · {error.kind} ·{" "}
              {error.operation}{" "}
              <Box component="span" sx={{ fontFamily: "monospace" }}>
                {error.key}
              </Box>
            </Typography>
            <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>
              {error.message}
            </Typography>
          </Box>
        ))}
      </Rows>
    </Section>
  );
}

function StoredDocuments({
  engine,
  engineFailed,
  browser,
}: {
  engine: StorageDiagnostics | null;
  engineFailed: boolean;
  browser: BrowserStorageReading;
}) {
  const keySizes =
    browser.type === "read" && browser.diagnostics.telemetry !== null
      ? Object.entries(browser.diagnostics.telemetry.keySizes).sort(
          ([, left], [, right]) => right - left,
        )
      : null;
  return (
    <>
      {engine === null ? (
        engineFailed ? (
          <Empty>Unavailable while the engine cannot read its storage</Empty>
        ) : (
          <Waiting label="Reading the engine's documents" />
        )
      ) : (
        <>
          {engine.documents.map((document) => (
            <DocumentTile key={document.file} document={document} />
          ))}
          {engine.restore_journal.type !== "Empty" && (
            <Rows testId="storage-restore-journal">
              <Row
                label="Restore journal"
                tone={
                  engine.restore_journal.type === "Committed"
                    ? "warning"
                    : undefined
                }
                value={journalLabel(engine.restore_journal)}
              />
            </Rows>
          )}
        </>
      )}
      {keySizes !== null && keySizes.length > 0 && (
        <Rows testId="storage-key-sizes">
          {keySizes.map(([key, size]) => (
            <Row key={key} label={key} value={formatBytes(size)} monospace />
          ))}
        </Rows>
      )}
    </>
  );
}

const DOCUMENT_ROLE_LABEL: Record<DocumentRole, string> = {
  [DocumentRole.Seeds]: "Remembered seeds",
  [DocumentRole.Swaps]: "Swaps of the open wallet",
};

function LogStorageTile({
  diagnostics: { logs },
}: {
  diagnostics: BrowserStorageDiagnostics;
}) {
  if (logs === null) return <Empty>Not available</Empty>;
  return (
    <Rows testId="storage-logs">
      <Row
        label="Retained lines"
        value={`${logs.lines.toLocaleString()} / ${logs.maxLines.toLocaleString()}`}
      />
      <Row label="Chunks" value={`${logs.chunks}`} />
      <Row label="Size" value={formatBytes(logs.bytes)} />
    </Rows>
  );
}

function DocumentTile({ document }: { document: DocumentDiagnostics }) {
  const syncedChanges = document.changes - document.ours_changes;
  const changesLabel =
    syncedChanges > 0
      ? `${document.changes} (${document.ours_changes} local, ${syncedChanges} synced)`
      : `${document.changes}`;
  return (
    <Rows testId={`storage-document-${document.role}`}>
      <Box sx={{ px: 2, py: 1.5 }}>
        <Typography fontWeight={500}>
          {DOCUMENT_ROLE_LABEL[document.role]}
        </Typography>
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{ fontFamily: "monospace", overflowWrap: "anywhere" }}
        >
          {document.file}
        </Typography>
      </Box>
      <Row label="Size" value={formatBytes(document.bytes)} />
      <Row
        label="Stored"
        value={
          document.durable
            ? "Yes"
            : `No. ${formatBytes(document.unflushed_bytes)} wait for storage.`
        }
      />
      {document.last_flush_error != null && (
        <Row
          label="Last write error"
          tone="error"
          value={document.last_flush_error}
        />
      )}
      <Row label="Changes" value={changesLabel} />
      {document.skipped_blobs > 0 && (
        <Row label="Skipped blobs" value={`${document.skipped_blobs}`} />
      )}
      <Row label="Heads" value={`${document.heads}`} />
      {document.missing_deps > 0 && (
        <Row
          label="Missing changes"
          tone="warning"
          value={`${document.missing_deps}`}
        />
      )}
    </Rows>
  );
}

function journalLabel(
  journal: Exclude<RestoreJournalStatus, { type: "Empty" }>,
): string {
  switch (journal.type) {
    case "Staged":
      return `Staged, not committed (${formatBytes(journal.content.bytes)})`;
    case "Committed":
      return `Committed, not finished (${formatBytes(journal.content.bytes)})`;
  }
}

function SwapIssues({
  engine,
  engineFailed,
}: {
  engine: StorageDiagnostics | null;
  engineFailed: boolean;
}) {
  if (engine === null)
    return engineFailed ? (
      <Empty>Unavailable while the engine cannot read its storage</Empty>
    ) : (
      <Waiting label="Reading the swap data" />
    );
  if (engine.swap_issues.length === 0)
    return <Empty>No issues in the swap data</Empty>;
  return (
    <Rows testId="storage-swap-issues">
      {engine.swap_issues.map((issue, index) => (
        <SwapIssueRow key={index} issue={issue} />
      ))}
    </Rows>
  );
}

const SEVERITY_TONE: Record<StorageIssueSeverity, Tone> = {
  [StorageIssueSeverity.Warning]: "warning",
  [StorageIssueSeverity.Blocked]: "error",
};

const SEVERITY_LABEL: Record<StorageIssueSeverity, string> = {
  [StorageIssueSeverity.Warning]: "Ignored",
  [StorageIssueSeverity.Blocked]: "Blocks the swap",
};

function SwapIssueRow({ issue }: { issue: SwapStorageIssue }) {
  return (
    <Box
      data-testid="storage-swap-issue"
      data-severity={issue.severity}
      sx={{ display: "flex", alignItems: "center", gap: 1.5, px: 2, py: 1.5 }}
    >
      <ToneDot tone={SEVERITY_TONE[issue.severity]} />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="body2">
          {storageKeyClassLabel(issue.key_class)}:{" "}
          {storageIssueReasonLabel(issue.reason)}
        </Typography>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ fontFamily: "monospace", overflowWrap: "anywhere" }}
        >
          {issue.swap_id == null ? "Not of one swap" : issue.swap_id}
        </Typography>
      </Box>
      <Typography variant="body2" color="text.secondary">
        {SEVERITY_LABEL[issue.severity]}
      </Typography>
    </Box>
  );
}

function Rows({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <Box
      data-testid={testId}
      sx={{
        ...TILE_SX,
        p: 0,
        "& > * + *": { borderTop: "1px solid rgba(127, 127, 127, 0.25)" },
      }}
    >
      {children}
    </Box>
  );
}

function Row({
  label,
  value,
  tone,
  monospace = false,
}: {
  label: string;
  value: string;
  tone?: Tone;
  monospace?: boolean;
}) {
  return (
    <Box
      sx={{ display: "flex", alignItems: "center", gap: 1.5, px: 2, py: 1.5 }}
    >
      {tone !== undefined && <ToneDot tone={tone} />}
      <Typography
        variant="body2"
        color="text.secondary"
        sx={{
          flex: 1,
          minWidth: 0,
          overflowWrap: "anywhere",
          fontFamily: monospace ? "monospace" : undefined,
        }}
      >
        {label}
      </Typography>
      <Typography
        variant="body2"
        sx={{ textAlign: "right", overflowWrap: "anywhere" }}
      >
        {value}
      </Typography>
    </Box>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GiB`;
}

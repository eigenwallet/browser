import {
  Alert,
  Box,
  Button,
  Paper,
  Tab,
  Tabs,
  Typography,
} from "@mui/material";
import { useState, useSyncExternalStore } from "react";
import { writeClipboard } from "./clipboard";
import {
  browserCrashes,
  formatEngineCrash,
  type EngineCrash,
} from "./engineCrashes";

export default function EngineCrashesPanel() {
  const { reports, historyError, saveError } = useSyncExternalStore(
    browserCrashes.subscribe,
    browserCrashes.getSnapshot,
    browserCrashes.getSnapshot,
  );
  return (
    <Box>
      <Tabs value={0} aria-label="Crash diagnostics">
        <Tab
          id="engine-crashes-tab"
          aria-controls="engine-crashes-panel"
          label={`Engine crashes (${reports.length})`}
        />
      </Tabs>
      <Box
        id="engine-crashes-panel"
        role="tabpanel"
        aria-labelledby="engine-crashes-tab"
        sx={{ display: "flex", flexDirection: "column", gap: 2, mt: 2 }}
      >
        {historyError != null && <Alert severity="error">{historyError}</Alert>}
        {saveError != null && <Alert severity="error">{saveError}</Alert>}
        {(reports.length > 0 || historyError != null || saveError != null) && (
          <Button onClick={() => browserCrashes.clear()}>
            Clear crash history
          </Button>
        )}
        {reports.length === 0 && (
          <Typography color="text.secondary">
            No engine crashes recorded.
          </Typography>
        )}
        {reports.map((report) => (
          <CrashReport key={report.id} report={report} />
        ))}
      </Box>
    </Box>
  );
}

function CrashReport({ report }: { report: EngineCrash }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const text = formatEngineCrash(report);
  async function copy() {
    try {
      await writeClipboard(text);
      setCopied(true);
      setError(null);
    } catch (failure) {
      setError(
        `Could not copy: ${String(failure)}. Select the report below to copy it manually.`,
      );
    }
  }
  return (
    <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
      <Typography component="h3" variant="subtitle2">
        {report.occurredAt} — {report.network}
      </Typography>
      <Button onClick={copy}>{copied ? "Copied" : "Copy crash report"}</Button>
      <Typography role="status" variant="caption">
        {copied ? "Crash report copied" : ""}
      </Typography>
      {error != null && <Alert severity="error">{error}</Alert>}
      <Box
        component="pre"
        tabIndex={0}
        aria-label={`Crash report from ${report.occurredAt}`}
        sx={{
          m: 0,
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          userSelect: "text",
          fontSize: "0.75rem",
        }}
      >
        {text}
      </Box>
    </Paper>
  );
}

export function CrashStorageWarning() {
  const { unsavedReports, saveError } = useSyncExternalStore(
    browserCrashes.subscribe,
    browserCrashes.getSnapshot,
    browserCrashes.getSnapshot,
  );
  if (saveError === null) return null;
  return (
    <>
      <Alert severity="error">{saveError}</Alert>
      {unsavedReports.map((report) => (
        <CrashReport key={report.id} report={report} />
      ))}
    </>
  );
}

import { Alert, Box, Button, Typography } from "@mui/material";
import { useState, useSyncExternalStore } from "react";
import { writeClipboard } from "./clipboard";
import {
  browserCrashes,
  formatEngineCrash,
  type EngineCrash,
} from "./engineCrashes";

const ROWS_SX = {
  borderRadius: 3,
  bgcolor: "action.hover",
  "& > * + *": { borderTop: "1px solid rgba(127, 127, 127, 0.25)" },
} as const;

export default function EngineCrashesPanel() {
  const { reports, historyError, saveError } = useSyncExternalStore(
    browserCrashes.subscribe,
    browserCrashes.getSnapshot,
    browserCrashes.getSnapshot,
  );
  return (
    <Box
      data-testid="engine-crashes"
      sx={{ display: "flex", flexDirection: "column", gap: 2 }}
    >
      <Typography component="h2" variant="h6" fontWeight={700}>
        Engine crashes ({reports.length})
      </Typography>
      {historyError != null && <Alert severity="error">{historyError}</Alert>}
      {saveError != null && <Alert severity="error">{saveError}</Alert>}
      {reports.length === 0 ? (
        <Typography
          color="text.secondary"
          sx={{ ...ROWS_SX, p: 2, fontSize: "0.875rem" }}
        >
          No engine crashes recorded.
        </Typography>
      ) : (
        <Box sx={ROWS_SX}>
          {reports.map((report) => (
            <CrashReport key={report.id} report={report} />
          ))}
        </Box>
      )}
      {(reports.length > 0 || historyError != null || saveError != null) && (
        <Button
          onClick={() => browserCrashes.clear()}
          sx={{ alignSelf: "flex-end" }}
        >
          Clear crash history
        </Button>
      )}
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
    <Box sx={{ p: 2, minWidth: 0, display: "grid", gap: 1 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
        <Box
          sx={{
            width: 8,
            height: 8,
            flexShrink: 0,
            borderRadius: "50%",
            bgcolor: "warning.main",
          }}
        />
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography component="h3" fontWeight={500}>
            {new Date(report.occurredAt).toLocaleString()}
          </Typography>
          <Typography variant="body2" color="text.secondary" noWrap>
            {report.network} · {report.id}
          </Typography>
        </Box>
        <Button variant="outlined" onClick={copy} sx={{ flexShrink: 0 }}>
          {copied ? "Copied" : "Copy crash report"}
        </Button>
      </Box>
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
          p: 1.5,
          borderRadius: 2.5,
          bgcolor: "background.default",
          color: "text.secondary",
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          userSelect: "text",
          fontSize: "0.75rem",
        }}
      >
        {text}
      </Box>
    </Box>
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

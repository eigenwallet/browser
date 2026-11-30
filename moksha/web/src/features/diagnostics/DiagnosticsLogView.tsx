import { Box, Button, ButtonBase, InputBase, Typography } from "@mui/material";
import { SearchOutlined } from "@mui/icons-material";
import { useState } from "react";
import type { CliLog } from "gui-shared/models";
import type { HashedLog } from "gui-shared/store";
import { writeClipboard } from "@/shared/lib/clipboard";

type Level = CliLog["level"];
const LEVELS: Level[] = ["ERROR", "WARN", "INFO", "DEBUG"];
const SHOWN_LINES = 300;

const LEVEL_SX: Record<Level, object> = {
  ERROR: { bgcolor: "rgba(255, 106, 92, 0.16)", color: "error.main" },
  WARN: { bgcolor: "rgba(255, 192, 67, 0.16)", color: "warning.main" },
  INFO: { bgcolor: "action.selected", color: "text.primary" },
  DEBUG: { bgcolor: "action.hover", color: "text.secondary" },
  TRACE: { bgcolor: "action.hover", color: "text.secondary" },
};

function fieldLines(log: CliLog): string {
  return Object.entries(log.fields)
    .filter(([key]) => key !== "message")
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
    .join("\n");
}

function lineText({ log }: HashedLog): string {
  if (typeof log === "string") return log;
  const fields = fieldLines(log);
  return `${log.timestamp} ${log.level} ${log.target ?? ""} ${log.fields.message}${fields === "" ? "" : `\n${fields}`}`;
}

export default function DiagnosticsLogView({ logs }: { logs: HashedLog[] }) {
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState<Level | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [status, setStatus] = useState<string | null>(null);

  const needle = query.trim().toLowerCase();
  const matching = logs
    .filter(
      (entry) =>
        (level == null ||
          (typeof entry.log !== "string" && entry.log.level === level)) &&
        (needle === "" || lineText(entry).toLowerCase().includes(needle)),
    )
    .reverse();
  const count = (wanted: Level) =>
    logs.filter(({ log }) => typeof log !== "string" && log.level === wanted)
      .length;
  const text = () => matching.map(lineText).join("\n");

  const copy = () =>
    writeClipboard(text()).then(
      () => setStatus("Log copied"),
      (error: unknown) => setStatus(`Could not copy: ${String(error)}`),
    );
  const save = () => {
    const url = URL.createObjectURL(new Blob([text()], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `moksha-log-${new Date().toISOString()}.txt`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setStatus("Log saved");
  };
  const toggle = (hash: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(hash)) next.add(hash);
      return next;
    });

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
        <Box
          sx={{
            flex: 1,
            minWidth: 160,
            display: "flex",
            alignItems: "center",
            gap: 1,
            px: 1.5,
            height: 40,
            borderRadius: 2,
            bgcolor: "action.hover",
            "&:focus-within": { boxShadow: "inset 0 0 0 2px" },
          }}
        >
          <SearchOutlined fontSize="small" sx={{ color: "text.secondary" }} />
          <InputBase
            placeholder="Search log"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            inputProps={{ "aria-label": "Search log" }}
            sx={{ flex: 1, fontSize: "0.875rem" }}
          />
        </Box>
        <Button variant="outlined" onClick={() => void copy()}>
          Copy
        </Button>
        <Button variant="outlined" onClick={save}>
          Save
        </Button>
      </Box>
      <Box sx={{ display: "flex", gap: 0.75, flexWrap: "wrap" }}>
        <LevelChip
          label={`All ${logs.length}`}
          selected={level == null}
          onClick={() => setLevel(null)}
        />
        {LEVELS.map((value) => (
          <LevelChip
            key={value}
            label={`${value} ${count(value)}`}
            selected={level === value}
            onClick={() => setLevel(value)}
          />
        ))}
      </Box>
      <Typography role="status" variant="caption" color="text.secondary">
        {status}
      </Typography>
      {matching.length > SHOWN_LINES && (
        <Typography variant="caption" color="text.secondary">
          Showing the newest {SHOWN_LINES} of {matching.length} lines
        </Typography>
      )}
      <Box
        sx={{
          borderRadius: 3,
          bgcolor: "action.hover",
          maxHeight: 480,
          overflowY: "auto",
          "& > * + *": { borderTop: "1px solid rgba(127, 127, 127, 0.25)" },
        }}
      >
        {matching.length === 0 && (
          <Typography
            color="text.secondary"
            sx={{ p: 2.5, textAlign: "center", fontSize: "0.875rem" }}
          >
            No log lines match
          </Typography>
        )}
        {matching.slice(0, SHOWN_LINES).map((entry) => (
          <LogLine
            key={entry.hash}
            entry={entry}
            open={open.has(entry.hash)}
            onToggle={() => toggle(entry.hash)}
          />
        ))}
      </Box>
    </Box>
  );
}

function LevelChip({
  label,
  selected,
  onClick,
}: {
  label: string;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <ButtonBase
      focusRipple
      onClick={onClick}
      aria-pressed={selected}
      sx={{
        borderRadius: 999,
        px: 1.25,
        py: 0.5,
        fontSize: "0.75rem",
        fontWeight: 500,
        bgcolor: selected ? "text.primary" : "action.hover",
        color: selected ? "background.default" : "text.secondary",
      }}
    >
      {label}
    </ButtonBase>
  );
}

function LogLine({
  entry: { log },
  open,
  onToggle,
}: {
  entry: HashedLog;
  open: boolean;
  onToggle: () => void;
}) {
  if (typeof log === "string")
    return (
      <Typography
        sx={{
          px: 2,
          py: 1.25,
          fontFamily: "monospace",
          fontSize: "0.8125rem",
          overflowWrap: "anywhere",
        }}
      >
        {log}
      </Typography>
    );
  const fields = fieldLines(log);
  return (
    <ButtonBase
      focusRipple
      onClick={onToggle}
      aria-expanded={open}
      sx={{
        display: "block",
        width: "100%",
        userSelect: "text",
        textAlign: "left",
        px: 2,
        py: 1.25,
        "&:hover": { bgcolor: "rgba(255, 255, 255, 0.03)" },
      }}
    >
      <Box
        sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}
      >
        <Box
          component="span"
          sx={{
            fontSize: "0.6875rem",
            fontWeight: 700,
            letterSpacing: "0.03em",
            borderRadius: 1.5,
            px: 0.75,
            ...LEVEL_SX[log.level],
          }}
        >
          {log.level}
        </Box>
        <Typography variant="caption" color="text.secondary">
          {new Date(log.timestamp).toLocaleTimeString()}
        </Typography>
        {log.target != null && (
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ fontFamily: "monospace" }}
          >
            {log.target}
          </Typography>
        )}
      </Box>
      <Typography
        sx={{ mt: 0.25, fontSize: "0.875rem", overflowWrap: "anywhere" }}
      >
        {log.fields.message}
      </Typography>
      {open && fields !== "" && (
        <Typography
          component="pre"
          sx={{
            m: 0,
            mt: 0.75,
            fontFamily: "monospace",
            fontSize: "0.8125rem",
            color: "text.secondary",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
          }}
        >
          {fields}
        </Typography>
      )}
    </ButtonBase>
  );
}

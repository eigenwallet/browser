import { Box, Chip, Typography } from "@mui/material";
import { CliLog } from "#models/cliModel.ts";
import { HashedLog } from "#store/features/logsSlice.ts";
import { ReactNode, useMemo, useState } from "react";
import { logsToRawString } from "#utils/parseUtils.ts";
import ScrollablePaperTextBox from "./ScrollablePaperTextBox";

function RenderedCliLog({ log }: { log: CliLog }) {
  const { timestamp, level, fields, target } = log;

  const levelColor = { WARN: "warning", ERROR: "error" } as const;
  const problemColor =
    level === "WARN" || level === "ERROR" ? levelColor[level] : null;

  return (
    <Box sx={{ display: "flex", flexDirection: "column" }}>
      <Box
        style={{
          display: "flex",
          gap: "0.3rem",
          alignItems: "center",
        }}
      >
        {problemColor == null ? (
          <Chip label={level} size="small" variant="outlined" />
        ) : (
          <Chip
            label={level}
            size="small"
            color={problemColor}
            sx={{ fontWeight: 700 }}
          />
        )}
        {target && (
          <Chip label={target.split("::")[0]} size="small" variant="outlined" />
        )}
        <Chip label={timestamp} size="small" variant="outlined" />
      </Box>
      <Box
        sx={{
          paddingLeft: "1rem",
          paddingTop: "0.2rem",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <Typography variant="subtitle2">{fields.message}</Typography>
        {Object.entries(fields).map(([key, value]) => {
          if (key !== "message") {
            return (
              <Typography variant="caption" key={key}>
                {key}: {JSON.stringify(value)}
              </Typography>
            );
          }
          return null;
        })}
      </Box>
    </Box>
  );
}

function searchText(log: CliLog | string): string {
  if (typeof log === "string") return log;
  const shown = Object.entries(log.fields).map(([key, value]) =>
    key === "message" ? String(value) : `${key}: ${JSON.stringify(value)}`,
  );
  return [JSON.stringify(log), ...shown].join("\n");
}

export default function CliLogsBox({
  label,
  logs,
  topRightButton = null,
  autoScroll = true,
  minHeight,
  showTitle = true,
  searchLabel,
}: {
  label: string;
  logs: HashedLog[];
  topRightButton?: ReactNode;
  autoScroll?: boolean;
  minHeight?: string;
  showTitle?: boolean;
  searchLabel?: string;
}) {
  const [searchQuery, setSearchQuery] = useState<string>("");

  const filteredLogs = useMemo(() => {
    if (searchQuery.length === 0) {
      return logs;
    }

    return logs.filter(({ log }) =>
      searchText(log).toLowerCase().includes(searchQuery.toLowerCase()),
    );
  }, [logs, searchQuery]);

  const rows = useMemo(() => {
    return filteredLogs.map(({ log, hash }) =>
      typeof log === "string" ? (
        <Typography key={hash} component="pre">
          {log}
        </Typography>
      ) : (
        <RenderedCliLog log={log} key={hash} />
      ),
    );
  }, [filteredLogs]);

  const copyValue = useMemo(
    () => logsToRawString(filteredLogs.map(({ log }) => log)),
    [filteredLogs],
  );

  return (
    <ScrollablePaperTextBox
      minHeight={minHeight}
      title={label}
      copyValue={copyValue}
      searchQuery={searchQuery}
      setSearchQuery={setSearchQuery}
      topRightButton={topRightButton}
      autoScroll={autoScroll}
      rows={rows}
      showTitle={showTitle}
      searchLabel={searchLabel}
    />
  );
}

import { Box, Button, InputBase, Typography } from "@mui/material";
import {
  SearchOutlined,
  UnfoldLessOutlined,
  VerticalAlignBottomOutlined,
} from "@mui/icons-material";
import type { HashedLog } from "gui-shared/store";
import { useSnackbar } from "notistack";
import { useDeferredValue, useMemo, useState, type ReactNode } from "react";
import { writeClipboard } from "@/shared/lib/clipboard";
import LogList, { type Selecting } from "./LogList";
import { LevelMenu, OptionToggle, OriginMenu } from "./LogFilters";
import {
  LEVELS,
  linesText,
  toLogLine,
  viewLines,
  type Level,
  type LogLine,
  type LogRow,
  type SourceFilter,
} from "./logLines";

const DEFAULT_LEVELS: ReadonlySet<Level> = new Set(LEVELS);
const MIN_FILLING_HEIGHT = 320;
const COPY_SHORTCUT = /Mac|iPhone|iPad/.test(navigator.userAgent)
  ? "⌘C"
  : "Ctrl+C";

export default function LogViewer({
  logs,
  label,
  heading,
  fileName,
  height,
  actions,
}: {
  logs: HashedLog[];
  label: string;
  heading?: ReactNode;
  fileName: string;
  height?: string;
  actions?: ReactNode;
}) {
  const { enqueueSnackbar } = useSnackbar();
  const [query, setQuery] = useState("");
  const [levels, setLevels] = useState(DEFAULT_LEVELS);
  const [source, setSource] = useState<SourceFilter>("all");
  const [foldRepeats, setFoldRepeats] = useState(true);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [cursorHash, setCursorHash] = useState<string | null>(null);
  const [seenUntil, setSeenUntil] = useState<HashedLog | null>(null);

  const needle = useDeferredValue(query.trim().toLowerCase());
  const lines = useMemo(() => logs.map(toLogLine), [logs]);
  const { rows, counts } = useMemo(
    () => viewLines(lines, { query: needle, levels, source, foldRepeats }),
    [lines, needle, levels, source, foldRepeats],
  );
  const indexOf = useMemo(
    () => new Map(rows.map((row, index) => [row.head.hash, index])),
    [rows],
  );

  const following = seenUntil === null;
  const newLines =
    seenUntil === null ? 0 : logs.length - 1 - logs.lastIndexOf(seenUntil);
  const setFollowing = (on: boolean) =>
    setSeenUntil(on ? null : (logs.at(-1) ?? null));

  const cursor = cursorHash === null ? null : (indexOf.get(cursorHash) ?? null);
  const selectedRows = rows.filter((row) => selected.has(row.head.hash));
  const selectedLines = selectedRows.flatMap((row) => row.lines);
  const shownLines = rows.flatMap((row) => row.lines);

  const copy = (copied: LogLine[]) =>
    writeClipboard(linesText(copied)).then(
      () => enqueueSnackbar(`Copied ${plural(copied.length, "line")}`),
      (error: unknown) =>
        enqueueSnackbar(`Could not copy: ${String(error)}`, {
          variant: "error",
        }),
    );

  const save = () => {
    const url = URL.createObjectURL(
      new Blob([linesText(shownLines)], { type: "text/plain" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `${fileName}-${new Date().toISOString()}.txt`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const select = (index: number, { add, range }: Selecting) => {
    const hash = rows[index].head.hash;
    const from = anchor === null ? undefined : indexOf.get(anchor);
    if (following) setFollowing(false);
    setCursorHash(hash);
    if (range && from !== undefined) {
      const [low, high] = from < index ? [from, index] : [index, from];
      const next = new Set(add ? selected : []);
      for (const row of rows.slice(low, high + 1)) next.add(row.head.hash);
      setSelected(next);
      return;
    }
    setAnchor(hash);
    if (!add) {
      setSelected(new Set([hash]));
      return;
    }
    const next = new Set(selected);
    if (!next.delete(hash)) next.add(hash);
    setSelected(next);
  };

  const toggleOpen = (index: number) => {
    const hash = rows[index].head.hash;
    const next = new Set(open);
    if (next.delete(hash)) {
      setOpen(next);
      return;
    }
    if (following) setFollowing(false);
    next.add(hash);
    setOpen(next);
  };

  const toggleLevel = (level: Level) => {
    const next = new Set(levels);
    if (!next.delete(level)) next.add(level);
    setLevels(next);
  };

  return (
    <Box
      sx={{
        ...(height === undefined
          ? { flex: "1 1 0", minHeight: MIN_FILLING_HEIGHT }
          : { height, minHeight: 0 }),
        display: "flex",
        flexDirection: "column",
        gap: 1.5,
      }}
    >
      <Box
        data-testid="log-toolbar"
        sx={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "stretch",
          columnGap: 1,
          rowGap: 1,
        }}
      >
        {heading !== undefined && (
          <Box
            sx={{ flex: "none", mr: 1, display: "flex", alignItems: "center" }}
          >
            {heading}
          </Box>
        )}
        <Box
          sx={{
            flex: "1 1 160px",
            minWidth: 0,
            display: "flex",
            alignItems: "center",
            gap: 1,
            px: 1.25,
            borderRadius: 2,
            bgcolor: "action.hover",
            "&:focus-within": { boxShadow: "inset 0 0 0 2px" },
          }}
        >
          <SearchOutlined fontSize="small" sx={{ color: "text.secondary" }} />
          <InputBase
            placeholder="Search message, target, fields"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            inputProps={{
              "aria-label": "Search log",
              "data-testid": "log-search",
            }}
            sx={{ flex: 1, fontSize: "0.875rem", "& input": { py: 1 } }}
          />
        </Box>
        <Box
          sx={{
            minWidth: 0,
            display: "flex",
            flexWrap: "wrap",
            alignItems: "stretch",
            gap: 0.5,
          }}
        >
          <LevelMenu levels={levels} counts={counts} onToggle={toggleLevel} />
          <OriginMenu source={source} onChange={setSource} />
          <OptionToggle
            testId="log-fold-repeats"
            label="Fold repeats"
            icon={<UnfoldLessOutlined fontSize="small" />}
            on={foldRepeats}
            onChange={setFoldRepeats}
          />
          <OptionToggle
            testId="log-follow"
            label="Follow new lines"
            icon={<VerticalAlignBottomOutlined fontSize="small" />}
            on={following}
            onChange={setFollowing}
          />
        </Box>
      </Box>
      <LogList
        rows={rows}
        query={needle}
        open={open}
        selected={selected}
        hasSelection={selectedRows.length > 0}
        cursor={cursor}
        following={following}
        newLines={newLines}
        label={label}
        onFollowingChange={setFollowing}
        onSelect={select}
        onSelectAll={() =>
          setSelected(new Set(rows.map((row) => row.head.hash)))
        }
        onClearSelection={() => setSelected(new Set())}
        onCopySelection={() => void copy(selectedLines)}
        onCopyRow={(row: LogRow) => void copy(row.lines)}
        onToggleOpen={toggleOpen}
      />
      <Box
        sx={{ display: "flex", gap: 1, flexWrap: "wrap", alignItems: "center" }}
      >
        {selectedRows.length > 0 && (
          <>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
              {plural(selectedLines.length, "line")} selected
            </Typography>
            <Button
              variant="contained"
              size="small"
              onClick={() => void copy(selectedLines)}
            >
              Copy {COPY_SHORTCUT}
            </Button>
            <Button size="small" onClick={() => setSelected(new Set())}>
              Clear
            </Button>
          </>
        )}
        <Box sx={{ flex: 1 }} />
        <Button variant="outlined" onClick={() => void copy(shownLines)}>
          Copy {plural(shownLines.length, "shown line")}
        </Button>
        <Button variant="outlined" onClick={save}>
          Save .txt
        </Button>
        {actions}
      </Box>
    </Box>
  );
}

function plural(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;
}

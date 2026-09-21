import {
  Box,
  Divider,
  IconButton,
  InputAdornment,
  Paper,
  TextField,
  Typography,
} from "@mui/material";
import FileCopyOutlinedIcon from "@mui/icons-material/FileCopyOutlined";
import KeyboardArrowDownIcon from "@mui/icons-material/KeyboardArrowDown";
import KeyboardArrowUpIcon from "@mui/icons-material/KeyboardArrowUp";
import SearchIcon from "@mui/icons-material/Search";
import { ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { VList, VListHandle } from "virtua";
import { copyToClipboard } from "#host/host.ts";
import { useSnackbar } from "notistack";

const MIN_HEIGHT = "10rem";
const NEAR_BOTTOM_THRESHOLD = 3;

export default function ScrollablePaperTextBox({
  rows,
  title,
  copyValue,
  searchQuery = null,
  setSearchQuery = null,
  topRightButton = null,
  minHeight = MIN_HEIGHT,
  autoScroll = false,
  showTitle = true,
  searchLabel = "Search logs",
}: {
  rows: ReactNode[];
  title: string;
  copyValue: string;
  searchQuery?: string | null;
  setSearchQuery?: ((query: string) => void) | null;
  minHeight?: string;
  topRightButton?: ReactNode | null;
  autoScroll?: boolean;
  showTitle?: boolean;
  searchLabel?: string;
}) {
  const virtuaEl = useRef<VListHandle | null>(null);
  const [isNearBottom, setIsNearBottom] = useState(true);
  const { enqueueSnackbar } = useSnackbar();

  async function onCopy() {
    try {
      await copyToClipboard(copyValue);
    } catch (error: unknown) {
      enqueueSnackbar(
        `Could not copy to the clipboard: ${error instanceof Error ? error.message : String(error)}`,
        { variant: "error" },
      );
    }
  }

  const scrollToBottom = useCallback(() => {
    virtuaEl.current?.scrollToIndex(rows.length - 1);
  }, [rows.length]);

  function scrollToTop() {
    virtuaEl.current?.scrollToIndex(0);
  }

  function handleRangeChange(startIndex: number, endIndex: number) {
    // Check if one of the last NEAR_BOTTOM_THRESHOLD elements is visible
    const lastThreeStart = Math.max(0, rows.length - NEAR_BOTTOM_THRESHOLD);
    const nearBottom = endIndex >= lastThreeStart;
    setIsNearBottom(nearBottom);
  }

  useEffect(() => {
    if (autoScroll && isNearBottom) {
      scrollToBottom();
    }
  }, [rows.length, autoScroll, isNearBottom, scrollToBottom]);

  const searchable = searchQuery !== null && setSearchQuery !== null;

  const tools = (
    <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
      {searchable && (
        <TextField
          size="small"
          label={searchLabel}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          sx={{ flex: 1, minWidth: 0, maxWidth: { sm: "24rem" }, mr: 1 }}
          slotProps={{
            input: {
              endAdornment: (
                <InputAdornment position="end">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              ),
            },
          }}
        />
      )}
      <Box sx={{ display: "flex", ml: "auto", flexShrink: 0 }}>
        <IconButton aria-label="Copy to clipboard" onClick={onCopy}>
          <FileCopyOutlinedIcon />
        </IconButton>
        <IconButton aria-label="Scroll to top" onClick={scrollToTop}>
          <KeyboardArrowUpIcon />
        </IconButton>
        <IconButton aria-label="Scroll to bottom" onClick={scrollToBottom}>
          <KeyboardArrowDownIcon />
        </IconButton>
      </Box>
    </Box>
  );

  return (
    <Paper
      variant="outlined"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "0.5rem",
        padding: "0.5rem",
        width: "100%",
      }}
    >
      {showTitle && (
        <Box
          style={{
            display: "flex",
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <Typography>{title}</Typography>
          {topRightButton}
        </Box>
      )}
      {tools}
      <Divider />
      <Box
        style={{
          overflow: "auto",
          whiteSpace: "nowrap",
          maxHeight: minHeight,
          minHeight,
          display: "flex",
          flexDirection: "column",
          gap: "0.5rem",
        }}
      >
        <VList
          aria-label={`${title} entries`}
          ref={virtuaEl}
          role="region"
          style={{ height: "100vh", width: "100%" }}
          onRangeChange={handleRangeChange}
        >
          {rows}
        </VList>
      </Box>
    </Paper>
  );
}

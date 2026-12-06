import { Box, ButtonBase, Typography } from "@mui/material";
import { ChevronRight } from "@mui/icons-material";
import { requestMemoryUsage } from "@/engine-client/engine";
import { EngineQueryFailureAlert } from "@/shared/ui/EngineQueryFailureAlert";
import { useBrowserSelector } from "@/state/store";
import { selectEngineQuery } from "@/state/engineQueriesSlice";
import {
  TILE_SX,
  ToneDot,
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
        "&:hover": { bgcolor: "action.selected" },
      }}
    >
      <ToneDot tone={tone} />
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

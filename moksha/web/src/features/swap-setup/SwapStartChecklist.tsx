import CheckIcon from "@mui/icons-material/Check";
import InfoOutlined from "@mui/icons-material/InfoOutlined";
import WarningAmber from "@mui/icons-material/WarningAmber";
import { Box, CircularProgress, Tooltip, Typography } from "@mui/material";
import type { FailedMakerDial, SwapStartProgress } from "gui-shared/models";
import { useCountdown } from "@/shared/lib/useNow";
import { SWAP_START_STAGES, swapStartStageIndex } from "./swapStartStages";

const ROW_HEIGHT = 40;
const ROWS_BESIDE = 2;
const ROW_OPACITY = [1, 0.4, 0.12];
const MARK_SIZE = 18;
const MOVE = {
  transition: "transform 400ms ease, opacity 400ms ease, font-size 400ms ease",
  "@media (prefers-reduced-motion: reduce)": { transition: "none" },
};

type RowStatus = "done" | "active" | "pending";

export default function SwapStartChecklist({
  progress,
}: {
  progress: SwapStartProgress | null;
}) {
  const current = swapStartStageIndex(progress);
  const failedDial =
    progress?.type === "ConnectingMaker"
      ? (progress.content.failed_dial ?? null)
      : null;

  return (
    <Box
      sx={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        pb: 4,
      }}
    >
      <Box
        sx={{
          height: ROW_HEIGHT * (2 * ROWS_BESIDE + 1),
          width: "100%",
          overflow: "hidden",
        }}
      >
        <Box
          component="ol"
          aria-label="Swap start progress"
          data-testid="swap-start-checklist"
          sx={{
            listStyle: "none",
            m: 0,
            p: 0,
            transform: `translateY(${ROW_HEIGHT * (ROWS_BESIDE - current)}px)`,
            ...MOVE,
          }}
        >
          {SWAP_START_STAGES.map((stage, index) => {
            const status: RowStatus =
              index < current
                ? "done"
                : index === current
                  ? "active"
                  : "pending";
            const failed = status === "active" ? failedDial : null;
            return (
              <Box
                component="li"
                key={stage.id}
                data-stage={stage.id}
                data-status={failed == null ? status : "failed-dial"}
                aria-current={status === "active" ? "step" : undefined}
                sx={{
                  height: ROW_HEIGHT,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 1.25,
                  opacity: ROW_OPACITY[Math.abs(index - current)] ?? 0,
                  color: failed == null ? undefined : "warning.main",
                  ...MOVE,
                }}
              >
                <RowMark status={status} failed={failed != null} />
                <Typography
                  noWrap
                  component="div"
                  sx={{
                    minWidth: 0,
                    fontSize: status === "active" ? "1.125rem" : "0.9375rem",
                    fontWeight: status === "active" ? 500 : 400,
                    ...MOVE,
                  }}
                >
                  {failed == null ? (
                    stage.label
                  ) : (
                    <FailedDialLabel failedDial={failed} />
                  )}
                </Typography>
              </Box>
            );
          })}
        </Box>
      </Box>
    </Box>
  );
}

function RowMark({ status, failed }: { status: RowStatus; failed: boolean }) {
  if (failed)
    return <WarningAmber sx={{ fontSize: MARK_SIZE + 2, flex: "none" }} />;
  if (status === "active")
    return (
      <CircularProgress
        size={MARK_SIZE - 2}
        color="inherit"
        sx={{ flex: "none" }}
      />
    );
  if (status === "done")
    return (
      <CheckIcon
        titleAccess="Done"
        sx={{ fontSize: MARK_SIZE, color: "success.main", flex: "none" }}
      />
    );
  return null;
}

function FailedDialLabel({ failedDial }: { failedDial: FailedMakerDial }) {
  return (
    <Tooltip
      arrow
      describeChild
      enterTouchDelay={0}
      title={
        <Typography
          variant="caption"
          sx={{ fontFamily: "monospace", wordBreak: "break-word" }}
        >
          {failedDial.error}
        </Typography>
      }
    >
      <Box
        component="span"
        tabIndex={0}
        data-testid="swap-start-failed-dial"
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 0.75,
          cursor: "help",
          fontVariantNumeric: "tabular-nums",
        }}
      >
        <Box
          component="span"
          sx={{ overflow: "hidden", textOverflow: "ellipsis" }}
        >
          Maker not reachable
          {failedDial.next_dial_at_ms != null && (
            <NextDial atMs={failedDial.next_dial_at_ms} />
          )}
        </Box>
        <InfoOutlined sx={{ fontSize: 16, flex: "none" }} />
      </Box>
    </Tooltip>
  );
}

function NextDial({ atMs }: { atMs: number }) {
  const seconds = useCountdown(atMs);
  return seconds === 0 ? null : <>, next attempt in {seconds}s</>;
}

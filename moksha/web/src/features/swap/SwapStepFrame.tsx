import CloseIcon from "@mui/icons-material/Close";
import { Box, ButtonBase, IconButton, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import { type ReactNode, useState } from "react";
import { revealOnTab } from "@/shared/lib/revealOnTab";
import { PROMPT_WINDOW } from "@/extension/prompt/promptWindow";
import { SWAP_BOX_HEIGHT, SWAP_FLOW_MAX_WIDTH } from "@/shared/ui/SwapFlowCard";
import SwapLogsDialog from "./SwapLogsDialog";
import DevAlerts from "@/features/dev-alerts/DevAlerts";

const STEPS = [
  { number: 1, name: "Addresses" },
  { number: 2, name: "Deposit" },
  { number: 3, name: "Offer" },
] as const;

const statusSx = {
  neutral: { bgcolor: "action.hover", color: "text.secondary" },
  live: {
    bgcolor: (theme: { palette: { primary: { main: string } } }) =>
      alpha(theme.palette.primary.main, 0.14),
    color: "primary.tint",
  },
  good: { bgcolor: "action.hover", color: "success.main" },
};

export default function SwapStepFrame({
  step,
  onStep,
  title,
  status,
  statusTone = "neutral",
  onClose,
  logsSwapId,
  summary,
  footer,
  testId,
  children,
}: {
  step: (typeof STEPS)[number]["number"];
  onStep?: (step: (typeof STEPS)[number]["number"]) => void;
  title: string;
  status?: ReactNode;
  statusTone?: keyof typeof statusSx;
  onClose?: () => void;
  logsSwapId?: string | null;
  summary?: ReactNode;
  footer?: ReactNode;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <Box
      data-testid={testId}
      sx={{
        width: "100%",
        display: "grid",
        containerType: "inline-size",
        gridTemplateColumns: "minmax(0, 1fr)",
        gridTemplateRows: "44px 3px auto minmax(0, 1fr) auto",
        bgcolor: "background.paper",
        overflow: "hidden",
        ...(PROMPT_WINDOW
          ? {
              height: "100%",
              "@media (max-height: 300px)": {
                gridTemplateRows: "44px 3px repeat(3, max-content)",
                overflowY: "auto",
                alignContent: "start",
              },
            }
          : {
              height: SWAP_BOX_HEIGHT,
              maxWidth: SWAP_FLOW_MAX_WIDTH,
              mx: "auto",
              border: 1,
              borderColor: "divider",
              borderRadius: 3,
            }),
      }}
    >
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: "repeat(3, 1fr)",
          alignItems: "center",
          px: 2,
        }}
      >
        {STEPS.map(({ number, name }) =>
          onStep != null && number < step ? (
            <ButtonBase
              key={number}
              data-testid={`swap-step-${number}`}
              onClick={() => onStep(number)}
              sx={{
                height: "100%",
                borderRadius: 1,
                color: "text.secondary",
                fontFamily: "inherit",
                fontSize: "0.8125rem",
                fontWeight: 500,
                "&:hover": { color: "text.primary" },
                "&.Mui-focusVisible": {
                  outline: "2px solid",
                  outlineColor: "text.primary",
                  outlineOffset: -2,
                },
              }}
            >
              {name}
            </ButtonBase>
          ) : (
            <Typography
              key={number}
              aria-current={number === step ? "step" : undefined}
              color={number === step ? "text.primary" : "text.secondary"}
              fontWeight={number === step ? 700 : 500}
              sx={{ fontSize: "0.8125rem", textAlign: "center" }}
            >
              {name}
            </Typography>
          ),
        )}
      </Box>
      <Box
        aria-hidden
        sx={{
          display: "grid",
          gridTemplateColumns: "repeat(3, 1fr)",
          gap: "3px",
          px: 2,
        }}
      >
        {STEPS.map(({ number }) => (
          <Box
            key={number}
            sx={{
              borderRadius: 0.5,
              bgcolor: number <= step ? "primary.main" : "action.selected",
            }}
          />
        ))}
      </Box>
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          flexWrap: "wrap",
          justifyContent: "flex-end",
          minHeight: 52,
          gap: 1,
          px: 2,
          py: 0.5,
          "@container (max-width: 400px)": { gap: 0.5, px: 1 },
          borderBottom: 1,
          borderColor: "divider",
        }}
      >
        <Typography
          component={PROMPT_WINDOW ? "h1" : "h2"}
          fontWeight={700}
          sx={{
            flex: 1,
            minWidth: 0,
            fontSize: "1rem",
            "@container (max-width: 400px)": { flexBasis: "100%" },
          }}
        >
          {title}
        </Typography>
        {status != null && (
          <Box
            component="span"
            sx={{
              mr: "auto",
              px: 1.125,
              py: 0.375,
              borderRadius: 99,
              fontSize: "0.75rem",
              fontWeight: 500,
              fontVariantNumeric: "tabular-nums",
              ...statusSx[statusTone],
            }}
          >
            {status}
          </Box>
        )}
        {logsSwapId !== undefined && <SwapLogsDialog swapId={logsSwapId} />}
        {onClose != null ? (
          <IconButton
            aria-label="Close"
            data-testid="swap-step-close"
            onClick={onClose}
            sx={{ width: 32, height: 32 }}
          >
            <CloseIcon fontSize="small" />
          </IconButton>
        ) : (
          logsSwapId !== undefined && <Box sx={{ width: 32, flex: "none" }} />
        )}
      </Box>
      <Box
        sx={{
          minHeight: 0,
          overflow: "auto",
          "@container (max-width: 300px)": { px: 1 },
          scrollbarGutter: "stable",
          display: "flex",
          flexDirection: "column",
          gap: 1.5,
          px: 2,
          py: 1.5,
        }}
      >
        {PROMPT_WINDOW && <DevAlerts />}
        {children}
      </Box>
      {(summary != null || footer != null) && (
        <Box
          onKeyUp={PROMPT_WINDOW ? revealOnTab : undefined}
          sx={{
            display: "grid",
            gridTemplateColumns: "minmax(0, 1fr)",
            gap: 1,
            px: 2,
            py: 1.5,
            "@container (max-width: 300px)": { px: 1 },
            borderTop: 1,
            borderColor: "divider",
          }}
        >
          {summary}
          {footer != null && (
            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: "minmax(0, 1fr) minmax(0, 2fr)",
                gap: 1,
                "& .MuiButton-root": {
                  minWidth: 0,
                  minHeight: 52,
                  width: "100%",
                  borderRadius: 2,
                  fontSize: "1rem",
                  whiteSpace: "normal",
                  "@container (max-width: 300px)": { px: 0.5 },
                },
                "& .MuiButton-outlined": {
                  bgcolor: "action.hover",
                  borderColor: "transparent",
                },
                "& > span": { display: "flex", minWidth: 0 },
                "& > :only-child": { gridColumn: "1 / -1" },
              }}
            >
              {footer}
            </Box>
          )}
        </Box>
      )}
    </Box>
  );
}

export function SwapStepBox({
  action = false,
  notice = null,
  testId,
  children,
}: {
  action?: boolean;
  notice?: { text: string } | null;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <Box
      data-testid={testId}
      sx={{
        position: "relative",
        flex: "none",
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        gap: 1.25,
        p: 1.75,
        borderRadius: 2.5,
        border: action ? "2px solid" : "1px dashed",
        borderColor: action ? "text.primary" : "text.secondary",
        ...(notice != null && { border: "2px solid", borderColor: NOTICE }),
      }}
    >
      {notice != null && <StepBoxNotice notice={notice} />}
      {children}
    </Box>
  );
}

const NOTICE = "#ffc043";

function StepBoxNotice({ notice }: { notice: { text: string } }) {
  const [shown, setShown] = useState(notice);
  const [round, setRound] = useState(0);
  if (shown !== notice) {
    setShown(notice);
    setRound(round + 1);
  }
  return (
    <Box
      key={round}
      role="alert"
      data-testid="swap-step-box-notice"
      sx={{
        position: "absolute",
        top: 0,
        right: 12,
        px: 1.25,
        py: 0.25,
        borderRadius: 99,
        bgcolor: NOTICE,
        color: "#000000",
        fontSize: "0.75rem",
        fontWeight: 700,
        lineHeight: 1.5,
        whiteSpace: "nowrap",
        transform: "translateY(-50%)",
        "@keyframes swap-step-box-notice": {
          "0%": { opacity: 0, transform: "translateY(-50%) scale(0.7)" },
          "70%": { transform: "translateY(-50%) scale(1.08)" },
          "100%": { transform: "translateY(-50%) scale(1)" },
        },
        animation: "swap-step-box-notice 280ms ease-out",
        "@media (prefers-reduced-motion: reduce)": { animation: "none" },
      }}
    >
      {notice.text}
    </Box>
  );
}

import { Box, Paper, Typography } from "@mui/material";
import type { ReactNode } from "react";

export const SWAP_FLOW_MAX_WIDTH = 512;
export const SWAP_CARD_MAX_WIDTH = 666;
export const SWAP_BOX_HEIGHT = 731;
export const SWAP_CARD_HEIGHT = 446;

export const promptContentSx = {
  width: "100%",
  height: "100%",
  maxWidth: SWAP_FLOW_MAX_WIDTH,
  maxHeight: SWAP_BOX_HEIGHT,
  mx: "auto",
  overflow: "hidden",
  [`@media (min-width: ${SWAP_FLOW_MAX_WIDTH + 1}px) and (min-height: ${SWAP_BOX_HEIGHT + 1}px)`]:
    { border: 1, borderColor: "divider", borderRadius: 3 },
} as const;

export const swapFlowCardSx = {
  width: "100%",
  maxWidth: SWAP_FLOW_MAX_WIDTH,
  mx: "auto",
  p: { xs: 2, sm: 3 },
  borderRadius: 3,
  boxShadow: 3,
  display: "flex",
  flexDirection: "column",
  gap: 2.5,
  flex: "0 0 auto",
} as const;

export const swapFlowActionSx = {
  minHeight: 56,
  fontSize: "1.125rem",
} as const;

export default function SwapFlowCard({
  children,
  disabledReason,
  fullWidth = false,
}: {
  children: ReactNode;
  disabledReason?: string;
  fullWidth?: boolean;
}) {
  return (
    <Paper
      variant="outlined"
      sx={{
        ...swapFlowCardSx,
        ...(fullWidth && { maxWidth: "none" }),
        position: "relative",
      }}
    >
      <Box
        aria-disabled={disabledReason != null || undefined}
        inert={disabledReason != null}
        sx={{
          display: "flex",
          flexDirection: "column",
          flex: 1,
          ...(disabledReason != null && {
            filter: "blur(2.5px)",
            opacity: 0.72,
            pointerEvents: "none",
            userSelect: "none",
          }),
        }}
      >
        {children}
      </Box>
      {disabledReason != null && (
        <Box
          sx={{
            position: "absolute",
            inset: 0,
            zIndex: 1,
            display: "grid",
            placeItems: "center",
            p: { xs: 2, sm: 3 },
          }}
        >
          <Paper
            elevation={0}
            role="status"
            sx={{
              width: "100%",
              maxWidth: "28rem",
              p: { xs: 2, sm: 2.5 },
              borderRadius: 4,
              boxShadow: "0 8px 40px rgba(0, 0, 0, 0.18)",
              textAlign: "center",
            }}
          >
            <Typography fontWeight={500}>{disabledReason}</Typography>
          </Paper>
        </Box>
      )}
    </Paper>
  );
}

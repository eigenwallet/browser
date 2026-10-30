import { Box, Paper, Typography } from "@mui/material";
import type { ReactNode } from "react";

export const SWAP_FLOW_MAX_WIDTH = 512;

export const swapFlowCardSx = {
  width: "100%",
  maxWidth: SWAP_FLOW_MAX_WIDTH,
  minHeight: { xs: "auto", sm: "40rem" },
  mx: "auto",
  p: { xs: 2, sm: 3 },
  borderRadius: 3,
  border: "1px solid",
  borderColor: "divider",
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

export const swapFlowActionsSx = {
  mt: "auto",
  position: { xs: "sticky", sm: "static" },
  bottom: 0,
  zIndex: 1,
  mx: { xs: -2, sm: 0 },
  px: { xs: 2, sm: 0 },
  py: { xs: 1.5, sm: 0 },
  borderTop: { xs: 1, sm: 0 },
  borderColor: "divider",
  bgcolor: "background.paper",
  display: "flex",
  gap: 1,
} as const;

export default function SwapFlowCard({
  children,
  disabledReason,
}: {
  children: ReactNode;
  disabledReason?: string;
}) {
  return (
    <Paper elevation={3} sx={swapFlowCardSx}>
      {disabledReason != null && (
        <Typography role="status" color="text.secondary" fontWeight={500}>
          {disabledReason}
        </Typography>
      )}
      <Box
        aria-disabled={disabledReason != null || undefined}
        inert={disabledReason != null}
        sx={{
          display: "flex",
          flexDirection: "column",
          flex: 1,
          ...(disabledReason != null && {
            opacity: 0.45,
            pointerEvents: "none",
            userSelect: "none",
          }),
        }}
      >
        {children}
      </Box>
    </Paper>
  );
}

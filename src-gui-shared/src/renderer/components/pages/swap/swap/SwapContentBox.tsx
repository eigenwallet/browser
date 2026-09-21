import { Box, Paper } from "@mui/material";
import { ReactNode } from "react";

export const SWAP_CONTENT_MAX_WIDTH = 800;

export default function SwapContentBox({
  children,
  footer,
  minHeight = "12rem",
  maxWidth = SWAP_CONTENT_MAX_WIDTH,
  fillAvailableHeight = true,
}: {
  children: ReactNode;
  footer?: ReactNode;
  minHeight?: string;
  maxWidth?: string | number;
  fillAvailableHeight?: boolean;
}) {
  return (
    <Paper
      elevation={3}
      sx={{
        width: "100%",
        maxWidth,
        borderRadius: 2,
        margin: "0 auto",
        padding: 2,
        display: "flex",
        flexDirection: "column",
        gap: 2,
        justifyContent: "space-between",
        flex: fillAvailableHeight ? 1 : "0 0 auto",
      }}
    >
      <Box
        sx={{
          display: "flex",
          minHeight,
          flexDirection: "column",
          justifyContent: "center",
        }}
      >
        {children}
      </Box>
      {footer}
    </Paper>
  );
}

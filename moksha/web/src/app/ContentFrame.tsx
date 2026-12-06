import { Box } from "@mui/material";
import type { ReactNode } from "react";

export const PAGE_PANEL_ID = "app-page-panel";

export const GUTTER = { xs: 1.5, sm: 3, lg: 4 };

export function ContentFrameBackdrop({
  maxWidth,
}: {
  maxWidth: number | string;
}) {
  return (
    <Box
      aria-hidden
      sx={{
        position: "absolute",
        inset: 0,
        px: GUTTER,
        pointerEvents: "none",
      }}
    >
      <Box
        sx={{
          width: "100%",
          maxWidth,
          height: "100%",
          mx: "auto",
          borderInline: "1px solid",
          borderColor: "divider",
          bgcolor: "background.paper",
          backgroundImage:
            "linear-gradient(165deg, rgba(255,255,255,.025), transparent)",
        }}
      />
    </Box>
  );
}

export default function ContentFrame({
  maxWidth,
  tabId,
  children,
}: {
  maxWidth: number | string;
  tabId: string | null;
  children: ReactNode;
}) {
  return (
    <Box
      data-testid="content-frame"
      {...(tabId !== null && {
        id: PAGE_PANEL_ID,
        role: "tabpanel",
        "aria-labelledby": tabId,
      })}
      sx={{
        width: "100%",
        maxWidth,
        minHeight: "100%",
        mx: "auto",
        p: { xs: 1.5, sm: 3 },
        display: "flex",
        flexDirection: "column",
        gap: { xs: 2, sm: 3 },
      }}
    >
      {children}
    </Box>
  );
}

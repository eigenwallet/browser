import { Box, Paper, Typography } from "@mui/material";
import CheckRounded from "@mui/icons-material/CheckRounded";
import MoreHorizRounded from "@mui/icons-material/MoreHorizRounded";
import type { ReactNode } from "react";
import eigenwalletIcon from "@/assets/eigenwallet-icon.png";

const ICON_SIZE = 40;
const BADGE_SIZE = 17;

export type WidgetCardBadge = "waiting" | "done";

function Badge({ badge }: { badge: WidgetCardBadge }) {
  return (
    <Box
      aria-hidden
      sx={{
        position: "absolute",
        right: -4,
        bottom: -4,
        width: BADGE_SIZE,
        height: BADGE_SIZE,
        borderRadius: "50%",
        display: "grid",
        placeItems: "center",
        bgcolor: badge === "done" ? "success.main" : "primary.main",
        color:
          badge === "done" ? "success.contrastText" : "primary.contrastText",
        boxShadow: (theme) => `0 0 0 2px ${theme.palette.background.paper}`,
      }}
    >
      {badge === "done" ? (
        <CheckRounded sx={{ fontSize: 12 }} />
      ) : (
        <MoreHorizRounded sx={{ fontSize: 14 }} />
      )}
    </Box>
  );
}

export function WidgetCard({
  title,
  children,
  badge,
  actions,
  testId,
}: {
  title: string;
  children: ReactNode;
  badge?: WidgetCardBadge;
  actions?: ReactNode;
  testId?: string;
}) {
  return (
    <Paper
      variant="outlined"
      data-testid={testId}
      sx={{ width: "100%", maxWidth: 400, borderRadius: 3, overflow: "hidden" }}
    >
      <Box sx={{ p: 2.5, display: "flex", gap: 1.75, alignItems: "center" }}>
        <Box sx={{ position: "relative", flexShrink: 0 }}>
          <Box
            component="img"
            src={eigenwalletIcon}
            alt=""
            sx={{
              width: ICON_SIZE,
              height: ICON_SIZE,
              display: "block",
              borderRadius: 2,
            }}
          />
          {badge && <Badge badge={badge} />}
        </Box>
        <Box sx={{ minWidth: 0 }}>
          <Typography
            component="h2"
            variant="h6"
            sx={{ fontSize: "1.05rem", lineHeight: 1.3 }}
          >
            {title}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {children}
          </Typography>
        </Box>
      </Box>
      {actions && (
        <Box
          sx={{
            px: 2,
            py: 1.5,
            display: "flex",
            flexWrap: "wrap",
            gap: 1,
            justifyContent: "flex-end",
            bgcolor: "action.hover",
            borderTop: "1px solid",
            borderColor: "divider",
            "& .MuiButton-root": { whiteSpace: "nowrap" },
          }}
        >
          {actions}
        </Box>
      )}
    </Paper>
  );
}

export function WidgetOverlay({
  children,
  testId,
}: {
  children: ReactNode;
  testId?: string;
}) {
  return (
    <Box
      data-testid={testId}
      sx={{
        position: "absolute",
        inset: 0,
        zIndex: 2,
        borderRadius: 3,
        bgcolor: "rgba(0, 0, 0, 0.72)",
        backdropFilter: "blur(3px)",
        display: "grid",
        placeItems: "center",
        p: 2.5,
      }}
    >
      {children}
    </Box>
  );
}

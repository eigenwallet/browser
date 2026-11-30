import { Box, CircularProgress, Typography } from "@mui/material";
import SectionHeading from "@/shared/ui/SectionHeading";

export const TILE_SX = {
  p: 2,
  borderRadius: 3,
  bgcolor: "action.hover",
} as const;

export type DiagnosticsSection =
  | "Overview"
  | "Maker"
  | "Sync"
  | "Backups"
  | "Log"
  | "Crashes"
  | "Build";
export type Tone = "success" | "warning" | "error" | "disabled";

export const TONE_COLOR: Record<Tone, string> = {
  success: "success.main",
  warning: "warning.main",
  error: "error.main",
  disabled: "text.disabled",
};

export function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <SectionHeading>{title}</SectionHeading>
      {children}
    </Box>
  );
}

const VISUALLY_HIDDEN_SX = {
  position: "absolute",
  width: "1px",
  height: "1px",
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
} as const;

export function SkeletonTile({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <Box role="status" sx={TILE_SX}>
      <Typography component="span" sx={VISUALLY_HIDDEN_SX}>
        {label}
      </Typography>
      <Box aria-hidden>{children}</Box>
    </Box>
  );
}

export function Waiting({ label }: { label: string }) {
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, py: 1 }}>
      <CircularProgress size={20} />
      <Typography variant="body2" color="text.secondary">
        {label}
      </Typography>
    </Box>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return (
    <Typography variant="body2" color="text.secondary">
      {children}
    </Typography>
  );
}

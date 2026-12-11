import { Box, CircularProgress, Typography } from "@mui/material";
import SectionHeading from "@/shared/ui/SectionHeading";
import { VISUALLY_HIDDEN } from "@/shared/ui/visuallyHidden";

export const TILE_SX = {
  p: 2,
  borderRadius: 3,
  bgcolor: "action.hover",
} as const;

export const DIAGNOSTICS_SECTIONS = [
  "Overview",
  "Maker",
  "Sync",
  "Backups",
  "Storage",
  "Log",
  "Crashes",
  "Build",
] as const;

export type DiagnosticsSection = (typeof DIAGNOSTICS_SECTIONS)[number];
export type Tone = "success" | "info" | "warning" | "error" | "disabled";

const TONE_COLOR: Record<Tone, string> = {
  success: "success.main",
  info: "info.main",
  warning: "warning.main",
  error: "error.main",
  disabled: "text.disabled",
};

export function ToneDot({ tone }: { tone: Tone }) {
  return (
    <Box
      component="span"
      aria-hidden
      sx={{
        width: 8,
        height: 8,
        flexShrink: 0,
        borderRadius: "50%",
        bgcolor: TONE_COLOR[tone],
      }}
    />
  );
}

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

export function SkeletonTile({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <Box role="status" sx={TILE_SX}>
      <Typography component="span" sx={VISUALLY_HIDDEN}>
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

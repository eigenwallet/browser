import { Box, Typography } from "@mui/material";
import type { ReactNode } from "react";

export type BadgeTone = "success" | "warning" | "error";

export function SettingRow({
  title,
  titleId,
  badges,
  help,
  reset,
  control,
  children,
}: {
  title: ReactNode;
  titleId?: string;
  badges?: ReactNode;
  help?: ReactNode;
  reset?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Box
      component="section"
      sx={{
        display: "grid",
        gridTemplateColumns: { xs: "minmax(0, 1fr)", sm: "minmax(0, 1fr) auto" },
        alignItems: "center",
        columnGap: 3,
        rowGap: 1.25,
        py: 2,
        minWidth: 0,
        borderTop: "1px solid",
        borderColor: "divider",
        "&:first-of-type": { borderTop: 0, pt: 0.5 },
      }}
    >
      <Box sx={{ minWidth: 0 }}>
        <Box
          sx={{
            display: "flex",
            alignItems: "baseline",
            flexWrap: "wrap",
            columnGap: 1.5,
          }}
        >
          <Typography component="h2" id={titleId} fontWeight={700}>
            {title}
          </Typography>
          {badges}
        </Box>
        {help != null && (
          <Typography
            variant="body2"
            color="text.secondary"
            sx={{ mt: 0.25, maxWidth: 560 }}
          >
            {help}
          </Typography>
        )}
      </Box>
      {(reset != null || control != null) && (
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 1,
            justifySelf: { xs: "start", sm: "end" },
          }}
        >
          {reset}
          {control}
        </Box>
      )}
      {children != null && (
        <Box sx={{ gridColumn: "1 / -1", minWidth: 0 }}>{children}</Box>
      )}
    </Box>
  );
}

export function SettingBadge({
  tone,
  children,
}: {
  tone?: BadgeTone;
  children: ReactNode;
}) {
  return (
    <Typography
      variant="body2"
      fontWeight={700}
      sx={{
        whiteSpace: "nowrap",
        color: (theme) => {
          if (tone === undefined) return theme.palette.text.secondary;
          if (tone === "warning") return theme.palette.warning.tint;
          return theme.palette[tone].main;
        },
      }}
    >
      {children}
    </Typography>
  );
}

export function SettingsList({ children }: { children: ReactNode }) {
  return <Box sx={{ display: "grid", minWidth: 0 }}>{children}</Box>;
}

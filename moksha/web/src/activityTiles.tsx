import { Box, Typography } from "@mui/material";
import type { ReactNode } from "react";

export function ActivityTile({
  label,
  component = "ul",
  children,
}: {
  label: ReactNode;
  component?: "ul" | "div";
  children: ReactNode;
}) {
  return (
    <Box>
      <Typography
        component="h3"
        variant="caption"
        color="text.secondary"
        sx={{
          display: "block",
          mt: 1,
          mb: 0.75,
          textTransform: "uppercase",
          letterSpacing: "0.05em",
        }}
      >
        {label}
      </Typography>
      <Box
        component={component}
        aria-label={typeof label === "string" ? label : undefined}
        sx={{
          listStyle: "none",
          m: 0,
          p: 0,
          overflow: "hidden",
          borderRadius: 3.5,
          bgcolor: "action.hover",
          "& > * + *": {
            borderTop: "1px solid rgba(127, 127, 127, 0.22)",
          },
        }}
      >
        {children}
      </Box>
    </Box>
  );
}

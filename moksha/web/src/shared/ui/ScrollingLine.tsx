import { Box, Typography, type TypographyProps } from "@mui/material";

export default function ScrollingLine({
  children,
  sx,
  ...typography
}: Omit<TypographyProps, "children"> & { children: string }) {
  return (
    <Typography
      title={children}
      {...typography}
      sx={[
        {
          containerType: "inline-size",
          whiteSpace: "nowrap",
          overflow: "hidden",
          "@media (prefers-reduced-motion: reduce)": {
            textOverflow: "ellipsis",
          },
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      <Box
        key={children}
        component="span"
        sx={{
          "@media (prefers-reduced-motion: no-preference)": {
            display: "inline-block",
            animation: "scrolling-line 8s linear infinite alternate",
          },
          "@keyframes scrolling-line": {
            "0%, 15%": { transform: "translateX(0)" },
            "85%, 100%": {
              transform: "translateX(min(0px, 100cqw - 100%))",
            },
          },
        }}
      >
        {children}
      </Box>
    </Typography>
  );
}

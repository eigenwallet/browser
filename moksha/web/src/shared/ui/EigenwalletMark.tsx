import { Box } from "@mui/material";

export default function EigenwalletMark({ size }: { size: number }) {
  return (
    <Box
      component="svg"
      aria-hidden
      viewBox="-21 -7.5 90 90"
      sx={{ width: size, height: size, flex: "none" }}
    >
      <path
        d="M1.59595 2.77003L12.7195 7.39573L35.978 66.3734L46.5959 71.77"
        fill="none"
        stroke="currentColor"
        strokeWidth={6}
      />
      <path
        d="M3.59595 71.77L22.5959 32.77"
        fill="none"
        stroke="currentColor"
        strokeWidth={8}
      />
    </Box>
  );
}

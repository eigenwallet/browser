import { DesktopWindowsOutlined } from "@mui/icons-material";
import { Box, Typography } from "@mui/material";

export function isMobileDevice(
  device: Pick<Navigator, "userAgent" | "maxTouchPoints">,
): boolean {
  return (
    /Android|iPhone|iPad|iPod|Mobile/i.test(device.userAgent) ||
    (/Macintosh/i.test(device.userAgent) && device.maxTouchPoints > 1)
  );
}

export default function DesktopOnly() {
  return (
    <Box
      component="main"
      data-testid="desktop-only"
      sx={{ minHeight: "100dvh", display: "grid", placeItems: "center", p: 3 }}
    >
      <Box sx={{ maxWidth: 400, textAlign: "center" }}>
        <Box
          sx={{
            width: 80,
            height: 80,
            mx: "auto",
            mb: 3,
            borderRadius: 4,
            display: "grid",
            placeItems: "center",
            bgcolor: "action.hover",
            color: "primary.main",
          }}
        >
          <DesktopWindowsOutlined sx={{ fontSize: 40 }} />
        </Box>
        <Typography component="h1" variant="h4" sx={{ mb: 2 }}>
          Switch to a desktop computer
        </Typography>
        <Typography color="text.secondary" lineHeight={1.7}>
          Swaps are currently available on desktop only. Open this page in
          Firefox on a desktop or laptop to continue.
        </Typography>
      </Box>
    </Box>
  );
}

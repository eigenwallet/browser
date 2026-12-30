import { DesktopWindowsOutlined, ExtensionOutlined } from "@mui/icons-material";
import { BROWSER_NAME } from "@/shared/lib/browserName";
import { Box, Typography } from "@mui/material";
import { WindowPage } from "./AppWindow";

export function isMobileDevice(
  device: Pick<Navigator, "userAgent" | "maxTouchPoints">,
): boolean {
  return (
    /Android|iPhone|iPad|iPod|Mobile/i.test(device.userAgent) ||
    (/Macintosh/i.test(device.userAgent) && device.maxTouchPoints > 1)
  );
}

export function browserRequirement(
  device: Pick<Navigator, "userAgent" | "maxTouchPoints">,
  target: "firefox" | "chrome" | "" = import.meta.env.VITE_EXTENSION_BROWSER,
): "mobile" | "firefox" | null {
  if (isMobileDevice(device)) return "mobile";
  if (target === "chrome") return null;
  if (!/Firefox\/\d+/i.test(device.userAgent)) return "firefox";
  return null;
}

export default function BrowserRequired({
  reason,
}: {
  reason: "mobile" | "firefox";
}) {
  const mobile = reason === "mobile";
  return (
    <WindowPage
      testId={mobile ? "desktop-only" : "firefox-only"}
      maxWidth={400}
    >
      <Box sx={{ textAlign: "center" }}>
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
            color: "primary.tint",
          }}
        >
          {mobile ? (
            <DesktopWindowsOutlined sx={{ fontSize: 40 }} />
          ) : (
            <ExtensionOutlined sx={{ fontSize: 40 }} />
          )}
        </Box>
        <Typography component="h1" variant="h4" sx={{ mb: 2 }}>
          {mobile
            ? `Use ${BROWSER_NAME} on a desktop computer`
            : "Open this page in Firefox"}
        </Typography>
        <Typography color="text.secondary" lineHeight={1.7}>
          {mobile
            ? `Open this page in ${BROWSER_NAME} on a desktop or laptop.`
            : "This site needs the Eigenwallet Firefox extension."}
        </Typography>
      </Box>
    </WindowPage>
  );
}

import { Box } from "@mui/material";
import { alpha } from "@mui/material/styles";
import { useSyncExternalStore } from "react";
import { VERIFY_GREEN } from "@/widgetProtocol";
import {
  subscribeWidgetVerifying,
  widgetVerifyingSnapshot,
} from "@/widgetTransport";

export function WidgetVerifyScan() {
  const verifying = useSyncExternalStore(
    subscribeWidgetVerifying,
    widgetVerifyingSnapshot,
  );
  if (!verifying) return null;
  return (
    <Box
      aria-hidden="true"
      data-testid="widget-verify-scan"
      sx={{
        position: "absolute",
        inset: 0,
        zIndex: (theme) => theme.zIndex.appBar,
        pointerEvents: "none",
        borderRadius: "8px",
        boxShadow: `inset 0 0 0 2px ${VERIFY_GREEN}, inset 0 0 16px ${alpha(VERIFY_GREEN, 0.45)}`,
      }}
    />
  );
}

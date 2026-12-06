import { Box } from "@mui/material";
import { alpha } from "@mui/material/styles";
import { useSyncExternalStore } from "react";
import { VERIFY_GREEN } from "@/widgetProtocol";
import {
  subscribeWidgetVerifying,
  widgetVerifyingSnapshot,
} from "@/widgetTransport";

const RING = `inset 0 0 0 2px ${VERIFY_GREEN}`;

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
        overflow: "hidden",
        borderRadius: "8px",
        boxShadow: `${RING}, inset 0 0 16px ${alpha(VERIFY_GREEN, 0.45)}`,
        "@media (prefers-reduced-motion: no-preference)": {
          animation: "widget-verify-glow 2s ease-in-out infinite",
        },
        "@keyframes widget-verify-glow": {
          "0%, 100%": {
            boxShadow: `${RING}, inset 0 0 10px ${alpha(VERIFY_GREEN, 0.3)}`,
          },
          "50%": {
            boxShadow: `${RING}, inset 0 0 26px 2px ${alpha(VERIFY_GREEN, 0.6)}`,
          },
        },
      }}
    >
      <Box
        sx={{
          display: "none",
          position: "absolute",
          inset: 0,
          background: `linear-gradient(to bottom, transparent calc(100% - 56px), ${alpha(VERIFY_GREEN, 0.18)} calc(100% - 2px), ${VERIFY_GREEN} calc(100% - 2px))`,
          "@media (prefers-reduced-motion: no-preference)": {
            display: "block",
            animation:
              "widget-verify-sweep 1.8s cubic-bezier(0.45, 0, 0.55, 1) infinite",
          },
          "@keyframes widget-verify-sweep": {
            "0%": { transform: "translateY(-100%)", opacity: 0 },
            "12%, 85%": { opacity: 1 },
            "100%": { transform: "translateY(0)", opacity: 0 },
          },
        }}
      />
    </Box>
  );
}

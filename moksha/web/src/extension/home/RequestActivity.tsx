import { Box } from "@mui/material";
import { useEffect, useState } from "react";
import { useBrowserSelector } from "@/state/store";
import { selectWebsiteRequestCount } from "@/state/websitesSlice";

export default function RequestActivity({
  width = 60,
}: {
  width?: number | string;
}) {
  const requests = useBrowserSelector(selectWebsiteRequestCount);
  const [seen, setSeen] = useState(requests);
  const [active, setActive] = useState(false);
  if (requests > seen) {
    setSeen(requests);
    setActive(true);
  }
  useEffect(() => {
    if (!active) return;
    const timeout = setTimeout(() => setActive(false), 10_000);
    return () => clearTimeout(timeout);
  }, [active, seen]);

  return (
    <Box
      data-testid="request-activity"
      role="img"
      aria-label={
        active
          ? "Requests moving between the site and extension"
          : "Connection between the site and extension"
      }
      sx={{
        alignSelf: "center",
        position: "relative",
        flex: "0 0 auto",
        width,
        height: 24,
        overflow: "hidden",
        color: "primary.main",
        "--packet-end-x": "calc(100cqw + 18px)",
        containerType: "size",
        "&::before": {
          content: '""',
          position: "absolute",
          left: 0,
          right: 0,
          top: "50%",
          height: "1px",
          bgcolor: "divider",
          transition: "opacity 400ms",
          opacity: active ? 0.8 : 0.5,
        },
        "@keyframes request-packet": {
          "0%": { transform: "translate(0, 0)", opacity: 0 },
          "20%, 75%": { opacity: 0.8 },
          "100%": {
            transform: "translateX(var(--packet-end-x))",
            opacity: 0,
          },
        },
      }}
    >
      {active &&
        [0, 1, 2].map((index) => (
          <Box
            key={index}
            aria-hidden="true"
            sx={{
              position: "absolute",
              left: -18,
              top: "calc(50% - 1px)",
              width: 18,
              height: 2,
              borderRadius: "50%",
              background: `linear-gradient(${index === 1 ? "90deg" : "270deg"}, currentColor, transparent)`,
              filter: "drop-shadow(0 0 3px currentColor)",
              opacity: 0,
              animation: `request-packet 2.8s cubic-bezier(0.4, 0, 0.2, 1) ${-index * 0.95}s infinite ${index === 1 ? "reverse" : "normal"}`,
              "@media (prefers-reduced-motion: reduce)": { animation: "none" },
            }}
          />
        ))}
    </Box>
  );
}

import { Box } from "@mui/material";
import { useEffect, useState } from "react";
import { subscribeWebsiteRequests } from "./extensionActivity";

export default function RequestActivity() {
  const [packets, setPackets] = useState<
    { delay: number; duration: number; reverse: boolean }[]
  >([]);
  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeWebsiteRequests(() => {
      clearTimeout(timeout);
      setPackets(
        Array.from({ length: 12 }, () => ({
          delay: -Math.random() * 3,
          duration: 1.2 + Math.random() * 2,
          reverse: Math.random() > 0.5,
        })),
      );
      timeout = setTimeout(() => setPackets([]), 10_000);
    });
    return () => {
      unsubscribe();
      clearTimeout(timeout);
    };
  }, []);

  return (
    <Box
      data-testid="request-activity"
      role="img"
      aria-label={
        packets.length > 0
          ? "Requests moving between the site and extension"
          : "Connection between the site and extension"
      }
      sx={{
        alignSelf: "center",
        position: "relative",
        flex: "1 0 64px",
        maxWidth: 160,
        height: 32,
        overflow: "hidden",
        color: "primary.main",
        "--packet-end-x": "calc(100cqw - 8px)",
        "--packet-end-y": "0px",
        containerType: "size",
        "&::before": {
          content: '""',
          position: "absolute",
          left: 0,
          right: 0,
          top: "50%",
          height: "1px",
          bgcolor: packets.length > 0 ? "primary.main" : "divider",
          transition: "background-color 300ms",
        },
        "@keyframes request-packet": {
          "0%": { transform: "translate(0, 0)", opacity: 0 },
          "12%, 88%": { opacity: 0.9 },
          "100%": {
            transform: "translate(var(--packet-end-x), var(--packet-end-y))",
            opacity: 0,
          },
        },
        "@container extension-home (max-width: 640px)": {
          flex: "0 0 80px",
          width: 32,
          height: 80,
          "--packet-end-x": "0px",
          "--packet-end-y": "calc(100cqh - 8px)",
          "&::before": {
            left: "50%",
            right: "auto",
            top: 0,
            width: "1px",
            height: "100%",
          },
        },
      }}
    >
      {packets.map((packet, index) => (
        <Box
          key={index}
          aria-hidden="true"
          sx={{
            position: "absolute",
            left: 0,
            top: "calc(50% - 3px)",
            width: 8,
            height: 6,
            borderRadius: "2px",
            bgcolor: "currentColor",
            opacity: 0,
            animation: `request-packet ${packet.duration}s linear ${packet.delay}s infinite ${packet.reverse ? "reverse" : "normal"}`,
            "@container extension-home (max-width: 640px)": {
              left: "calc(50% - 3px)",
              top: 0,
              width: 6,
              height: 8,
            },
            "@media (prefers-reduced-motion: reduce)": { animation: "none" },
          }}
        />
      ))}
    </Box>
  );
}

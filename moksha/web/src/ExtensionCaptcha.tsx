import { Alert, Box, Button, useTheme } from "@mui/material";
import type { CaptchaChallenge } from "gui-shared/models";
import { useEffect, useRef, useState } from "react";
import { captchaFrameUrl, readCaptchaFrameEvent } from "./captchaFrame";
import { CircularProgressWithSubtitle } from "gui-shared/components";

export function ExtensionCaptcha({
  challenge,
  onToken,
}: {
  challenge: CaptchaChallenge;
  onToken: (token: string) => void;
}) {
  const mode = useTheme().palette.mode;
  const [expanded, setExpanded] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const [nonce, setNonce] = useState(() => crypto.randomUUID());
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = captchaFrameUrl(
    import.meta.env.VITE_CAPTCHA_FRAME_URL,
    challenge.site_key,
    nonce,
  );
  const params = new URLSearchParams(url.hash.slice(1));
  params.set("theme", mode);
  url.hash = params.toString();
  const href = url.href;
  const origin = url.origin;
  useEffect(() => {
    const timeout = setTimeout(
      () =>
        setError(
          "The CAPTCHA page did not load. Check your connection and allow scripts for this page and hCaptcha. Tor Browser’s Safest level blocks these scripts.",
        ),
      20_000,
    );
    const receive = (event: MessageEvent) => {
      const message = readCaptchaFrameEvent(
        event,
        frame.current?.contentWindow,
        origin,
        nonce,
      );
      if (message === null) return;
      clearTimeout(timeout);
      if (message.kind === "ready") setReady(true);
      else if (message.kind === "error") setError(message.value);
      else if (message.kind === "open" || message.kind === "close")
        setExpanded(message.kind === "open");
      else if (message.kind === "token") onToken(message.value);
    };
    window.addEventListener("message", receive);
    return () => {
      clearTimeout(timeout);
      window.removeEventListener("message", receive);
    };
  }, [origin, nonce, onToken, mode]);
  return (
    <Box sx={{ display: "grid", gap: 2 }}>
      {!ready && !error && (
        <CircularProgressWithSubtitle description="Loading the challenge…" />
      )}
      {error !== null && <Alert severity="error">{error}</Alert>}
      <Box
        component="iframe"
        ref={frame}
        key={nonce}
        src={href}
        title="Maker CAPTCHA"
        data-testid="extension-captcha-frame"
        sandbox="allow-scripts allow-same-origin"
        referrerPolicy="no-referrer"
        sx={{
          width: "100%",
          height: expanded ? "min(65vh, 560px)" : 100,
          border: 0,
          borderRadius: 2,
          bgcolor: "transparent",
          display: error ? "none" : "block",
        }}
      />
      {error && (
        <Button
          variant="outlined"
          onClick={() => {
            setError(null);
            setReady(false);
            setExpanded(false);
            setNonce(crypto.randomUUID());
          }}
        >
          Retry challenge
        </Button>
      )}
    </Box>
  );
}

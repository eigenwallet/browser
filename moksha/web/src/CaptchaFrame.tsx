import { Alert, Box, Button, useMediaQuery, useTheme } from "@mui/material";
import { CircularProgressWithSubtitle } from "gui-shared/components";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  CaptchaFrameAnswer,
  CaptchaFrameRequest,
} from "@/captchaFrameProtocol";
import { hcaptchaAutoRetryDelayMs } from "@/features/captcha/hcaptchaApi";
import { CAPTCHA_TOKEN_LIMIT } from "@/widgetProtocol";

const CHECKBOX_HEIGHT = 96;
const CHALLENGE_HEIGHT = 620;
export const PAGE_DEADLINE_MS = 15_000;

export default function CaptchaFrame({
  url,
  siteKey,
  onToken,
}: {
  url: string;
  siteKey: string;
  onToken: (token: string) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [rendered, setRendered] = useState(false);
  const [challengeOpen, setChallengeOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const autoRetries = useRef(0);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const theme = useTheme().palette.mode;
  const compact = useMediaQuery("(max-width:359.95px)");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const nonce = useMemo(() => crypto.randomUUID(), [attempt]);

  useEffect(() => {
    if (ready) return;
    const deadline = setTimeout(
      () => setError("The swap website's CAPTCHA page did not load."),
      PAGE_DEADLINE_MS,
    );
    return () => clearTimeout(deadline);
  }, [nonce, ready]);

  useEffect(() => {
    const origin = new URL(url).origin;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const reload = () => {
      retryTimer = undefined;
      setRetrying(false);
      setReady(false);
      setRendered(false);
      setChallengeOpen(false);
      setAttempt((value) => value + 1);
    };
    const failed = (code: string) => {
      const delay = hcaptchaAutoRetryDelayMs(code, autoRetries.current);
      if (delay === null) {
        setError(`hCaptcha could not complete the CAPTCHA (${code}).`);
        return;
      }
      autoRetries.current += 1;
      setRetrying(true);
      retryTimer = setTimeout(reload, delay);
    };
    const receive = (event: MessageEvent) => {
      const child = frame.current?.contentWindow;
      if (child == null || event.source !== child || event.origin !== origin)
        return;
      const data = event.data as
        | ({ nonce?: unknown } & CaptchaFrameAnswer)
        | { type: "ready"; nonce?: undefined }
        | null;
      if (data === null || typeof data !== "object") return;
      if (data.type === "ready") {
        setError(null);
        setReady(true);
        const request: CaptchaFrameRequest = {
          nonce,
          siteKey,
          theme,
          size: compact ? "compact" : "normal",
        };
        child.postMessage(request, origin);
        return;
      }
      if (data.nonce !== nonce) return;
      switch (data.type) {
        case "rendered":
          return setRendered(true);
        case "challenge":
          return setChallengeOpen(data.open === true);
        case "expired":
          return setError("The CAPTCHA expired. Please solve it again.");
        case "error":
          return failed(String(data.error));
        case "token":
          if (
            typeof data.token === "string" &&
            data.token.length > 0 &&
            data.token.length <= CAPTCHA_TOKEN_LIMIT
          )
            onTokenRef.current(data.token);
          return;
      }
    };
    window.addEventListener("message", receive);
    return () => {
      window.removeEventListener("message", receive);
      if (retryTimer !== undefined) {
        clearTimeout(retryTimer);
        setRetrying(false);
      }
    };
  }, [compact, nonce, siteKey, theme, url]);

  return (
    <Box sx={{ display: "grid", justifyItems: "center", gap: 1.5 }}>
      {(!rendered || retrying) && error === null ? (
        <CircularProgressWithSubtitle
          description={
            retrying ? "Reconnecting to hCaptcha…" : "Loading the CAPTCHA…"
          }
        />
      ) : null}
      <Box
        component="iframe"
        key={attempt}
        ref={frame}
        src={url}
        title="CAPTCHA"
        data-testid="captcha-frame"
        sx={{
          width: "100%",
          height: challengeOpen ? CHALLENGE_HEIGHT : CHECKBOX_HEIGHT,
          border: 0,
          colorScheme: theme,
        }}
      />
      {error === null ? null : (
        <Alert severity="error" sx={{ width: "100%" }}>
          {error}
        </Alert>
      )}
      {error === null ? null : (
        <Button
          variant="outlined"
          onClick={() => {
            autoRetries.current = 0;
            setError(null);
            setReady(false);
            setRendered(false);
            setChallengeOpen(false);
            setAttempt((value) => value + 1);
          }}
        >
          Retry CAPTCHA
        </Button>
      )}
    </Box>
  );
}

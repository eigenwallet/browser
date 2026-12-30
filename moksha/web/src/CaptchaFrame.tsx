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
const COMPACT_CHECKBOX_HEIGHT = 160;
export const CHALLENGE_HEIGHT = 512;
const CHALLENGE_WIDTH = 324;
export const PAGE_DEADLINE_MS = 15_000;
export const RENDER_DEADLINE_MS = 20_000;

export default function CaptchaFrame({
  url,
  siteKey,
  onToken,
  onChallenge,
}: {
  url: string;
  siteKey: string;
  onToken: (token: string) => void;
  onChallenge?: (open: boolean) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const slot = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({
    width: CHALLENGE_WIDTH,
    height: CHALLENGE_HEIGHT,
  });
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [deadlineError, setDeadlineError] = useState<string | null>(null);
  const [rendered, setRendered] = useState(false);
  const [challengeOpen, setChallengeOpen] = useState(false);
  const [providerError, setProviderError] = useState<string | null>(null);
  const error = providerError ?? deadlineError;
  const [retrying, setRetrying] = useState(false);
  const autoRetries = useRef(0);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const onChallengeRef = useRef(onChallenge);
  onChallengeRef.current = onChallenge;

  useEffect(() => onChallengeRef.current?.(challengeOpen), [challengeOpen]);
  useEffect(() => () => onChallengeRef.current?.(false), []);
  useEffect(() => {
    const element = slot.current;
    if (element === null) return;
    const measure = () => {
      const { width, height } = element.getBoundingClientRect();
      setRoom({ width, height: challengeOpen ? height : CHALLENGE_HEIGHT });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [challengeOpen]);
  const frameWidth = Math.max(room.width, CHALLENGE_WIDTH);
  const scale = Math.min(
    1,
    room.height / CHALLENGE_HEIGHT,
    room.width / CHALLENGE_WIDTH,
  );
  const theme = useTheme().palette.mode;
  const compact = useMediaQuery("(max-width:359.95px)");
  const checkboxHeight = compact ? COMPACT_CHECKBOX_HEIGHT : CHECKBOX_HEIGHT;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const nonce = useMemo(() => crypto.randomUUID(), [attempt]);

  useEffect(() => {
    if (rendered || retrying || error !== null) return;
    const deadline = setTimeout(() => {
      setDeadlineError(
        ready
          ? "The swap website's CAPTCHA page did not show a CAPTCHA. The website may need to be updated."
          : "The swap website's CAPTCHA page did not load.",
      );
    }, ready ? RENDER_DEADLINE_MS : PAGE_DEADLINE_MS);
    return () => clearTimeout(deadline);
  }, [nonce, ready, rendered, retrying, error]);

  useEffect(() => {
    const origin = new URL(url).origin;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const reload = () => {
      retryTimer = undefined;
      setRetrying(false);
      setDeadlineError(null);
      setProviderError(null);
      setReady(false);
      setRendered(false);
      setChallengeOpen(false);
      setAttempt((value) => value + 1);
    };
    const failed = (code: string) => {
      const delay = hcaptchaAutoRetryDelayMs(code, autoRetries.current);
      if (delay === null) {
        setProviderError(`hCaptcha could not complete the CAPTCHA (${code}).`);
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
        setDeadlineError(null);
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
          setRendered(true);
          setDeadlineError(null);
          return;
        case "challenge":
          return setChallengeOpen(data.open === true);
        case "expired":
          setChallengeOpen(false);
          return setProviderError("The CAPTCHA expired. Please solve it again.");
        case "error":
          setChallengeOpen(false);
          return failed(String(data.error));
        case "token":
          setChallengeOpen(false);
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
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 1.5,
        minHeight: challengeOpen ? 0 : undefined,
      }}
    >
      {(!rendered || retrying) && error === null ? (
        <CircularProgressWithSubtitle
          description={
            retrying ? "Reconnecting to hCaptcha…" : "Loading the CAPTCHA…"
          }
        />
      ) : null}
      <Box
        ref={slot}
        sx={{
          position: "relative",
          width: "100%",
          minHeight: 0,
          flex: challengeOpen
            ? `0 1 ${CHALLENGE_HEIGHT * Math.min(1, room.width / CHALLENGE_WIDTH)}px`
            : `0 0 ${checkboxHeight}px`,
        }}
      >
        <Box
          component="iframe"
          key={attempt}
          ref={frame}
          src={url}
          title="CAPTCHA"
          data-testid="captcha-frame"
          sx={{
            position: "absolute",
            top: 0,
            left: challengeOpen ? (room.width - frameWidth) / 2 : 0,
            width: challengeOpen ? frameWidth : "100%",
            height: challengeOpen ? CHALLENGE_HEIGHT : checkboxHeight,
            border: 0,
            colorScheme: theme,
            transformOrigin: "top center",
            transform: challengeOpen ? `scale(${scale})` : undefined,
          }}
        />
      </Box>
      {error === null ? null : (
        <Alert severity="error" sx={{ width: "100%" }}>
          {error}
        </Alert>
      )}
      {error === null ? null : (
        <Button
          variant="outlined"
          sx={{ flex: "none" }}
          onClick={() => {
            autoRetries.current = 0;
            setProviderError(null);
            setDeadlineError(null);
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

import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { CircularProgressWithSubtitle } from "gui-shared/components";
import type { CaptchaChallenge } from "gui-shared/models";
import { useAppDispatch } from "gui-shared/store";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  captchaFinished,
  type BrowserCaptchaChallenge,
} from "./browserTakerSlice";
import { resolveCaptcha } from "./engine";
import { MakerConnectionRetryView } from "./MakerRedialCountdown";
import { secondsUntilRetry } from "./RetryBackoffAlert";

const HCAPTCHA_SCRIPT_ID = "moksha-hcaptcha-api";
const HCAPTCHA_ONLOAD_CALLBACK = "mokshaHcaptchaLoaded";
const HCAPTCHA_SCRIPT_URL = `https://js.hcaptcha.com/1/api.js?onload=${HCAPTCHA_ONLOAD_CALLBACK}&render=explicit`;
export const CAPTCHA_EXPIRY_GRACE_SECS = 2;
export const CAPTCHA_EXPIRED_ERROR =
  "The CAPTCHA challenge expired before the maker confirmed it.";

export const HCAPTCHA_LOAD_TIMEOUT_MS = 20_000;
export const HCAPTCHA_UNREACHABLE_ERROR =
  "hCaptcha did not load. Check that js.hcaptcha.com is reachable, then retry.";

export interface HcaptchaApi {
  render(
    container: HTMLElement,
    options: {
      sitekey: string;
      theme: "light" | "dark";
      size: "normal" | "compact";
      callback: (token: string) => void;
      "expired-callback": () => void;
      "error-callback": (error: string) => void;
    },
  ): string | number;
  reset(widgetId: string | number): void;
  remove(widgetId: string | number): void;
}

interface HcaptchaWindow extends Window {
  hcaptcha?: HcaptchaApi;
  mokshaHcaptchaLoaded?: () => void;
}

let hcaptchaLoad: Promise<HcaptchaApi> | null = null;

function loadedApi(): HcaptchaApi | undefined {
  return (window as HcaptchaWindow).hcaptcha;
}

export function loadHcaptcha(): Promise<HcaptchaApi> {
  const available = loadedApi();
  if (available != null) {
    return Promise.resolve(available);
  }
  if (hcaptchaLoad != null) {
    return hcaptchaLoad;
  }

  hcaptchaLoad = new Promise((resolve, reject) => {
    const hcaptchaWindow = window as HcaptchaWindow;
    const existing = document.querySelector<HTMLScriptElement>(
      `#${HCAPTCHA_SCRIPT_ID}`,
    );
    const script = existing ?? document.createElement("script");
    const deadline = setTimeout(
      () => failed(HCAPTCHA_UNREACHABLE_ERROR),
      HCAPTCHA_LOAD_TIMEOUT_MS,
    );
    const failed = (reason: string) => {
      clearTimeout(deadline);
      script.remove();
      delete hcaptchaWindow.mokshaHcaptchaLoaded;
      hcaptchaLoad = null;
      reject(new Error(reason));
    };
    const ready = () => {
      const api = loadedApi();
      if (api == null) {
        failed("The hCaptcha API loaded without becoming available");
        return;
      }
      clearTimeout(deadline);
      delete hcaptchaWindow.mokshaHcaptchaLoaded;
      resolve(api);
    };
    hcaptchaWindow.mokshaHcaptchaLoaded = ready;
    script.addEventListener(
      "error",
      () => failed("The hCaptcha API could not be loaded"),
      { once: true },
    );
    if (existing != null) {
      return;
    }
    script.id = HCAPTCHA_SCRIPT_ID;
    script.src = HCAPTCHA_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.crossOrigin = "anonymous";
    document.head.appendChild(script);
  });

  return hcaptchaLoad;
}

export function renderHcaptcha(
  api: HcaptchaApi,
  container: HTMLElement,
  siteKey: string,
  theme: "light" | "dark",
  size: "normal" | "compact",
  onToken: (token: string) => void,
  onExpired: () => void,
  onError: (error: string) => void,
): () => void {
  let widgetId: string | number | null = null;
  widgetId = api.render(container, {
    sitekey: siteKey,
    theme,
    size,
    callback: onToken,
    "expired-callback": () => {
      if (widgetId != null) {
        api.reset(widgetId);
      }
      onExpired();
    },
    "error-callback": onError,
  });
  return () => {
    if (widgetId != null) {
      api.remove(widgetId);
    }
  };
}

export function startCaptchaExpiryBackstop(
  challenge: BrowserCaptchaChallenge,
  expire: () => void,
): () => void {
  const deadlineMs =
    challenge.received_at_ms +
    (challenge.timeout_secs + CAPTCHA_EXPIRY_GRACE_SECS) * 1_000;
  let timer: ReturnType<typeof setInterval> | null = null;
  const tick = () => {
    if (secondsUntilRetry(deadlineMs, Date.now()) > 0) {
      return;
    }
    if (timer != null) {
      clearInterval(timer);
      timer = null;
    }
    expire();
  };

  timer = setInterval(tick, 1_000);
  tick();
  return () => {
    if (timer != null) {
      clearInterval(timer);
    }
  };
}

export function hcaptchaAutoRetryDelayMs(
  errorCode: string,
  retriesSoFar: number,
): number | null {
  if (errorCode !== "network-error" && errorCode !== "internal-error") {
    return null;
  }
  return HCAPTCHA_AUTO_RETRY_DELAYS_MS[retriesSoFar] ?? null;
}

const HCAPTCHA_AUTO_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000];

function HcaptchaWidget({
  challenge,
  onToken,
}: {
  challenge: CaptchaChallenge;
  onToken: (token: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const autoRetries = useRef(0);
  const mode = useTheme().palette.mode;
  const compact = useMediaQuery("(max-width:359.95px)");

  useEffect(() => {
    const element = container.current;
    if (element == null) {
      return;
    }
    let active = true;
    let remove: (() => void) | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const failed = (errorCode: string) => {
      if (!active) {
        return;
      }
      const delay = hcaptchaAutoRetryDelayMs(errorCode, autoRetries.current);
      if (delay == null) {
        setError(`hCaptcha could not complete the challenge (${errorCode}).`);
        return;
      }
      autoRetries.current += 1;
      setRetrying(true);
      retryTimer = setTimeout(() => {
        setRetrying(false);
        setReady(false);
        setAttempt((value) => value + 1);
      }, delay);
    };
    loadHcaptcha().then(
      (api) => {
        if (!active) {
          return;
        }
        remove = renderHcaptcha(
          api,
          element,
          challenge.site_key,
          mode,
          compact ? "compact" : "normal",
          onToken,
          () => setError("The challenge expired. Please solve it again."),
          failed,
        );
        setReady(true);
      },
      (failure: unknown) => {
        if (active) {
          setError(
            failure instanceof Error ? failure.message : String(failure),
          );
        }
      },
    );
    return () => {
      active = false;
      clearTimeout(retryTimer);
      remove?.();
    };
  }, [
    attempt,
    challenge.request_id,
    challenge.site_key,
    compact,
    mode,
    onToken,
  ]);

  return (
    <Box sx={{ display: "grid", justifyItems: "center", gap: 2, py: 1 }}>
      {(!ready || retrying) && error == null ? (
        <CircularProgressWithSubtitle
          description={
            retrying ? "Reconnecting to hCaptcha…" : "Loading the challenge…"
          }
        />
      ) : null}
      <Box
        ref={container}
        data-testid="hcaptcha-widget"
        sx={{ maxWidth: "100%" }}
      />
      {error == null ? null : (
        <Alert severity="error" sx={{ width: "100%" }}>
          {error}
        </Alert>
      )}
      {error == null ? null : (
        <Button
          variant="outlined"
          onClick={() => {
            autoRetries.current = 0;
            setReady(false);
            setError(null);
            setAttempt((value) => value + 1);
          }}
        >
          Retry challenge
        </Button>
      )}
    </Box>
  );
}

export function HcaptchaChallengeView({
  submitting,
  error,
  widget,
  onCancel,
}: {
  submitting: boolean;
  error: string | null;
  widget: ReactNode;
  onCancel: () => void;
}) {
  return (
    <Box
      data-testid="captcha-dialog"
      sx={{
        display: "flex",
        flexDirection: "column",
        gap: 2,
        width: "100%",
        maxWidth: "26rem",
        margin: "0 auto",
      }}
    >
      <Box data-testid="captcha-inline">
        <Typography component="h2" variant="h6">
          Confirm you are human
        </Typography>
        <Typography
          variant="body2"
          color="text.secondary"
          data-testid="captcha-reason"
        >
          This maker asks for a CAPTCHA before accepting your connection.
        </Typography>
      </Box>
      {submitting ? (
        <Box data-testid="captcha-verifying">
          <CircularProgressWithSubtitle description="Verifying with the maker…" />
        </Box>
      ) : (
        <Box data-testid="captcha-challenge">{widget}</Box>
      )}
      {error == null ? null : (
        <Alert severity="error" data-testid="captcha-submit-error">
          {error}
        </Alert>
      )}
      <Button
        disabled={submitting}
        onClick={onCancel}
        sx={{ alignSelf: "center" }}
      >
        Cancel connection
      </Button>
    </Box>
  );
}

export function HcaptchaFailure({
  error,
  onRetry,
  retryDisabled = false,
}: {
  error: string;
  onRetry: () => void;
  retryDisabled?: boolean;
}) {
  return (
    <MakerConnectionRetryView
      description="Waiting for the next maker connection attempt"
      detail={error}
      onRetry={onRetry}
      retryDisabled={retryDisabled}
      testId="captcha-failure"
    />
  );
}

export default function HcaptchaChallenge({
  challenge,
}: {
  challenge: BrowserCaptchaChallenge;
}) {
  const dispatch = useAppDispatch();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () =>
      startCaptchaExpiryBackstop(challenge, () =>
        dispatch(
          captchaFinished({
            request_id: challenge.request_id,
            error: CAPTCHA_EXPIRED_ERROR,
          }),
        ),
      ),
    [challenge, dispatch],
  );

  const submit = useCallback(
    (token?: string) => {
      if (submitting) {
        return;
      }
      setSubmitting(true);
      setError(null);
      resolveCaptcha(challenge.request_id, token).catch((failure: unknown) => {
        setSubmitting(false);
        setError(failure instanceof Error ? failure.message : String(failure));
      });
    },
    [challenge.request_id, submitting],
  );

  return (
    <HcaptchaChallengeView
      submitting={submitting}
      error={error}
      onCancel={() => submit()}
      widget={
        <HcaptchaWidget
          key={challenge.request_id}
          challenge={challenge}
          onToken={(token) => submit(token)}
        />
      }
    />
  );
}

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
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { type BrowserCaptchaChallenge } from "./browserTakerSlice";
import { usesExtension } from "./extensionTransport";
import { extensionCaptchas } from "./connectedCaptcha";
import {
  answerWebsiteCaptcha,
  subscribeWebsiteCaptcha,
  websiteCaptchaSnapshot,
} from "./websiteCaptcha";
import { MakerConnectionRetryView } from "./MakerRedialCountdown";
import { secondsUntilRetry } from "./RetryBackoffAlert";

import {
  loadHcaptcha,
  renderHcaptcha,
  hcaptchaAutoRetryDelayMs,
} from "./hcaptchaApi";
import { ExtensionCaptcha } from "./ExtensionCaptcha";
export {
  loadHcaptcha,
  renderHcaptcha,
  hcaptchaAutoRetryDelayMs,
  HCAPTCHA_LOAD_TIMEOUT_MS,
  HCAPTCHA_UNREACHABLE_ERROR,
  type HcaptchaApi,
} from "./hcaptchaApi";

export const CAPTCHA_EXPIRY_GRACE_SECS = 2;
export const CAPTCHA_EXPIRED_ERROR =
  "The CAPTCHA challenge expired before the maker confirmed it.";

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
      <Box data-testid="captcha-heading">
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
  if (usesExtension) return <WebsiteHcaptchaChallenge challenge={challenge} />;
  return <ExtensionHcaptchaChallenge challenge={challenge} />;
}

function WebsiteHcaptchaChallenge({
  challenge,
}: {
  challenge: BrowserCaptchaChallenge;
}) {
  const requests = useSyncExternalStore(
    subscribeWebsiteCaptcha,
    websiteCaptchaSnapshot,
    websiteCaptchaSnapshot,
  );
  const request = requests.get(challenge.request_id);
  const submit = useCallback(
    (token?: string) => answerWebsiteCaptcha(challenge.request_id, token),
    [challenge.request_id],
  );
  if (!request)
    return (
      <CircularProgressWithSubtitle description="Waiting for the extension…" />
    );
  return (
    <HcaptchaChallengeView
      submitting={request.submitted}
      error={request.error}
      onCancel={() => submit()}
      widget={<HcaptchaWidget challenge={challenge} onToken={submit} />}
    />
  );
}

function ExtensionHcaptchaChallenge({
  challenge,
}: {
  challenge: BrowserCaptchaChallenge;
}) {
  const requests = useSyncExternalStore(
    extensionCaptchas.subscribe,
    extensionCaptchas.snapshot,
    extensionCaptchas.snapshot,
  );
  const request = requests.get(challenge.request_id);
  const submit = useCallback(
    (token?: string) => {
      void extensionCaptchas.submit(challenge.request_id, token);
    },
    [challenge.request_id],
  );
  if (!request)
    return (
      <CircularProgressWithSubtitle description="Preparing the challenge…" />
    );
  return (
    <HcaptchaChallengeView
      submitting={request.submitted}
      error={request.error}
      onCancel={() => submit()}
      widget={<ExtensionCaptcha challenge={challenge} onToken={submit} />}
    />
  );
}

import { Alert, Box, Button, GlobalStyles, Typography } from "@mui/material";
import { CircularProgressWithSubtitle } from "gui-shared/components";
import { useState, type ReactNode } from "react";
import {
  type BrowserCaptchaChallenge,
  selectDeliveredChallenges,
} from "@/state/captchaSlice";
import { useBrowserSelector } from "@/state/store";
import { isWidget } from "@/extension/platform/extensionRole";
import { answerWebsiteCaptcha } from "@/website/websiteCaptcha";
import CaptchaFrame, { CHALLENGE_HEIGHT } from "@/CaptchaFrame";
import { widgetSite } from "@/widgetTransport";
import { MakerConnectionRetryView } from "@/features/swap/MakerRedialCountdown";
import ExtensionCaptchaPrompt from "@/extension/captcha/ExtensionCaptchaPrompt";

export const CAPTCHA_EXPIRY_GRACE_SECS = 2;
const CHALLENGE_DIALOG_CHROME = 140;
export const CAPTCHA_EXPIRED_ERROR =
  "The CAPTCHA challenge expired before the maker confirmed it.";

export function startCaptchaExpiryBackstop(
  challenge: BrowserCaptchaChallenge,
  expire: () => void,
): () => void {
  const deadlineMs =
    challenge.received_at_ms +
    (challenge.timeout_secs + CAPTCHA_EXPIRY_GRACE_SECS) * 1_000;
  const timer = setTimeout(expire, Math.max(0, deadlineMs - Date.now()));
  return () => clearTimeout(timer);
}

export function HcaptchaChallengeView({
  submitting,
  error,
  widget,
  challengeOpen = false,
  onCancel,
  onSetAside,
}: {
  submitting: boolean;
  error: string | null;
  widget: ReactNode;
  challengeOpen?: boolean;
  onCancel: () => void;
  onSetAside: () => void;
}) {
  return (
    <Box
      data-testid="captcha-dialog"
      sx={{
        display: "flex",
        flexDirection: "column",
        gap: 2,
        width: "100%",
        minHeight: challengeOpen ? 0 : undefined,
        flex: challengeOpen ? undefined : "none",
      }}
    >
      <Box
        data-testid="captcha-heading"
        sx={{ display: challengeOpen ? "none" : "grid", gap: 0.5 }}
      >
        <Typography component="h2" variant="h6">
          CAPTCHA
        </Typography>
        <Typography
          variant="body2"
          color="text.secondary"
          data-testid="captcha-reason"
        >
          Complete this CAPTCHA to connect to the maker.
        </Typography>
      </Box>
      {submitting ? (
        <Box data-testid="captcha-verifying">
          <CircularProgressWithSubtitle description="Verifying the CAPTCHA with the maker…" />
        </Box>
      ) : (
        <Box
          data-testid="captcha-challenge"
          sx={{
            display: "flex",
            flexDirection: "column",
            minHeight: challengeOpen ? 0 : undefined,
          }}
        >
          {widget}
        </Box>
      )}
      {error == null ? null : (
        <Alert severity="error" data-testid="captcha-submit-error">
          {error}
        </Alert>
      )}
      <Box
        sx={{
          flex: "none",
          display: "flex",
          justifyContent: "space-between",
          gap: 1,
        }}
      >
        <Button
          color="inherit"
          data-testid="captcha-not-now"
          onClick={onSetAside}
        >
          Not now
        </Button>
        <Button disabled={submitting} onClick={onCancel}>
          Cancel
        </Button>
      </Box>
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
  onSetAside,
}: {
  challenge: BrowserCaptchaChallenge;
  onSetAside: () => void;
}) {
  if (isWidget)
    return (
      <WidgetHcaptchaChallenge challenge={challenge} onSetAside={onSetAside} />
    );
  return (
    <ExtensionCaptchaPrompt
      requestId={challenge.request_id}
      onSetAside={onSetAside}
    />
  );
}

function WidgetHcaptchaChallenge({
  challenge,
  onSetAside,
}: {
  challenge: BrowserCaptchaChallenge;
  onSetAside: () => void;
}) {
  const request = useBrowserSelector(
    (state) => selectDeliveredChallenges(state)[challenge.request_id],
  );
  const [challengeOpen, setChallengeOpen] = useState(false);
  const submit = (token?: string) =>
    answerWebsiteCaptcha(challenge.request_id, token);
  if (!request)
    return (
      <CircularProgressWithSubtitle description="Waiting for the extension…" />
    );
  const open = challengeOpen && !request.submitted;
  return (
    <>
      {open && (
        <GlobalStyles
          styles={{
            '[data-testid="swap-widget"]': {
              minHeight: CHALLENGE_HEIGHT + CHALLENGE_DIALOG_CHROME,
            },
          }}
        />
      )}
      <HcaptchaChallengeView
        submitting={request.submitted}
        error={request.error}
        challengeOpen={open}
        onCancel={() => submit()}
        onSetAside={onSetAside}
        widget={
          <CaptchaFrame
            url={widgetSite().captchaUrl}
            siteKey={challenge.site_key}
            onToken={submit}
            onChallenge={setChallengeOpen}
          />
        }
      />
    </>
  );
}

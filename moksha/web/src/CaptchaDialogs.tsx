import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogContent,
  Typography,
} from "@mui/material";
import { useEffect, useState } from "react";
import { useBrowserSelector } from "./store";
import { makerDialAddresses } from "./browserTakerSlice";
import HcaptchaChallenge, {
  startCaptchaExpiryBackstop,
  CAPTCHA_EXPIRED_ERROR,
} from "./HcaptchaChallenge";
import { captchaFinished } from "./browserTakerSlice";
import { useAppDispatch } from "gui-shared/store";
import { solveCaptcha } from "./engine";
import { usesExtension } from "./extensionTransport";

export default function CaptchaDialogs() {
  const challenge = useBrowserSelector(
    (state) => state.browserTaker.captchaChallenges[0],
  );
  const error = useBrowserSelector((state) => state.browserTaker.captchaError);
  const network = useBrowserSelector((state) => state.browserTaker.network);
  const dispatch = useAppDispatch();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    if (!challenge) return;
    setDismissed(null);
    setRetryError(null);
    if (usesExtension) return;
    return startCaptchaExpiryBackstop(challenge, () =>
      dispatch(
        captchaFinished({
          request_id: challenge.request_id,
          resolution: { type: "Failed", content: CAPTCHA_EXPIRED_ERROR },
        }),
      ),
    );
  }, [challenge, dispatch]);
  const retry = async () => {
    setRetrying(true);
    setRetryError(null);
    try {
      await solveCaptcha(makerDialAddresses(network));
      setDismissed(error);
    } catch (failure) {
      setRetryError(
        failure instanceof Error ? failure.message : String(failure),
      );
    } finally {
      setRetrying(false);
    }
  };
  const open =
    challenge !== undefined || (error !== null && error !== dismissed);
  return (
    <Dialog
      open={open}
      disableEscapeKeyDown
      disableEnforceFocus
      maxWidth={false}
      fullWidth
      aria-label={
        challenge ? "Maker verification" : "Maker verification failed"
      }
      data-testid="maker-captcha-modal"
      slotProps={{
        paper: {
          sx: {
            borderRadius: 4,
            maxWidth: 360,
            width: { xs: "calc(100% - 16px)", sm: "calc(100% - 64px)" },
            m: { xs: 1, sm: 4 },
          },
        },
      }}
    >
      <DialogContent sx={{ p: { xs: 2, sm: 3 } }}>
        {challenge ? (
          <HcaptchaChallenge key={challenge.request_id} challenge={challenge} />
        ) : (
          <Box
            sx={{ display: "grid", gap: 2 }}
            data-testid="captcha-failure-dialog"
          >
            <Typography variant="h6" component="h2">
              Verification didn’t finish
            </Typography>
            <Typography color="text.secondary">
              The maker hasn’t verified this connection. Retry to get a new
              challenge.
            </Typography>
            <Alert severity="error">{retryError ?? error}</Alert>
            <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 1 }}>
              <Button disabled={retrying} onClick={() => setDismissed(error)}>
                Close
              </Button>
              <Button
                variant="contained"
                disabled={retrying}
                onClick={() => void retry()}
              >
                {retrying ? "Connecting…" : "Retry verification"}
              </Button>
            </Box>
          </Box>
        )}
      </DialogContent>
    </Dialog>
  );
}

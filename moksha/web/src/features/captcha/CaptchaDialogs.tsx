import ShieldOutlined from "@mui/icons-material/ShieldOutlined";
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Dialog,
  DialogContent,
  Snackbar,
  Typography,
} from "@mui/material";
import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { shallowEqual } from "react-redux";
import { useAppDispatch } from "gui-shared/store";
import { useBrowserSelector } from "@/state/store";
import { keptAside, selectStarts } from "./captchaAside";
import {
  captchaFinished,
  captchaReopened,
  captchaSetAside,
  selectCaptchaAside,
  selectCaptchaChallenges,
  selectCaptchaError,
  selectCaptchaOtherMethodsRunning,
  selectCaptchaRequest,
  type BrowserCaptchaChallenge,
} from "@/state/captchaSlice";
import { makerDialAddresses } from "@/state/makerSlice";
import HcaptchaChallenge, {
  startCaptchaExpiryBackstop,
  CAPTCHA_EXPIRED_ERROR,
} from "./HcaptchaChallenge";
import { solveCaptcha } from "@/engine-client/engine";
import { usesExtension } from "@/engine-client/extensionTransport";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";

const CAPTCHA_WAITING = "A maker is waiting for a CAPTCHA. Solve CAPTCHA";

export default function CaptchaDialogs({
  onlyRequired = false,
  barSlot,
}: {
  barSlot?: HTMLElement | null;
  onlyRequired?: boolean;
}) {
  const challenges = useBrowserSelector(
    (state) =>
      selectCaptchaChallenges(state).filter(
        (check) =>
          !selectCaptchaOtherMethodsRunning(state).includes(check.request_id),
      ),
    shallowEqual,
  );
  const starts = useBrowserSelector(selectStarts, shallowEqual);
  const challenge = onlyRequired
    ? starts.length > 0
      ? challenges[0]
      : challenges.find((check) => check.required)
    : challenges[0];
  const aside = useBrowserSelector(selectCaptchaAside);
  const error = useBrowserSelector(selectCaptchaError);
  const captchaRequest = useBrowserSelector(selectCaptchaRequest);
  const dispatch = useAppDispatch();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [awaitingRequest, setAwaitingRequest] = useState(false);
  const [shown, setShown] = useState<BrowserCaptchaChallenge | undefined>(
    undefined,
  );
  const [sendFailure, retry, sending] = useActionState(async () => {
    dispatch(captchaReopened());
    setRequestError(null);
    try {
      await solveCaptcha(makerDialAddresses(BUILD_NETWORK));
      setAwaitingRequest(true);
      return null;
    } catch (failure) {
      return {
        shownId: shown?.request_id,
        error: failure instanceof Error ? failure.message : String(failure),
      };
    }
  }, null);
  const retrying = sending || awaitingRequest;
  const retryError = sending
    ? null
    : (requestError ??
      (sendFailure !== null && sendFailure.shownId === shown?.request_id
        ? sendFailure.error
        : null));
  const reopenButton = useRef<HTMLButtonElement>(null);
  const focusBar = useRef(false);

  if (challenge !== undefined && challenge !== shown) {
    setShown(challenge);
    setDismissed(null);
    setRequestError(null);
  }
  if (awaitingRequest && captchaRequest.type !== "pending") {
    setAwaitingRequest(false);
    if (captchaRequest.type === "failed") setRequestError(captchaRequest.error);
    else setDismissed(error);
  }
  useEffect(() => {
    if (!challenge || usesExtension) return;
    return startCaptchaExpiryBackstop(challenge, () =>
      dispatch(
        captchaFinished({
          request_id: challenge.request_id,
          resolution: { type: "Failed", content: CAPTCHA_EXPIRED_ERROR },
        }),
      ),
    );
  }, [challenge, dispatch]);

  const pending =
    challenge !== undefined && !keptAside(aside, starts, challenge)
      ? challenge
      : undefined;
  const failureOpen =
    pending === undefined &&
    error !== null &&
    error !== dismissed &&
    (!onlyRequired || starts.length > 0) &&
    !(shown !== undefined && keptAside(aside, starts, shown));
  const barOpen = challenge !== undefined && pending === undefined;

  useEffect(() => {
    if (!barOpen || !focusBar.current) return;
    focusBar.current = false;
    if (reopenButton.current === null) {
      throw new Error("The CAPTCHA bar opened without its button");
    }
    reopenButton.current.focus();
  }, [barOpen]);

  const setAside = (check: BrowserCaptchaChallenge) => {
    focusBar.current = true;
    dispatch(captchaSetAside({ request_id: check.request_id, starts }));
  };
  const close = () => {
    if (pending !== undefined) return setAside(pending);
    if (!retrying) setDismissed(error);
  };

  const chip = (
    <ButtonBase
      ref={reopenButton}
      title={CAPTCHA_WAITING}
      aria-label={CAPTCHA_WAITING}
      data-testid="captcha-reopen"
      onClick={() => dispatch(captchaReopened())}
      sx={{
        flex: "none",
        height: 36,
        px: { xs: 1.125, sm: 1.5 },
        gap: 0.75,
        borderRadius: 999,
        bgcolor: "action.hover",
        color: "text.primary",
        fontFamily: "inherit",
        fontSize: "0.875rem",
        fontWeight: 500,
        lineHeight: 1,
        whiteSpace: "nowrap",
        "&:hover": { bgcolor: "action.selected" },
        "&.Mui-focusVisible": {
          outline: "2px solid",
          outlineColor: "text.primary",
          outlineOffset: 2,
        },
      }}
    >
      <ShieldOutlined sx={{ fontSize: 18, color: "primary.main" }} />
      <Box component="span" sx={{ display: { xs: "none", sm: "inline" } }}>
        Solve CAPTCHA
      </Box>
    </ButtonBase>
  );

  return (
    <>
      <Dialog
        open={pending !== undefined || failureOpen}
        onClose={close}
        disableEnforceFocus
        maxWidth={false}
        fullWidth
        aria-label={failureOpen ? "CAPTCHA failed" : "CAPTCHA"}
        data-testid="maker-captcha-modal"
        data-dialog-purpose="captcha"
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
          {!failureOpen && challenge !== undefined ? (
            <HcaptchaChallenge
              key={challenge.request_id}
              challenge={challenge}
              onSetAside={() => setAside(challenge)}
            />
          ) : (
            <Box
              sx={{ display: "grid", gap: 2 }}
              data-testid="captcha-failure-dialog"
            >
              <Typography variant="h6" component="h2">
                CAPTCHA didn’t finish
              </Typography>
              <Typography color="text.secondary">
                The maker hasn’t accepted the CAPTCHA. Retry to get a new
                CAPTCHA.
              </Typography>
              <Alert severity="error">{retryError ?? error}</Alert>
              <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 1 }}>
                <Button disabled={retrying} onClick={() => setDismissed(error)}>
                  Close
                </Button>
                <Button
                  variant="contained"
                  data-testid="captcha-retry"
                  disabled={retrying}
                  onClick={() => startTransition(retry)}
                >
                  {retrying ? "Opening CAPTCHA…" : "Retry CAPTCHA"}
                </Button>
              </Box>
            </Box>
          )}
        </DialogContent>
      </Dialog>
      {barSlot === undefined ? (
        <Snackbar
          open={barOpen}
          anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
          data-testid="captcha-set-aside"
        >
          {chip}
        </Snackbar>
      ) : (
        barOpen && barSlot !== null && createPortal(chip, barSlot)
      )}
    </>
  );
}

import ShieldOutlined from "@mui/icons-material/ShieldOutlined";
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Dialog,
  DialogContent,
  GlobalStyles,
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
import { selectEngineLifecycle } from "@/state/engineSlice";
import { keptAside, selectStarts } from "./captchaAside";
import {
  captchaFinished,
  captchaReopened,
  captchaSetAside,
  failedMakerPeer,
  selectCaptchaAside,
  selectCaptchaChallenges,
  selectCaptchaError,
  selectCaptchaErrorRequest,
  selectCaptchaErrorMaker,
  selectCaptchaOtherMethodsRunning,
  selectCaptchaRequest,
  selectCaptchaRetryFailures,
  type BrowserCaptchaChallenge,
} from "@/state/captchaSlice";
import { captchaRetryAddresses } from "@/state/makerSlice";
import HcaptchaChallenge, {
  startCaptchaExpiryBackstop,
  CAPTCHA_EXPIRED_ERROR,
} from "./HcaptchaChallenge";
import { solveCaptcha } from "@/engine-client/engine";
import { CHALLENGE_HEIGHT } from "@/CaptchaFrame";
import { isWidget } from "@/extension/platform/extensionRole";
import { notchSx } from "@/shared/ui/notch";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";

const CAPTCHA_WAITING = "A maker is waiting for a CAPTCHA. Solve CAPTCHA";
const AUTO_RETRY_SECONDS = 5;
const WIDGET_HEIGHT = CHALLENGE_HEIGHT + 140;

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
  const failed = useBrowserSelector(selectCaptchaErrorRequest);
  const errorRequest = failed?.request_id ?? null;
  const errorMaker = useBrowserSelector(selectCaptchaErrorMaker);
  const errorPeer = useBrowserSelector((state) =>
    failedMakerPeer(state.captcha),
  );
  const captchaRequest = useBrowserSelector(selectCaptchaRequest);
  const failures = useBrowserSelector(selectCaptchaRetryFailures);
  const engineDead = useBrowserSelector(
    (state) => selectEngineLifecycle(state).phase === "dead",
  );
  const dispatch = useAppDispatch();
  const [dismissedRequest, setDismissedRequest] = useState<string | null>(
    null,
  );
  const [shown, setShown] = useState<BrowserCaptchaChallenge | undefined>(
    undefined,
  );
  const [attempt, retry, sending] = useActionState(async () => {
    if (isWidget) dispatch(captchaReopened());
    const before = { id: errorRequest, failures };
    try {
      await solveCaptcha(captchaRetryAddresses(BUILD_NETWORK, errorMaker));
      return { ...before, error: null };
    } catch (failure) {
      return {
        ...before,
        error: failure instanceof Error ? failure.message : String(failure),
      };
    }
  }, null);
  const current =
    attempt?.id === errorRequest && attempt.failures === failures
      ? attempt
      : null;
  const requestPending = captchaRequest.type === "pending";
  const retrying = sending || requestPending || current?.error === null;
  const retryingThisFailure = requestPending
    ? captchaRequest.retryOf === errorRequest
    : retrying;
  const message = retrying ? error : (current?.error ?? error);
  const [retryIn, setRetryIn] = useState(AUTO_RETRY_SECONDS);
  const [autoRetriedMakers, setAutoRetriedMakers] = useState<
    (string | undefined)[]
  >([]);
  const autoRetried = autoRetriedMakers.includes(errorPeer);
  const reopenButton = useRef<HTMLButtonElement>(null);
  const focusBar = useRef(false);

  if (challenge !== undefined && challenge !== shown) setShown(challenge);
  const ownFailure =
    errorRequest !== null && shown?.request_id === errorRequest;
  if (ownFailure && requestPending && retryingThisFailure && !autoRetried)
    setAutoRetriedMakers([...autoRetriedMakers, errorPeer]);
  useEffect(() => {
    if (!challenge || isWidget) return;
    return startCaptchaExpiryBackstop(challenge, () =>
      dispatch(
        captchaFinished({
          request_id: challenge.request_id,
          resolution: { type: "Failed", content: CAPTCHA_EXPIRED_ERROR },
        }),
      ),
    );
  }, [challenge, dispatch]);

  const [opened, setOpened] = useState<string | null>(null);
  const barOpen =
    challenge !== undefined &&
    (isWidget
      ? keptAside(aside, starts, challenge)
      : opened !== challenge.request_id);
  const pending = barOpen ? undefined : challenge;
  const failureOpen =
    !engineDead &&
    error !== null &&
    errorRequest !== dismissedRequest &&
    (!onlyRequired || starts.length > 0) &&
    failed !== null &&
    (isWidget
      ? challenge === undefined && !keptAside(aside, starts, failed)
      : opened === errorRequest);
  if (
    autoRetriedMakers.length > 0 &&
    challenge === undefined &&
    error === null
  )
    setAutoRetriedMakers([]);
  const autoRetry =
    failureOpen &&
    !retrying &&
    current === null &&
    failures === 0 &&
    !autoRetried &&
    ownFailure;
  useEffect(() => {
    if (!autoRetry) return;
    let seconds = AUTO_RETRY_SECONDS;
    const timer = setInterval(() => {
      seconds -= 1;
      setRetryIn(seconds);
      if (seconds > 0) return;
      clearInterval(timer);
      if (document.hidden) return;
      setAutoRetriedMakers((makers) => [...makers, errorPeer]);
      startTransition(retry);
    }, 1000);
    return () => {
      clearInterval(timer);
      setRetryIn(AUTO_RETRY_SECONDS);
    };
  }, [autoRetry, errorRequest, errorPeer, retry]);

  useEffect(() => {
    if (!barOpen || !focusBar.current || barSlot === null) return;
    focusBar.current = false;
    if (reopenButton.current === null) {
      throw new Error("The CAPTCHA bar opened without its button");
    }
    reopenButton.current.focus();
  }, [barOpen, barSlot]);

  const setAside = (check: BrowserCaptchaChallenge) => {
    focusBar.current = true;
    if (isWidget)
      dispatch(captchaSetAside({ request_id: check.request_id, starts }));
    else setOpened(null);
  };
  const close = () => {
    if (pending !== undefined) return setAside(pending);
    if (!retryingThisFailure) setDismissedRequest(errorRequest);
  };

  const chip = (
    <ButtonBase
      ref={reopenButton}
      title={CAPTCHA_WAITING}
      aria-label={CAPTCHA_WAITING}
      data-testid="captcha-reopen"
      onClick={() => {
        if (isWidget) dispatch(captchaReopened());
        else if (challenge) setOpened(challenge.request_id);
      }}
      sx={
        isWidget
          ?
            [
              notchSx,
              {
                gap: 0.5,
                color: "text.primary",
                whiteSpace: "nowrap",
                "&.Mui-focusVisible": {
                  outline: "2px solid",
                  outlineColor: "text.primary",
                  outlineOffset: -2,
                },
              },
            ]
          : {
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
            }
      }
    >
      <ShieldOutlined
        sx={{ fontSize: isWidget ? 14 : 18, color: "primary.main" }}
      />
      <Box
        component="span"
        sx={{ display: isWidget ? "inline" : { xs: "none", sm: "inline" } }}
      >
        Solve CAPTCHA
      </Box>
    </ButtonBase>
  );

  const dialogOpen = pending !== undefined || failureOpen;
  return (
    <>
      {isWidget && dialogOpen && (
        <GlobalStyles
          styles={{
            '[data-testid="swap-widget"]': { minHeight: WIDGET_HEIGHT },
            '[data-testid="swap-widget"] > *': { filter: "brightness(0.6)" },
          }}
        />
      )}
      <Dialog
        open={dialogOpen}
        transitionDuration={{ exit: 0 }}
        onClose={close}
        disableEnforceFocus
        maxWidth={false}
        fullWidth
        aria-label={failureOpen ? "CAPTCHA failed" : "CAPTCHA"}
        data-testid="maker-captcha-modal"
        slotProps={{
          ...(isWidget && {
            backdrop: { sx: { bgcolor: "transparent" } },
          }),
          paper: {
            sx: {
              borderRadius: 4,
              maxWidth: 360,
              height: 340,
              width: { xs: "calc(100% - 16px)", sm: "calc(100% - 64px)" },
              m: { xs: 1, sm: 4 },
              ...(isWidget && {
                "&&": {
                  m: 1,
                  width: "calc(100% - 16px)",
                  maxWidth: "none",
                  height: WIDGET_HEIGHT - 16,
                  maxHeight: "calc(100% - 16px)",
                  borderRadius: 4,
                },
              }),
            },
          },
        }}
      >
        <DialogContent
          sx={{
            p: { xs: 2, sm: 3 },
            ...(isWidget && { px: { xs: 1.5, sm: 1.5 } }),
            display: "flex",
            flexDirection: "column",
            minHeight: 0,
          }}
        >
          {failureOpen ? (
            <Box
              sx={{ display: "flex", flexDirection: "column", gap: 2, flex: 1 }}
              data-testid="captcha-failure-dialog"
            >
              <Typography variant="h6" component="h2">
                CAPTCHA didn’t finish
              </Typography>
              <Typography color="text.secondary">
                The maker hasn’t accepted the CAPTCHA. Retry to get a new
                CAPTCHA.
              </Typography>
              {!ownFailure && errorMaker && (
                <Typography
                  variant="body2"
                  sx={{ fontFamily: "monospace", overflowWrap: "anywhere" }}
                >
                  {errorMaker}
                </Typography>
              )}
              <Alert severity="error">{message}</Alert>
              {autoRetry && retryIn > 0 && (
                <Typography
                  variant="body2"
                  color="text.secondary"
                  data-testid="captcha-auto-retry"
                >
                  Retrying in {retryIn} s.
                </Typography>
              )}
              <Box
                sx={{
                  display: "flex",
                  justifyContent: "flex-end",
                  gap: 1,
                  mt: "auto",
                }}
              >
                <Button disabled={retryingThisFailure} onClick={close}>
                  Close
                </Button>
                <Button
                  variant="contained"
                  data-testid="captcha-retry"
                  disabled={retrying}
                  onClick={() => startTransition(retry)}
                >
                  {retryingThisFailure ? "Opening CAPTCHA…" : "Retry CAPTCHA"}
                </Button>
              </Box>
            </Box>
          ) : pending ? (
            <HcaptchaChallenge
              key={pending.request_id}
              challenge={pending}
              onSetAside={() => setAside(pending)}
            />
          ) : null}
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

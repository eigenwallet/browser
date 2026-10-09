import ErrorOutline from "@mui/icons-material/ErrorOutline";
import VerifiedUserOutlined from "@mui/icons-material/VerifiedUserOutlined";
import {
  Avatar,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogContent,
  Paper,
  Snackbar,
  Typography,
} from "@mui/material";
import { useAppDispatch } from "gui-shared/store";
import {
  captchaRequested,
  captchaRequestSettled,
  makerDialAddresses,
  selectEndpoints,
} from "./browserTakerSlice";
import { solveCaptcha } from "./engine";
import HcaptchaChallenge from "./HcaptchaChallenge";
import { useBrowserSelector } from "./store";

export default function CaptchaOffer() {
  const { maker } = useBrowserSelector(selectEndpoints);
  const network = useBrowserSelector((state) => state.browserTaker.network);
  const available = useBrowserSelector(
    (state) => state.browserTaker.captchaAvailable,
  );
  const optional = useBrowserSelector(
    (state) =>
      state.browserTaker.captchaChallenges.find(
        (challenge) => !challenge.required,
      ) ?? null,
  );
  const captchaRequest = useBrowserSelector(
    (state) => state.browserTaker.captchaRequest,
  );
  const dispatch = useAppDispatch();
  const requesting = captchaRequest.type === "pending";
  const error = captchaRequest.type === "failed" ? captchaRequest.error : null;

  const request = () => {
    dispatch(captchaRequested());
    solveCaptcha(makerDialAddresses(network, maker.trim())).catch(
      (failure: unknown) =>
        dispatch(
          captchaRequestSettled(
            failure instanceof Error ? failure.message : String(failure),
          ),
        ),
    );
  };

  return (
    <>
      <Snackbar
        open={available && optional == null}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
      >
        <Paper
          elevation={0}
          data-testid="captcha-offer"
          sx={{
            display: "flex",
            alignItems: "center",
            gap: 1.5,
            py: 1.25,
            pl: 1.25,
            pr: 1.5,
            borderRadius: 4,
            bgcolor: "#262626",
            color: "#ffffff",
            boxShadow: "0 8px 32px rgba(0, 0, 0, 0.32)",
            maxWidth: "min(26rem, calc(100vw - 32px))",
          }}
        >
          <Avatar
            sx={{
              bgcolor: error == null ? "primary.main" : "warning.main",
              color: "primary.contrastText",
              width: 40,
              height: 40,
            }}
          >
            {error == null ? <VerifiedUserOutlined /> : <ErrorOutline />}
          </Avatar>
          <Box sx={{ minWidth: 0, flex: 1 }}>
            <Typography variant="subtitle2" noWrap>
              {error == null
                ? "Verify once, swap faster"
                : "Couldn't open the check"}
            </Typography>
            <Typography
              variant="caption"
              noWrap
              component="p"
              sx={{ color: "rgba(255, 255, 255, 0.72)" }}
            >
              {error == null ? "One quick CAPTCHA for this maker" : error}
            </Typography>
          </Box>
          <Button
            variant="contained"
            size="small"
            disableElevation
            disabled={requesting}
            onClick={request}
            startIcon={
              requesting ? <CircularProgress size={14} color="inherit" /> : null
            }
            sx={{
              borderRadius: 999,
              flexShrink: 0,
              px: 2,
              fontWeight: 700,
              bgcolor: "#ffffff",
              color: "#000000",
              "&:hover": { bgcolor: "#e2e2e2" },
              "&.Mui-disabled": {
                bgcolor: "rgba(255, 255, 255, 0.24)",
                color: "rgba(255, 255, 255, 0.72)",
              },
            }}
          >
            {requesting ? "Connecting" : error == null ? "Verify" : "Retry"}
          </Button>
        </Paper>
      </Snackbar>
      <Dialog open={optional != null} maxWidth="xs" fullWidth>
        <DialogContent>
          {optional == null ? null : (
            <HcaptchaChallenge key={optional.request_id} challenge={optional} />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

import { Alert, Box, Button, Typography } from "@mui/material";
import { OpenInNew, VerifiedUserOutlined } from "@mui/icons-material";
import { useState } from "react";
import { CircularProgressWithSubtitle } from "gui-shared/components";
import { cancelCaptcha } from "@/engine-client/engine";
import { selectDelegatedChallenges } from "@/state/captchaSlice";
import { useBrowserSelector } from "@/state/store";
import { selectConnectedOrigins } from "@/state/websitesSlice";
import {
  openExtensionSite,
  usePreferredSwapSite,
} from "@/extension/sites/extensionSite";

export default function ExtensionCaptchaPrompt({
  requestId,
  onSetAside,
}: {
  requestId: string;
  onSetAside: () => void;
}) {
  const request = useBrowserSelector(
    (state) => selectDelegatedChallenges(state)[requestId],
  );
  const connected = useBrowserSelector(selectConnectedOrigins);
  const preferred = usePreferredSwapSite();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!request) return null;

  const origins = connected.length === 0 ? [preferred] : connected;
  const open = async (origin: string) => {
    setOpening(true);
    setError(null);
    try {
      await openExtensionSite(origin);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setOpening(false);
    }
  };
  return (
    <Box
      data-testid="captcha-dialog"
      sx={{ display: "flex", flexDirection: "column", gap: 2, flex: 1 }}
    >
      <Box data-testid="extension-captcha-prompt">
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
          <VerifiedUserOutlined
            sx={{ color: "primary.main", fontSize: 28, flexShrink: 0 }}
          />
          <Typography component="h2" variant="h6">
            The maker needs a CAPTCHA
          </Typography>
        </Box>
        <Typography color="text.secondary" sx={{ mt: 1 }}>
          Complete it on the swap website.
        </Typography>
      </Box>
      <Box sx={{ display: "grid", gap: 2, my: "auto" }}>
        {request.submitted ? (
          <CircularProgressWithSubtitle description="Waiting for the maker…" />
        ) : (
          origins.map((origin) => (
            <Button
              key={origin}
              variant="contained"
              endIcon={<OpenInNew />}
              sx={{ textTransform: "none", overflowWrap: "anywhere" }}
              disabled={opening}
              onClick={() => void open(origin)}
            >
              {`Open ${new URL(origin).hostname}`}
            </Button>
          ))
        )}
      </Box>
      {error !== null && <Alert severity="error">{error}</Alert>}
      {request.error !== null && (
        <Alert severity="error">{request.error}</Alert>
      )}
      <Box sx={{ display: "flex", justifyContent: "space-between", gap: 1 }}>
        <Button
          color="inherit"
          data-testid="captcha-not-now"
          onClick={onSetAside}
        >
          Not now
        </Button>
        <Button
          disabled={request.submitted}
          onClick={() =>
            cancelCaptcha(requestId).catch((failure: unknown) => {
              setError(
                failure instanceof Error ? failure.message : String(failure),
              );
            })
          }
        >
          Cancel connection
        </Button>
      </Box>
    </Box>
  );
}

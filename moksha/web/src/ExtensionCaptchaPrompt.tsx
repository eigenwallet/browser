import { Alert, Box, Button, Typography } from "@mui/material";
import { OpenInNew, VerifiedUserOutlined } from "@mui/icons-material";
import { useState, useSyncExternalStore } from "react";
import { CircularProgressWithSubtitle } from "gui-shared/components";
import { extensionCaptchas } from "./connectedCaptcha";
import {
  connectedWebsiteSnapshot,
  subscribeConnectedWebsites,
} from "./extensionConnections";
import { openExtensionSite, usePreferredSwapSite } from "./useExtensionSite";

export default function ExtensionCaptchaPrompt({
  requestId,
  onSetAside,
}: {
  requestId: string;
  onSetAside: () => void;
}) {
  const requests = useSyncExternalStore(
    extensionCaptchas.subscribe,
    extensionCaptchas.snapshot,
    extensionCaptchas.snapshot,
  );
  const connected = useSyncExternalStore(
    subscribeConnectedWebsites,
    connectedWebsiteSnapshot,
    connectedWebsiteSnapshot,
  );
  const preferred = usePreferredSwapSite();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = requests.get(requestId);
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
    <Box data-testid="captcha-dialog" sx={{ display: "grid", gap: 2 }}>
      <Box data-testid="extension-captcha-prompt">
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
          <VerifiedUserOutlined sx={{ color: "primary.main", fontSize: 28, flexShrink: 0 }} />
          <Typography component="h2" variant="h6">
            The maker needs a CAPTCHA
          </Typography>
        </Box>
        <Typography color="text.secondary" sx={{ mt: 1 }}>
          Complete it on the swap website.
        </Typography>
      </Box>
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
          onClick={() => void extensionCaptchas.submit(requestId)}
        >
          Cancel connection
        </Button>
      </Box>
    </Box>
  );
}

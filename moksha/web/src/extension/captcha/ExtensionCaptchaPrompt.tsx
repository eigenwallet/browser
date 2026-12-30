import { Alert, Box, Button, Typography } from "@mui/material";
import { OpenInNew, VerifiedUserOutlined } from "@mui/icons-material";
import { useLayoutEffect, useRef, useState } from "react";
import { CircularProgressWithSubtitle } from "gui-shared/components";
import { cancelCaptcha } from "@/engine-client/engine";
import { selectDelegatedChallenges } from "@/state/captchaSlice";
import { useBrowserSelector } from "@/state/store";
import { selectConnectedOrigins } from "@/state/websitesSlice";
import {
  openExtensionSite,
  usePreferredSwapSite,
} from "@/extension/sites/extensionSite";
import { useSwapSites } from "@/extension/sites/useSwapSites";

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
  const [error, setError] = useState<string | null>(null);
  if (!request) return null;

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
        ) : connected.length > 0 ? (
          <SiteButtons origins={connected} />
        ) : (
          <AvailableSites />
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

function AvailableSites() {
  const preferred = usePreferredSwapSite();
  const { sites, error } = useSwapSites();
  if (error !== null) return <Alert severity="error">{error}</Alert>;
  if (sites === null) return <Typography>Loading swap sites…</Typography>;
  const enabled = sites.filter((site) => site.enabled);
  if (enabled.some((site) => site.origin === preferred))
    return <SiteButtons origins={[preferred]} />;
  if (enabled.length === 0)
    return <Alert severity="info">Enable a swap site in Settings to continue.</Alert>;
  return <SiteButtons origins={enabled.map((site) => site.origin)} />;
}

function SiteButtons({ origins }: { origins: string[] }) {
  const [attempt, setAttempt] = useState<{
    origin: string;
    error?: string;
  } | null>(null);
  if (attempt && !origins.includes(attempt.origin)) setAttempt(null);

  const busy = attempt !== null && attempt.error === undefined;
  const running = useRef(false);
  useLayoutEffect(() => {
    running.current = busy;
  });

  const open = async (origin: string) => {
    if (running.current) return;
    running.current = true;
    const pending = { origin };
    setAttempt(pending);
    try {
      await openExtensionSite(origin);
      setAttempt((current) => (current === pending ? null : current));
    } catch (failure) {
      const error = failure instanceof Error ? failure.message : String(failure);
      setAttempt((current) =>
        current === pending ? { origin, error } : current,
      );
    }
  };

  return (
    <>
      {origins.map((origin) => (
        <Button
          key={origin}
          variant="contained"
          endIcon={<OpenInNew />}
          sx={{ textTransform: "none", overflowWrap: "anywhere" }}
          disabled={busy}
          onClick={() => void open(origin)}
        >
          {`Open ${new URL(origin).host}`}
        </Button>
      ))}
      {attempt?.error !== undefined && (
        <Alert severity="error">{attempt.error}</Alert>
      )}
    </>
  );
}

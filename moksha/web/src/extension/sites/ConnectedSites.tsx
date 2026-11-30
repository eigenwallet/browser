import {
  Box,
  Button,
  FormControlLabel,
  Paper,
  Radio,
  Switch,
  Typography,
} from "@mui/material";
import { AddOutlined, ArrowOutward, CodeOutlined } from "@mui/icons-material";
import { useEffect, useState } from "react";
import AddWebsiteDialog from "./AddWebsiteDialog";
import { extensionApi } from "@/shared/lib/extensionApi";
import { setWebsiteAccess } from "./websiteAccess";

type Site = {
  origin: string;
  enabled: boolean;
  privateWindow: boolean;
  standard: boolean;
};

export default function ConnectedSites({
  defaultOrigin,
  onDefault,
}: {
  defaultOrigin: string;
  onDefault: (origin: string) => void;
}) {
  const [sites, setSites] = useState<Site[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const privateWindow = extensionApi().extension.inIncognitoContext;
  useEffect(() => {
    const api = extensionApi();
    let active = true;
    let generation = 0;
    const refresh = async () => {
      const request = ++generation;
      try {
        const next = (await api.runtime.sendMessage({
          type: "moksha-list-sites",
        })) as Site[];
        if (active && request === generation) {
          setSites(next);
          setError(null);
        }
      } catch (failure) {
        if (active && request === generation) setError(String(failure));
      }
    };
    const changed = (_changes: unknown, area: string) => {
      if (area === "session") void refresh();
    };
    api.storage.onChanged.addListener(changed);
    void refresh();
    return () => {
      active = false;
      api.storage.onChanged.removeListener(changed);
    };
  }, []);
  const setEnabled = (site: Site, enabled: boolean) => {
    setPending(`${site.privateWindow}:${site.origin}`);
    setError(null);
    setWebsiteAccess(site, enabled)
      .catch((failure: unknown) => setError(String(failure)))
      .finally(() => setPending(null));
  };
  if (sites === null)
    return (
      <Typography
        role={error ? "alert" : "status"}
        color={error ? "error.main" : "text.secondary"}
      >
        {error ?? "Loading swap sites…"}
      </Typography>
    );
  return (
    <Box sx={{ display: "grid", gap: 1.5 }}>
      {error && (
        <Typography role="alert" color="error.main">
          {error}
        </Typography>
      )}
      {sites.length === 0 && (
        <Typography color="text.secondary">
          No websites yet. Add one from an open tab.
        </Typography>
      )}
      {sites.map((site) => (
        <Paper
          key={`${site.privateWindow}:${site.origin}`}
          variant="outlined"
          data-testid="swap-site-card"
          sx={{
            p: 2,
            border: 0,
            borderRadius: 3,
            bgcolor: "action.hover",
            display: "grid",
            gap: 1.5,
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
            <Box
              sx={{
                width: 32,
                height: 32,
                flexShrink: 0,
                display: "grid",
                placeItems: "center",
                color: "text.secondary",
                border: "1px solid",
                borderColor: "divider",
                borderRadius: 3,
              }}
            >
              <CodeOutlined fontSize="small" />
            </Box>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography sx={{ overflowWrap: "anywhere", fontWeight: 500 }}>
                {site.origin}
              </Typography>
              {(site.privateWindow ||
                sites.some(
                  (other) =>
                    other.origin === site.origin && other.privateWindow,
                )) && (
                <Typography variant="caption" color="text.secondary">
                  {site.privateWindow ? "Private windows" : "Normal windows"}
                </Typography>
              )}
            </Box>
            <Switch
              checked={site.enabled}
              disabled={pending !== null}
              onChange={(_, enabled) => setEnabled(site, enabled)}
              slotProps={{
                input: {
                  "aria-label": `Enable ${site.origin}${site.privateWindow ? " in private windows" : ""}`,
                },
              }}
            />
          </Box>
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 1,
              pt: 1,
              borderTop: "1px solid rgba(127, 127, 127, 0.25)",
            }}
          >
            <Button
              component="a"
              href={site.origin}
              target="_blank"
              rel="noopener noreferrer"
              size="small"
              endIcon={<ArrowOutward />}
              sx={{ color: "text.secondary" }}
            >
              Open site
            </Button>
            <FormControlLabel
              label="Default"
              sx={{ mr: 0, color: "text.secondary" }}
              control={
                <Radio
                  size="small"
                  name="default-site"
                  checked={
                    site.privateWindow === privateWindow &&
                    site.origin === defaultOrigin
                  }
                  disabled={
                    !site.enabled ||
                    site.privateWindow !== privateWindow ||
                    pending !== null
                  }
                  onChange={() => onDefault(site.origin)}
                  slotProps={{
                    input: { "aria-label": `Use ${site.origin} by default` },
                  }}
                />
              }
            />
          </Box>
        </Paper>
      ))}
      <Button
        variant="outlined"
        color="inherit"
        startIcon={<AddOutlined />}
        data-testid="add-swap-site"
        disabled={pending !== null}
        onClick={() => setAdding(true)}
        sx={{ justifySelf: "start" }}
      >
        Add a website from an open tab
      </Button>
      {adding && (
        <AddWebsiteDialog
          privateWindow={privateWindow}
          onClose={() => setAdding(false)}
        />
      )}
    </Box>
  );
}

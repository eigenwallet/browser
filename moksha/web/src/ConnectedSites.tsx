import { Box, Button, Chip, Paper, Switch, Typography } from "@mui/material";
import { ArrowOutward, CodeOutlined } from "@mui/icons-material";
import { useEffect, useState } from "react";
import { extensionApi } from "./extensionApi";

type Site = {
  origin: string;
  url: string;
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
  const setEnabled = async (site: Site, enabled: boolean) => {
    setPending(`${site.privateWindow}:${site.origin}`);
    setError(null);
    try {
      await extensionApi().runtime.sendMessage({
        type: "moksha-set-site",
        origin: site.origin,
        privateWindow: site.privateWindow,
        enabled,
      });
    } catch (failure) {
      setError(String(failure));
    } finally {
      setPending(null);
    }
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
          No sites have requested access yet.
        </Typography>
      )}
      {sites.map((site) => (
        <Paper
          key={`${site.privateWindow}:${site.origin}`}
          variant="outlined"
          data-testid="swap-site-card"
          sx={{
            p: 2.5,
            borderRadius: 4,
            display: "flex",
            alignItems: "center",
            gap: 2,
            flexWrap: "wrap",
          }}
        >
          <CodeOutlined sx={{ color: "text.secondary", flexShrink: 0 }} />
          <Box sx={{ flex: 1, minWidth: 180 }}>
            <Typography sx={{ overflowWrap: "anywhere", fontWeight: 600 }}>
              {site.url}
            </Typography>
            {(site.privateWindow ||
              sites.some(
                (other) => other.origin === site.origin && other.privateWindow,
              )) && (
              <Typography variant="caption" color="text.secondary">
                {site.privateWindow ? "Private windows" : "Normal windows"}
              </Typography>
            )}
          </Box>
          <Switch
            checked={site.enabled}
            disabled={pending !== null}
            onChange={(_, enabled) => void setEnabled(site, enabled)}
            slotProps={{
              input: {
                "aria-label": `Enable ${site.origin}${site.privateWindow ? " in private windows" : ""}`,
              },
            }}
          />
          <Button
            component="a"
            href={site.url}
            target="_blank"
            rel="noopener noreferrer"
            endIcon={<ArrowOutward />}
          >
            Open site
          </Button>
          <Box sx={{ width: 144, display: "flex", justifyContent: "center" }}>
            {site.privateWindow === privateWindow &&
              (site.origin === defaultOrigin ? (
                <Chip label="Default" size="small" />
              ) : (
                <Button
                  variant="outlined"
                  disabled={!site.enabled || pending !== null}
                  onClick={() => onDefault(site.origin)}
                >
                  Use by default
                </Button>
              ))}
          </Box>
        </Paper>
      ))}
    </Box>
  );
}

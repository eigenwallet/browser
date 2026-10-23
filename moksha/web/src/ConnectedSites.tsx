import { Box, Button, Paper, Switch, Typography } from "@mui/material";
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
  compact = false,
}: {
  compact?: boolean;
}) {
  const [sites, setSites] = useState<Site[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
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
        if (active && request === generation) setSites(next);
      } catch (error) {
        if (active) setError(String(error));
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
    const key = `${site.privateWindow}:${site.origin}`;
    setPending(key);
    setError(null);
    try {
      await extensionApi().runtime.sendMessage({
        type: "moksha-set-site",
        origin: site.origin,
        privateWindow: site.privateWindow,
        enabled,
      });
    } catch (error) {
      setError(String(error));
    } finally {
      setPending(null);
    }
  };
  return (
    <Box sx={{ height: "100%", display: "flex", flexDirection: "column" }}>
      {error && (
        <Typography role="alert" color="error.main" sx={{ mb: 2 }}>
          {error}
        </Typography>
      )}
      {sites.length === 0 && (
        <Paper variant="outlined" sx={{ p: 3 }}>
          <Typography>No sites have requested access yet.</Typography>
          <Typography color="text.secondary" variant="body2" sx={{ mt: 1 }}>
            Open a swap website with this extension installed. It will appear
            here when it asks to connect.
          </Typography>
        </Paper>
      )}
      <Box
        sx={{
          display: "grid",
          gap: 1.5,
          flex: 1,
          ...(compact && sites.length > 1
            ? {
                "& > .MuiPaper-root": {
                  position: "relative",
                  "&::before": {
                    content: '""',
                    position: "absolute",
                    right: -12,
                    top: -6,
                    bottom: -6,
                    width: "1px",
                    bgcolor: "divider",
                  },
                  "&::after": {
                    content: '""',
                    position: "absolute",
                    right: -12,
                    top: "50%",
                    width: 12,
                    height: "1px",
                    bgcolor: "divider",
                  },
                  "&:first-of-type::before": { top: "50%" },
                  "&:last-of-type::before": { bottom: "50%" },
                  "@container extension-home (max-width: 640px)": {
                    "&::before, &::after": { display: "none" },
                  },
                },
              }
            : {}),
        }}
      >
        {sites.map((site) => (
          <Paper
            key={`${site.privateWindow}:${site.origin}`}
            variant="outlined"
            sx={{
              p: compact ? 2 : 2.5,
              display: "flex",
              alignItems: "center",
              gap: compact ? 1 : 2,
              flexWrap: "wrap",
            }}
          >
            <CodeOutlined sx={{ color: "text.secondary", flexShrink: 0 }} />
            <Box sx={{ flex: 1, minWidth: 160 }}>
              <Typography sx={{ overflowWrap: "anywhere", fontWeight: 600 }}>
                {site.url}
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
              size={compact ? "small" : "medium"}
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
              size={compact ? "small" : "medium"}
              sx={compact ? { ml: "auto" } : undefined}
              component="a"
              href={site.url}
              target="_blank"
              rel="noopener noreferrer"
              endIcon={<ArrowOutward />}
            >
              Open site
            </Button>
          </Paper>
        ))}
      </Box>
    </Box>
  );
}

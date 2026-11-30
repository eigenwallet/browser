import { Box, Button, Popover, Typography } from "@mui/material";
import { InfoOutlined } from "@mui/icons-material";
import { useEffect, useState } from "react";
import { extensionApi } from "@/shared/lib/extensionApi";

type Settings =
  | { type: "loading" }
  | { type: "ready"; pinned: boolean | undefined; privateWindows: boolean }
  | { type: "failed"; error: string };

export default function ExtensionSetupChecklist() {
  const [settings, setSettings] = useState<Settings>({ type: "loading" });

  useEffect(() => {
    const api = extensionApi();
    let active = true;
    let generation = 0;
    const refresh = async () => {
      const request = ++generation;
      try {
        const [toolbar, privateWindows] = await Promise.all([
          api.browserAction.getUserSettings(),
          api.extension.isAllowedIncognitoAccess(),
        ]);
        if (active && request === generation)
          setSettings({
            type: "ready",
            pinned: toolbar.isOnToolbar,
            privateWindows,
          });
      } catch (error) {
        if (active && request === generation)
          setSettings({ type: "failed", error: String(error) });
      }
    };
    const visible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", visible);
    api.browserAction.onUserSettingsChanged?.addListener(refresh);
    const interval = window.setInterval(visible, 2_000);
    void refresh();
    return () => {
      window.clearInterval(interval);
      active = false;
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", visible);
      api.browserAction.onUserSettingsChanged?.removeListener(refresh);
    };
  }, []);

  if (settings.type === "loading") return null;
  if (
    settings.type === "ready" &&
    settings.pinned !== false &&
    settings.privateWindows
  )
    return null;

  return <SetupTips settings={settings} />;
}

function SetupTips({
  settings,
}: {
  settings: Exclude<Settings, { type: "loading" }>;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <Button
        size="small"
        aria-label="Finish setting up"
        data-hide-on-scroll
        aria-expanded={anchor !== null}
        aria-haspopup="dialog"
        onClick={(event) => setAnchor(event.currentTarget)}
        startIcon={<InfoOutlined sx={{ fontSize: "14px !important" }} />}
        sx={{
          color: "text.secondary",
          minWidth: 0,
          minHeight: 0,
          whiteSpace: "nowrap",
          fontSize: 12,
          fontWeight: 500,
          px: 1.25,
          py: 0.5,
          bgcolor: "background.paper",
          border: 1,
          borderTop: 0,
          borderColor: "divider",
          borderRadius: "0 0 12px 12px",
          "& .MuiButton-startIcon": { mr: 0.5, ml: 0 },
          "&:hover": { color: "text.primary", bgcolor: "background.paper" },
        }}
      >
        Finish setting up
      </Button>
      <Popover
        data-dialog-purpose="details"
        open={anchor !== null}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        <Box
          role="dialog"
          aria-label="Finish setting up"
          sx={{ p: 2.5, maxWidth: 340, display: "grid", gap: 1.5 }}
        >
          <Typography fontWeight={700}>
            Finish setting up Eigenwallet
          </Typography>
          {settings.type === "failed" ? (
            <Typography variant="body2" color="text.secondary" role="status">
              Could not check extension settings. Retrying automatically.{" "}
              {settings.error}
            </Typography>
          ) : (
            <Box component="ul" sx={{ m: 0, pl: 2.5, display: "grid", gap: 2 }}>
              {settings.pinned === false && (
                <li>
                  <Typography variant="body2" fontWeight={600}>
                    Pin to your toolbar
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    Open the browser’s Extensions menu, select the gear next to
                    Eigenwallet, then choose <strong>Pin to Toolbar</strong>.
                  </Typography>
                </li>
              )}
              {!settings.privateWindows && (
                <li>
                  <Typography variant="body2" fontWeight={600}>
                    Allow in private windows
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    For swap sites in private windows or Tor Browser, open{" "}
                    <code>about:addons</code>, select{" "}
                    <strong>Eigenwallet</strong>, and set{" "}
                    <strong>Run in Private Windows</strong> to{" "}
                    <strong>Allow</strong>.
                  </Typography>
                </li>
              )}
            </Box>
          )}
        </Box>
      </Popover>
    </>
  );
}

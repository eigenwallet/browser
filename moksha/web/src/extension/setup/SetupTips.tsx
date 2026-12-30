import { Box, Paper, Typography } from "@mui/material";
import { InfoOutlined } from "@mui/icons-material";
import { useEffect, useState, type ReactNode } from "react";
import { extensionApi } from "@/shared/lib/extensionApi";

const CHROME = import.meta.env.VITE_EXTENSION_BROWSER === "chrome";

export type SetupTipsState =
  | { type: "loading" }
  | { type: "ready"; pinned: boolean | undefined; privateWindows: boolean }
  | { type: "failed"; error: string };

export function setupTipsOpen(settings: SetupTipsState): boolean {
  if (settings.type === "loading") return false;
  if (settings.type === "failed") return true;
  return settings.pinned === false || !settings.privateWindows;
}

export function useSetupTips(watch: boolean): SetupTipsState {
  const [settings, setSettings] = useState<SetupTipsState>({ type: "loading" });

  useEffect(() => {
    if (!watch) return;
    const api = extensionApi();
    const toolbarEvents = api?.browserAction?.onUserSettingsChanged;
    const polls = !toolbarEvents;
    let active = true;
    let generation = 0;
    let retry: number | undefined;
    const refresh = async () => {
      const request = ++generation;
      window.clearTimeout(retry);
      try {
        const [toolbar, privateWindows] = await Promise.all([
          api.browserAction.getUserSettings(),
          api.extension.isAllowedIncognitoAccess(),
        ]);
        if (!active || request !== generation) return;
        const pinned = toolbar.isOnToolbar;
        setSettings((known) =>
          known.type === "ready" &&
          known.pinned === pinned &&
          known.privateWindows === privateWindows
            ? known
            : { type: "ready", pinned, privateWindows },
        );
      } catch (error) {
        if (!active || request !== generation) return;
        const message = String(error);
        setSettings((known) =>
          known.type === "failed" && known.error === message
            ? known
            : { type: "failed", error: message },
        );
        if (!polls) retry = window.setTimeout(visible, 2_000);
      }
    };
    const visible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", visible);
    toolbarEvents?.addListener(refresh);
    const poll = polls ? window.setInterval(visible, 2_000) : undefined;
    void refresh();
    return () => {
      window.clearInterval(poll);
      window.clearTimeout(retry);
      active = false;
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", visible);
      toolbarEvents?.removeListener(refresh);
    };
  }, [watch]);

  return settings;
}

export function SetupTips({ settings }: { settings: SetupTipsState }) {
  if (settings.type === "loading" || !setupTipsOpen(settings)) return null;
  return (
    <Paper
      variant="outlined"
      component="section"
      aria-labelledby="setup-tips"
      data-testid="setup-tips"
      sx={{ p: 2.5, borderColor: "primary.main", display: "grid", gap: 1.5 }}
    >
      <Typography
        id="setup-tips"
        component="h2"
        fontWeight={700}
        sx={{ display: "flex", alignItems: "center", gap: 1 }}
      >
        <InfoOutlined fontSize="small" sx={{ color: "primary.main" }} />
        Finish setting up Eigenwallet
      </Typography>
      {settings.type === "failed" ? (
        <Typography variant="body2" color="text.secondary" role="status">
          Could not check extension settings. Retrying automatically.{" "}
          {settings.error}
        </Typography>
      ) : (
        <Box
          component="ul"
          sx={{
            m: 0,
            p: 0,
            listStyle: "none",
            display: "grid",
            "& > li + li": {
              mt: 1.5,
              pt: 1.5,
              borderTop: "1px solid",
              borderColor: "divider",
            },
          }}
        >
          {settings.pinned === false && (
            <Tip title="Pin to your toolbar">
              {CHROME ? (
                <>Open the Extensions menu and click the pin next to Eigenwallet.</>
              ) : (
                <>
                  Open the Extensions menu, select the gear next to Eigenwallet,
                  then choose <strong>Pin to Toolbar</strong>.
                </>
              )}
            </Tip>
          )}
          {!settings.privateWindows &&
            (CHROME ? (
              <Tip title="Allow in Incognito">
                For swap sites in Incognito windows, open{" "}
                <code>chrome://extensions</code>, select{" "}
                <strong>Eigenwallet</strong>, open <strong>Details</strong>,
                and turn on <strong>Allow in Incognito</strong>.
              </Tip>
            ) : (
              <Tip title="Allow in private windows">
                For swap sites in private windows or Tor Browser, open{" "}
                <code>about:addons</code>, select <strong>Eigenwallet</strong>,
                and set <strong>Run in Private Windows</strong> to{" "}
                <strong>Allow</strong>.
              </Tip>
            ))}
        </Box>
      )}
    </Paper>
  );
}

export function SetupTipDot() {
  return (
    <Box
      component="span"
      aria-hidden
      data-testid="setup-tip-dot"
      sx={{
        display: "inline-block",
        width: 8,
        height: 8,
        flex: "none",
        borderRadius: "50%",
        bgcolor: "primary.main",
      }}
    />
  );
}

function Tip({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Box component="li" sx={{ display: "grid", gap: 0.25 }}>
      <Typography fontWeight={600}>{title}</Typography>
      <Typography variant="body2" color="text.secondary">
        {children}
      </Typography>
    </Box>
  );
}

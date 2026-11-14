import walletLogo from "./assets/orangefren-face.png";
import {
  extensionConnectionSnapshot,
  subscribeExtensionConnection,
} from "./extensionConnection";
import { Box, Button, Paper, Popover, Typography } from "@mui/material";
import { OpenInNew } from "@mui/icons-material";
import { useState, useSyncExternalStore } from "react";
import {
  openExtensionWallet,
  reconnectExtension,
  usesExtension,
} from "./extensionTransport";
import { engineDeath, type EngineDeath } from "./engineLifecycle";
import { useBrowserSelector } from "./store";
import packageJson from "../package.json";
import ExtensionInstallWizard from "./ExtensionInstallWizard";

export function ExtensionAction({
  children = "Review and confirm in your wallet.",
}: {
  children?: React.ReactNode;
}) {
  return (
    <Paper
      variant="outlined"
      sx={{
        p: 2,
        display: "flex",
        gap: 2,
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: "wrap",
      }}
    >
      <Typography variant="body2">{children}</Typography>
      <Button
        data-testid="extension-action-open-wallet"
        onClick={openExtensionWallet}
        endIcon={<OpenInNew fontSize="small" />}
      >
        Open wallet
      </Button>
    </Paper>
  );
}

export function ExtensionNotice() {
  const died = useBrowserSelector((state) =>
    engineDeath(state.browserTaker.lifecycle),
  );
  const wallet = useBrowserSelector((state) => state.browserTaker.wallet);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  if (!usesExtension) return null;
  const label = died !== null ? "Disconnected" : "Connected";
  return (
    <>
      <Button
        color="inherit"
        data-testid="extension-notice"
        onClick={(event) => setAnchor(event.currentTarget)}
        aria-expanded={anchor !== null}
        aria-label={label}
        sx={{
          textTransform: "none",
          borderRadius: 999,
          bgcolor: "action.hover",
          px: 1.5,
          minWidth: 0,
          gap: 1,
          minHeight: 40,
        }}
      >
        <Box
          component="span"
          sx={{
            width: 7,
            height: 7,
            borderRadius: "50%",
            bgcolor: died ? "error.main" : "success.main",
            flexShrink: 0,
          }}
        />
        <Box component="span" data-wallet-chip-label>
          {label}
        </Box>
      </Button>
      <Popover
        open={anchor !== null}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        <Box sx={{ p: 2.5, maxWidth: 340, display: "grid", gap: 1.5 }}>
          <Typography fontWeight={700}>
            {died
              ? "Reconnect your wallet"
              : wallet
                ? "Extension connected"
                : "Finish wallet setup"}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {died
              ? "Open your wallet to check its status, then reconnect this page."
              : wallet
                ? "You enter your addresses and approve the offer in the extension. The swap runs there, so after you accept the offer you can close this website and the wallet tab. Keep Firefox running until the swap is complete."
                : "Open the extension to create or restore your wallet. This page will update automatically."}
          </Typography>
          <Button
            variant="contained"
            data-testid="extension-notice-open-wallet"
            onClick={openExtensionWallet}
          >
            Open wallet
          </Button>
          {died && (
            <Button onClick={reconnectExtension}>Reconnect this page</Button>
          )}
        </Box>
      </Popover>
    </>
  );
}

export function ExtensionConnectPage(_props: { died: EngineDeath | null }) {
  const connection = useSyncExternalStore(
    subscribeExtensionConnection,
    extensionConnectionSnapshot,
    extensionConnectionSnapshot,
  );
  const detected = !["checking", "unavailable"].includes(connection.state);
  const copy = {
    checking: ["Install Eigenwallet extension", null],
    unavailable: ["Install Eigenwallet extension", null],
    permission_required: [
      "Open your extension",
      "Enable this site using its toggle in the extension Settings.",
    ],
    permission_pending: [
      "Approve this site in the extension",
      "Your access request is waiting in the extension’s permission window. Approve it to connect; this page updates automatically.",
    ],
    wallet_closed: [
      "The wallet extension isn’t running",
      "The extension’s wallet is restarting or was disabled. Swaps run inside the extension; this page reconnects automatically when it is ready.",
    ],
    connecting: [
      "Connecting to your extension",
      "The extension’s wallet is starting. Finish any wallet setup in the extension; this page updates automatically.",
    ],
    connected: ["Extension connected", "Loading your wallet’s latest state…"],
    update_required: ["Update the wallet extension", null],
    engine_stopped: [
      "The extension needs attention",
      "Open the extension to inspect the wallet error. This page reconnects when the wallet is running again.",
    ],
    error: [
      "Couldn’t connect to the extension",
      "Open the extension to check its status and this site’s access. This page reconnects automatically.",
    ],
  }[connection.state];
  const network = useBrowserSelector((state) => state.browserTaker.network);
  const allowUnsigned = import.meta.env.VITE_ALLOW_UNSIGNED_EXTENSION === "1";
  const fileName = allowUnsigned
    ? `moksha-${network}-${packageJson.version}-unsigned.xpi`
    : `eigenwallet-${network}-${packageJson.version}.xpi`;
  return (
    <Box
      component="main"
      sx={{ maxWidth: 640, mx: "auto", px: 3, py: 6, display: "grid", gap: 4 }}
    >
      <Paper variant="outlined" sx={{ p: 3, display: "grid", gap: 2 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 2 }}>
          <Typography variant="h5" component="h1" sx={{ flex: 1, minWidth: 0 }}>
            {copy[0]}
          </Typography>
          <Box
            component="img"
            src={walletLogo}
            alt="Eigenwallet"
            sx={{ width: 76, height: 76, flexShrink: 0 }}
          />
        </Box>
        {copy[1] && <Typography color="text.secondary">{copy[1]}</Typography>}
        {(!detected || connection.state === "update_required") && (
          <ExtensionInstallWizard
            file={fileName}
            signed={!allowUnsigned}
            update={connection.update}
          />
        )}
        {connection.detail && connection.state !== "update_required" && (
          <Typography role="alert" color="error.main" variant="body2">
            {connection.detail}
          </Typography>
        )}
        {detected && connection.state !== "update_required" && (
          <Button variant="contained" onClick={openExtensionWallet}>
            Open extension
          </Button>
        )}
      </Paper>
    </Box>
  );
}

import walletLogo from "./assets/eigen-orangefren-hug-rounded.svg";
import {
  extensionConnectionSnapshot,
  subscribeExtensionConnection,
} from "./extensionConnection";
import {
  Box,
  Button,
  Divider,
  Paper,
  Popover,
  Typography,
} from "@mui/material";
import { OpenInNew } from "@mui/icons-material";
import { useState, useSyncExternalStore } from "react";
import {
  openExtensionWallet,
  reconnectExtension,
  usesExtension,
} from "./extensionTransport";
import type { EngineDeath } from "./engine";
import { useBrowserSelector } from "./store";
import packageJson from "../package.json";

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
        onClick={openExtensionWallet}
        endIcon={<OpenInNew fontSize="small" />}
      >
        Open wallet
      </Button>
    </Paper>
  );
}

export function ExtensionNotice() {
  const died = useBrowserSelector((state) => state.browserTaker.died);
  const wallet = useBrowserSelector((state) => state.browserTaker.wallet);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  if (!usesExtension) return null;
  const label =
    died !== null ? "Extension Disconnected" : "Extension Connected";
  return (
    <>
      <Button
        color="inherit"
        onClick={(event) => setAnchor(event.currentTarget)}
        aria-expanded={anchor !== null}
        sx={{
          textTransform: "none",
          borderRadius: 999,
          bgcolor: "action.hover",
          px: 1.5,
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
            mr: 1,
          }}
        />
        {label}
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
                ? "The swap runs in the extension, and you approve it there. Once the swap has started, you can close this website, but keep the extension wallet tab open until the swap is complete."
                : "Open the extension to create or restore your wallet. This page will update automatically."}
          </Typography>
          <Button variant="contained" onClick={openExtensionWallet}>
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
    checking: [
      "Install the wallet extension",
      "The extension keeps your keys and runs swaps. If it is already installed, enable it in Firefox; this page connects automatically.",
    ],
    unavailable: [
      "Wallet extension unavailable",
      "Install or enable Eigenwallet in Firefox. For Tor Browser or private windows, allow it to run in private windows. This page reconnects automatically.",
    ],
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
      "Open the extension’s wallet tab to continue. Swaps run inside the extension; this page reconnects automatically when it is ready.",
    ],
    connecting: [
      "Connecting to your extension",
      "The wallet tab is starting. Finish any wallet setup there; this page updates automatically.",
    ],
    connected: ["Extension connected", "Loading your wallet’s latest state…"],
    update_required: [
      "Update the wallet extension",
      "This website and your extension use different builds. Swaps are blocked. Download and install this extension, then reopen its wallet tab.",
    ],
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
  const fileName = `moksha-${network}-${packageJson.version}-unsigned.xpi`;
  const signedFile =
    network === "mainnet" && !import.meta.env.VITE_EXTENSION_DEVELOPMENT
      ? `eigenwallet-mainnet-${packageJson.version}.xpi`
      : null;
  return (
    <Box
      component="main"
      sx={{ maxWidth: 640, mx: "auto", px: 3, py: 6, display: "grid", gap: 4 }}
    >
      <Paper variant="outlined" sx={{ p: 3, display: "grid", gap: 2 }}>
        <Box
          component="img"
          src={walletLogo}
          alt="Eigenwallet"
          sx={{ width: 76, height: 76 }}
        />
        <Typography variant="h5" component="h1">
          {copy[0]}
        </Typography>
        <Typography color="text.secondary">{copy[1]}</Typography>
        {(!detected || connection.state === "update_required") &&
          (signedFile !== null ? (
            <SignedInstall file={signedFile} />
          ) : (
            <>
              <Button
                variant="contained"
                component="a"
                href={`./${fileName}`}
                download={fileName}
                size="large"
              >
                Download extension
              </Button>
              <Divider />
              <Typography fontWeight={700}>Install for this session</Typography>
              <Box
                component="ol"
                sx={{ pl: 2.5, m: 0, display: "grid", gap: 1 }}
              >
                <li>
                  Open{" "}
                  <Box component="code" sx={{ overflowWrap: "anywhere" }}>
                    about:debugging#/runtime/this-firefox
                  </Box>{" "}
                  in Firefox's address bar.
                </li>
                <li>
                  Select <strong>Load Temporary Add-on…</strong>.
                </li>
                <li>
                  Choose the downloaded <strong>.xpi</strong> file.
                </li>
                <li>
                  For Tor Browser or private windows, open{" "}
                  <code>about:addons</code>, select <strong>Eigenwallet</strong>
                  , and set <strong>Run in Private Windows</strong> to{" "}
                  <strong>Allow</strong>.
                </li>
                <li>
                  Return here. The page detects the extension automatically.
                </li>
              </Box>
              <Box
                component="details"
                sx={{ "& summary": { cursor: "pointer", fontWeight: 700 } }}
              >
                <summary>Install permanently</summary>
                <Typography variant="body2" sx={{ mt: 1 }}>
                  Use Firefox Developer Edition, Nightly, or ESR:
                </Typography>
                <Box component="ol" sx={{ pl: 2.5, display: "grid", gap: 1 }}>
                  <li>
                    Open <code>about:config</code> and set{" "}
                    <code>xpinstall.signatures.required</code> to{" "}
                    <code>false</code>. This allows unsigned add-ons.
                  </li>
                  <li>
                    Open <code>about:addons</code> → the gear menu →{" "}
                    <strong>Install Add-on From File…</strong>, then choose the
                    downloaded XPI.
                  </li>
                </Box>
                <Typography variant="body2" color="text.secondary">
                  This installation survives restarts. Standard Firefox requires
                  a signed release for permanent installation.{" "}
                  <a
                    href="https://support.mozilla.org/en-US/kb/add-on-signing-in-firefox"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Mozilla’s instructions
                  </a>
                </Typography>
              </Box>
            </>
          ))}
        {connection.detail && (
          <Typography role="alert" color="error.main" variant="body2">
            {connection.detail}
          </Typography>
        )}
        <Box sx={{ display: "flex", gap: 1 }}>
          {detected ? (
            <Button variant="contained" onClick={openExtensionWallet}>
              Open extension
            </Button>
          ) : (
            <Button variant="outlined" onClick={reconnectExtension}>
              Check connection
            </Button>
          )}
        </Box>
      </Paper>
    </Box>
  );
}

function SignedInstall({ file }: { file: string }) {
  return (
    <>
      <Button variant="contained" component="a" href={`./${file}`} size="large">
        Install extension
      </Button>
      <Box component="ol" sx={{ pl: 2.5, m: 0, display: "grid", gap: 1 }}>
        <li>
          Firefox asks whether this site may install an add-on. Choose{" "}
          <strong>Continue to Installation</strong>.
        </li>
        <li>
          Check the listed permissions and choose <strong>Add</strong>.
        </li>
        <li>
          For Tor Browser or private windows, open <code>about:addons</code>,
          select <strong>Eigenwallet</strong>, and set{" "}
          <strong>Run in Private Windows</strong> to <strong>Allow</strong>.
        </li>
        <li>Return here. The page detects the extension automatically.</li>
      </Box>
    </>
  );
}

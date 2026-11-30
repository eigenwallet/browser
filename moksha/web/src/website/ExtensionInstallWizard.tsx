import { Box, Button, CircularProgress, Divider, Link, Typography } from "@mui/material";
import { ExtensionOutlined, FileDownloadOutlined, Language } from "@mui/icons-material";
import { useState, type ReactNode } from "react";
import { extensionDocsUrl } from "@/shared/lib/docs";
import type { ExtensionUpdate } from "@/state/engineSlice";
import { reconnectExtension } from "@/engine-client/extensionTransport";
import SegmentedStepper from "@/shared/ui/SegmentedStepper";

const STEPS = [
  { label: "Get extension", Icon: FileDownloadOutlined },
  { label: "Install", Icon: ExtensionOutlined },
  { label: "Connect", Icon: Language },
];

function StepHelp({ children, page }: { children: ReactNode; page: string }) {
  return (
    <Typography variant="body2" color="text.secondary" sx={{ fontSize: 13 }}>
      {children}{" "}
      <Link href={extensionDocsUrl(page)} target="_blank" rel="noopener" color="inherit">
        {page === "install" ? "See the installation guide" : "See the documentation"}
      </Link>
    </Typography>
  );
}

export default function ExtensionInstallWizard({
  file,
  signed,
  update,
}: {
  file: string;
  signed: boolean;
  update?: ExtensionUpdate;
}) {
  const [step, setStep] = useState(0);
  const list = { pl: 2.5, m: 0, display: "grid", gap: 1, color: "text.secondary", overflowWrap: "anywhere" };
  const steps = [
    <>
      <Typography component="h2" variant="h6">{update ? "Update Eigenwallet in Firefox" : "Add Eigenwallet to Firefox"}</Typography>
      <Box component="ul" sx={list}>
        {update ? (
          <>
            <li>You have {update.installed} installed</li>
            <li>This site needs {update.expected}</li>
            <li>Swaps that already started keep running</li>
          </>
        ) : (
          <>
            <li>Your wallet and swaps run in the Eigenwallet extension</li>
            <li>You start new swaps on this site</li>
            <li>This site never gets access to your keys</li>
          </>
        )}
      </Box>
      {!signed && (
        <Typography color="text.secondary">Use Firefox Developer Edition for permanent installation.</Typography>
      )}
    </>,
    <>
      <Typography component="h2" variant="h6">Install permanently</Typography>
      <Box component="ol" sx={list}>
        {signed ? (
          <>
            <li>In Firefox’s installation prompt, select <strong>Continue to Installation</strong>.</li>
            <li>Check the permissions, then select <strong>Add</strong>.</li>
          </>
        ) : (
          <>
            <li>Open <code>about:config</code>. Set <code>xpinstall.signatures.required</code> to <code>false</code> to allow this unsigned build.</li>
            <li>Open <code>about:addons</code>. In the gear menu, select <strong>Install Add-on From File…</strong> and choose the downloaded XPI.</li>
          </>
        )}
      </Box>
    </>,
    <>
      <Typography component="h2" variant="h6">Connect to this site</Typography>
      <Typography color="text.secondary">
        This page will now connect to the Eigenwallet extension running in your browser. If Eigenwallet asks for access to this site, select <strong>Allow</strong>.
      </Typography>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1.25, color: "text.secondary" }}>
        <CircularProgress size={16} />
        <Typography variant="body2">Waiting for the extension…</Typography>
      </Box>
    </>,
  ];
  const help = (index: number) =>
    index < 2 ? (
      <StepHelp page="install">Need help installing?</StepHelp>
    ) : (
      <StepHelp page="private-windows">Using Tor Browser or a private window?</StepHelp>
    );
  const action = [
    <Button key="get" variant="contained" component="a" href={`./${file}`} download={signed ? undefined : file} onClick={() => setStep(1)}>
      {signed ? (update ? "Update extension" : "Install extension") : "Download extension"}
    </Button>,
    <Button key="continue" variant="contained" onClick={() => { setStep(2); reconnectExtension(); }}>Continue</Button>,
    <Button key="check" variant="contained" onClick={reconnectExtension}>Check connection</Button>,
  ][step];
  return (
    <Box sx={{ display: "grid", gap: 2 }} data-testid="extension-install-wizard">
      <Divider />
      <SegmentedStepper steps={STEPS} step={step} />
      <Divider />
      <Box sx={{ display: "grid" }}>
        {steps.map((content, index) => (
          <Box
            key={index}
            data-testid="install-step"
            inert={index !== step}
            sx={{ gridArea: "1 / 1", display: "flex", flexDirection: "column", gap: 1.5, visibility: index === step ? "visible" : "hidden" }}
          >
            {content}
            <Box sx={{ mt: "auto", pt: 0.5 }}>{help(index)}</Box>
          </Box>
        ))}
      </Box>
      <Divider />
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <Button onClick={() => setStep(step - 1)} sx={{ visibility: step > 0 ? "visible" : "hidden" }}>Back</Button>
        {action}
      </Box>
    </Box>
  );
}

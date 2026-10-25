import { Box, Button, Step, StepLabel, Stepper, Typography } from "@mui/material";
import { ExtensionOutlined, Language } from "@mui/icons-material";
import { useState } from "react";
import RequestActivity from "./RequestActivity";
import { reconnectExtension } from "./extensionTransport";

export default function ExtensionInstallWizard({
  file,
  signed,
}: {
  file: string;
  signed: boolean;
}) {
  const [step, setStep] = useState(0);
  const site = new URL(import.meta.env.VITE_SITE_URL).host;
  return (
    <Box sx={{ display: "grid", gap: 3 }} data-testid="extension-install-wizard">
      <Box
        aria-label="This swap site connects to the Eigenwallet extension"
        sx={{
          display: "grid",
          gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
          position: "relative",
          py: 1,
        }}
      >
        <Box sx={{ position: "absolute", left: "calc(25% + 20px)", right: "calc(25% + 20px)", top: 10 }}>
          <RequestActivity width="100%" />
        </Box>
        <Box sx={{ display: "grid", justifyItems: "center", textAlign: "center", gap: 1, minWidth: 0 }}>
          <Language sx={{ fontSize: 28 }} />
          <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>{site}</Typography>
        </Box>
        <Box sx={{ display: "grid", justifyItems: "center", textAlign: "center", gap: 1 }}>
          <ExtensionOutlined sx={{ fontSize: 28, color: "primary.main" }} />
          <Typography variant="body2">Eigenwallet extension</Typography>
        </Box>
      </Box>
      {step === 0 && (
        <Box sx={{ display: "grid", gap: 2 }}>
          <Typography color="text.secondary">
            {signed ? "Add Eigenwallet to Firefox." : "Use Firefox Developer Edition for permanent installation."}
          </Typography>
          <Button
            variant="contained"
            component="a"
            href={`./${file}`}
            download={signed ? undefined : file}
            onClick={() => setStep(1)}
          >
            {signed ? "Install extension" : "Download extension"}
          </Button>
        </Box>
      )}
      {step === 1 && (
        <Box sx={{ display: "grid", gap: 2 }}>
          <Typography component="h2" variant="h6">Install permanently</Typography>
          <Box component="ol" sx={{ pl: 2.5, m: 0, display: "grid", gap: 1.5, overflowWrap: "anywhere" }}>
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
          <Button variant="contained" onClick={() => { setStep(2); reconnectExtension(); }}>Continue</Button>
        </Box>
      )}
      {step === 2 && (
        <Box sx={{ display: "grid", gap: 2 }}>
          <Typography component="h2" variant="h6">Connect to this site</Typography>
          <Typography color="text.secondary">This page connects automatically. If Eigenwallet asks for access, allow this site.</Typography>
          <Box component="details" sx={{ "& summary": { cursor: "pointer" } }}>
            <summary>Tor Browser or private windows</summary>
            <Typography variant="body2" sx={{ mt: 1 }}>In <code>about:addons</code>, select <strong>Eigenwallet</strong> and set <strong>Run in Private Windows</strong> to <strong>Allow</strong>.</Typography>
          </Box>
          <Button variant="outlined" onClick={reconnectExtension}>Check connection</Button>
        </Box>
      )}
      {step > 0 && <Button onClick={() => setStep(step - 1)} sx={{ justifySelf: "start" }}>Back</Button>}
      <Stepper activeStep={step} alternativeLabel>
        {["Get extension", "Install", "Connect"].map((label) => (
          <Step key={label}><StepLabel>{label}</StepLabel></Step>
        ))}
      </Stepper>
    </Box>
  );
}

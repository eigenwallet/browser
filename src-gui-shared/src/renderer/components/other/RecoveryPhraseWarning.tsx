import { Alert } from "@mui/material";

export function RecoveryPhraseScamAlert() {
  return (
    <Alert severity="warning">
      <b>Warning!</b> This recovery phrase gives immediate access to all funds in
      the wallet.
      <br />
      <b>Never</b> share it with anyone.{" "}
      <b>Even the devs will never ask for your recovery phrase.</b>
      <br />
      Anyone who asks for your recovery phrase is trying to <b>scam</b> you.
    </Alert>
  );
}

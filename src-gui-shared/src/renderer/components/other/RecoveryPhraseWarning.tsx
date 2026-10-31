import { Alert } from "@mui/material";

function SecretScamAlert({ secret }: { secret: string }) {
  return (
    <Alert severity="warning">
      <b>Warning!</b> This {secret} gives immediate access to all funds in the
      wallet.
      <br />
      <b>Never</b> share it with anyone.{" "}
      <b>Even the devs will never ask for your {secret}.</b>
      <br />
      Anyone who asks for your {secret} is trying to <b>scam</b> you.
    </Alert>
  );
}

export function RecoveryPhraseScamAlert() {
  return <SecretScamAlert secret="recovery phrase" />;
}

export function PrivateKeyScamAlert() {
  return <SecretScamAlert secret="private key" />;
}

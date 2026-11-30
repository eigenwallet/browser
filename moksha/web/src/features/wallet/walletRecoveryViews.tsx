import ActionButton from "@/shared/ui/ActionButton";
import KeyOutlined from "@mui/icons-material/KeyOutlined";
import { Box, Button, Typography } from "@mui/material";
import { useState } from "react";
import { SeedPhraseDisplay } from "gui-shared/components";
import { getSeedPhrase } from "@/engine-client/engine";
import type { EngineState } from "@/engine-client/useEngine";
import { Empty } from "@/shared/ui/takerCommonViews";

const WALLET_COLUMN_SX = {
  width: "100%",
  maxWidth: "40rem",
  display: "flex",
  flexDirection: "column",
  gap: 3,
} as const;

export function WalletRecoveryView({
  engine,
  onDone,
}: {
  engine: EngineState;
  onDone: () => void;
}) {
  return (
    <Box sx={WALLET_COLUMN_SX}>
      <Box>
        <Typography component="h2" variant="h5" fontWeight={700}>
          Back up recovery phrase
        </Typography>
        <Typography variant="body1" color="text.secondary" sx={{ mt: 0.5 }}>
          Write down this phrase and keep it offline. It is the only way to
          recover the wallet if this browser loses its data.
        </Typography>
      </Box>
      {engine.wallet == null ? (
        <Empty>wallet not ready</Empty>
      ) : (
        <RecoveryPhrase
          key={engine.wallet.fingerprint}
          fingerprint={engine.wallet.fingerprint}
        />
      )}
      <Button
        variant="contained"
        size="large"
        onClick={onDone}
        disabled={engine.wallet == null}
        sx={{ alignSelf: { xs: "stretch", sm: "flex-start" }, minWidth: 160 }}
      >
        Done
      </Button>
    </Box>
  );
}

function RecoveryPhrase({ fingerprint }: { fingerprint: string }) {
  const [seed, setSeed] = useState<string | null>(null);

  if (seed !== null) return <SeedPhraseDisplay seed={seed} />;

  return (
    <ActionButton
      variant="outlined"
      size="large"
      onInvoke={() => getSeedPhrase(fingerprint)}
      onSuccess={setSeed}
      startIcon={<KeyOutlined />}
      data-testid="wallet-recovery-reveal"
      sx={{ alignSelf: { xs: "stretch", sm: "flex-start" } }}
    >
      Reveal recovery phrase
    </ActionButton>
  );
}

import ActionButton from "@/shared/ui/ActionButton";
import FileCopyOutlined from "@mui/icons-material/FileCopyOutlined";
import KeyOutlined from "@mui/icons-material/KeyOutlined";
import VisibilityOffOutlined from "@mui/icons-material/VisibilityOffOutlined";
import { Alert, Box, Button, Paper, Typography } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { ClickToCopy } from "gui-shared/components";
import { BOLD_LINE } from "@/shared/ui/lines";
import { routeHash } from "@/app/routes";
import { getSeedPhrase } from "@/engine-client/engine";
import { Empty } from "@/shared/ui/takerCommonViews";
import { useBrowserSelector } from "@/state/store";
import { selectWallet } from "@/state/walletSlice";

const COLUMN_SX = {
  width: "100%",
  maxWidth: 760,
  mx: "auto",
  display: "grid",
  gap: 2.5,
} as const;

export function WalletRecoveryView() {
  const wallet = useBrowserSelector(selectWallet);
  return (
    <Box sx={COLUMN_SX}>
      <Box>
        <Typography component="h2" variant="h5" fontWeight={700}>
          Back up seed phrase
        </Typography>
        <Typography variant="body1" color="text.secondary" sx={{ mt: 0.5 }}>
          Write down this phrase and keep it offline. It is the only way to
          recover the wallet if this browser loses its data.
        </Typography>
      </Box>
      {wallet === null ? (
        <>
          <Empty>wallet not ready</Empty>
          <Box>
            <DoneButton disabled />
          </Box>
        </>
      ) : (
        <RecoveryPhrase
          key={wallet.fingerprint}
          fingerprint={wallet.fingerprint}
        />
      )}
    </Box>
  );
}

function DoneButton({ disabled = false }: { disabled?: boolean }) {
  return (
    <Button
      variant="contained"
      size="large"
      href={routeHash({ page: "wallet" })}
      disabled={disabled}
      sx={{ minWidth: 160 }}
    >
      Done
    </Button>
  );
}

const HIDDEN_WORD_COUNT = 12;

function RecoveryPhrase({ fingerprint }: { fingerprint: string }) {
  const [seed, setSeed] = useState<string | null>(null);
  const [moveFocus, setMoveFocus] = useState(false);
  const overlay = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );

  const reveal = async (): Promise<string | null> => {
    const request = generation.current;
    try {
      const words = await getSeedPhrase(fingerprint);
      return request === generation.current ? words : null;
    } catch (error) {
      if (request === generation.current) throw error;
      return null;
    }
  };

  const hide = () => {
    generation.current += 1;
    setMoveFocus(true);
    setSeed(null);
  };

  return (
    <>
      <Paper
        variant="outlined"
        data-testid="wallet-recovery-card"
        sx={{ position: "relative", p: 2 }}
      >
        <WordTiles words={seed?.trim().split(/\s+/) ?? null} />
        {seed === null && (
          <Box
            ref={overlay}
            sx={{
              position: "absolute",
              inset: 0,
              p: 2,
              display: "grid",
              placeItems: "center",
              alignContent: "center",
              gap: 1.5,
              textAlign: "center",
            }}
          >
            <Typography color="text.secondary">
              Make sure that nobody can see your screen.
            </Typography>
            <ActionButton
              variant="contained"
              size="large"
              onInvoke={reveal}
              onSuccess={(words) => {
                if (words === null) return;
                setMoveFocus(
                  overlay.current?.contains(document.activeElement) ?? false,
                );
                setSeed(words);
              }}
              autoFocus={moveFocus}
              busyStatus="Reading the seed phrase"
              startIcon={<KeyOutlined />}
              data-testid="wallet-recovery-reveal"
            >
              Reveal the seed phrase
            </ActionButton>
          </Box>
        )}
      </Paper>
      <Alert severity="warning" variant="outlined" role="note">
        Anyone who has these words can take your coins. Never type them into a
        website.
      </Alert>
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
        <DoneButton />
        {seed !== null && (
          <>
            <Button
              variant="outlined"
              size="large"
              startIcon={<VisibilityOffOutlined />}
              onClick={hide}
              autoFocus={moveFocus}
              data-testid="wallet-recovery-hide"
            >
              Hide words
            </Button>
            <ClickToCopy content={seed}>
              <Button
                size="large"
                color="inherit"
                startIcon={<FileCopyOutlined />}
                data-testid="seed-copy"
              >
                Copy words
              </Button>
            </ClickToCopy>
          </>
        )}
      </Box>
    </>
  );
}

function WordTiles({ words }: { words: string[] | null }) {
  const tiles = words ?? Array<string>(HIDDEN_WORD_COUNT).fill("\u00a0");
  return (
    <Box
      component="ol"
      {...(words === null
        ? { "aria-hidden": true, "data-testid": "seed-placeholder" }
        : {
            "aria-label": `Seed phrase, ${words.length} words`,
            "data-testid": "seed-words",
          })}
      sx={{
        m: 0,
        p: 0,
        listStyle: "none",
        display: "grid",
        gridTemplateColumns: {
          xs: "repeat(2, minmax(0, 1fr))",
          sm: "repeat(3, minmax(0, 1fr))",
          md: "repeat(4, minmax(0, 1fr))",
        },
        gap: 1,
        visibility: words === null ? "hidden" : undefined,
      }}
    >
      {tiles.map((word, index) => (
        <Box
          component="li"
          key={index}
          sx={{
            display: "flex",
            alignItems: "baseline",
            gap: 1,
            minWidth: 0,
            px: 1.5,
            py: 1.25,
            border: `${BOLD_LINE}px solid`,
            borderColor: "divider",
            borderRadius: 2,
          }}
        >
          <Typography
            component="span"
            variant="caption"
            color="text.secondary"
            sx={{
              minWidth: "2ch",
              textAlign: "right",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {index + 1}
          </Typography>
          <Typography
            component="span"
            sx={{
              fontFamily: "monospace",
              fontSize: 16,
              fontWeight: 700,
              whiteSpace: "nowrap",
            }}
          >
            {word}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}

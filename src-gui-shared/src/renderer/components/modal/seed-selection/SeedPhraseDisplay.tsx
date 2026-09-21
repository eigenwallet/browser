import { Box, Button, Typography } from "@mui/material";
import { FileCopyOutlined } from "@mui/icons-material";
import { copyToClipboard } from "#host/host.ts";
import { useState } from "react";
import { useSnackbar } from "notistack";

export default function SeedPhraseDisplay({
  seed,
  initiallyRevealed,
  onReveal,
  spoilerText,
}: {
  seed: string;
  initiallyRevealed?: boolean;
  onReveal?: () => void;
  spoilerText?: string;
}) {
  const [revealed, setRevealed] = useState(
    initiallyRevealed === true || spoilerText == null,
  );
  const [copied, setCopied] = useState(false);
  const { enqueueSnackbar } = useSnackbar();
  const words = seed.trim().split(/\s+/);

  const copy = async () => {
    try {
      await copyToClipboard(seed);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (error: unknown) {
      enqueueSnackbar(
        `Could not copy to the clipboard: ${error instanceof Error ? error.message : String(error)}`,
        { variant: "error" },
      );
    }
  };

  return (
    <Box>
      <Box sx={{ position: "relative" }}>
        <Box
          component="ol"
          aria-label={
            revealed ? `Seed phrase, ${words.length} words` : undefined
          }
          aria-hidden={revealed ? undefined : true}
          data-testid="seed-words"
          sx={{
            listStyle: "none",
            m: 0,
            p: 0,
            display: "grid",
            gridTemplateColumns: {
              xs: "repeat(2, minmax(0, 1fr))",
              sm: "repeat(3, minmax(0, 1fr))",
              md: "repeat(4, minmax(0, 1fr))",
            },
            gap: 1,
          }}
        >
          {words.map((word, index) => (
            <Box
              component="li"
              key={index}
              sx={{
                display: "flex",
                alignItems: "baseline",
                gap: 1.5,
                minWidth: 0,
                px: 1.5,
                py: 1.25,
                borderRadius: 2,
                bgcolor: "action.hover",
              }}
            >
              <Typography
                component="span"
                variant="body2"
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
                fontWeight={500}
                sx={{ fontSize: "1.0625rem", overflowWrap: "anywhere" }}
              >
                {revealed ? word : "••••••"}
              </Typography>
            </Box>
          ))}
        </Box>
        {!revealed && (
          <Box
            sx={{
              position: "absolute",
              inset: 0,
              display: "grid",
              placeItems: "center",
              borderRadius: 2,
              bgcolor: "rgba(0, 0, 0, 0.55)",
            }}
          >
            <Button
              variant="outlined"
              color="inherit"
              data-testid="seed-reveal"
              sx={{
                minHeight: 48,
                px: 3,
                borderColor: "text.secondary",
                bgcolor: "background.paper",
                "@media (hover: hover)": {
                  "&:hover": {
                    bgcolor: "background.paper",
                    borderColor: "text.primary",
                  },
                },
              }}
              onClick={() => {
                setRevealed(true);
                onReveal?.();
              }}
            >
              {spoilerText}
            </Button>
          </Box>
        )}
      </Box>
      <Button
        startIcon={<FileCopyOutlined />}
        disabled={!revealed}
        data-testid="seed-copy"
        onClick={() => void copy()}
        sx={{
          mt: 1,
          minHeight: 40,
          px: 1.5,
          ml: -1.5,
          "& .MuiButton-startIcon": { ml: 0 },
        }}
      >
        {copied ? "Copied" : "Copy words"}
      </Button>
    </Box>
  );
}

import { Box, Button, Typography } from "@mui/material";
import { useState } from "react";
import { writeClipboard } from "@/shared/lib/clipboard";
import { Section, TILE_SX } from "./diagnosticsCommonViews";

export function BuildPane() {
  return (
    <Section title="Build">
      <Box
        data-testid="diagnostics-build"
        sx={{
          ...TILE_SX,
          p: 0,
          "& > * + *": { borderTop: "1px solid rgba(127, 127, 127, 0.25)" },
        }}
      >
        <BuildRow
          label="Release"
          value={import.meta.env.VITE_MOKSHA_VERSION}
          testId="moksha-version"
        />
        <BuildRow
          label="eigenwallet/core"
          value={import.meta.env.VITE_CORE_VERSION}
          testId="moksha-core-version"
        />
        <BuildRow
          label="Git commit"
          value={import.meta.env.VITE_GIT_COMMIT}
          testId="moksha-commit"
        />
        <BuildRow
          label="Engine wasm hash"
          value={import.meta.env.VITE_ENGINE_WASM_HASH}
          testId="moksha-engine-hash"
        />
      </Box>
    </Section>
  );
}

function BuildRow({
  label,
  value,
  testId,
}: {
  label: string;
  value: string;
  testId: string;
}) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    writeClipboard(value).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1_500);
    });
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 2, px: 2, py: 1.5 }}>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography color="text.secondary" variant="body2">
          {label}
        </Typography>
        <Typography
          data-testid={testId}
          sx={{
            fontFamily: "monospace",
            fontSize: "0.8125rem",
            overflowWrap: "anywhere",
          }}
        >
          {value}
        </Typography>
      </Box>
      <Button
        variant="outlined"
        size="small"
        onClick={() => void copy()}
        sx={{ flexShrink: 0 }}
      >
        {copied ? "Copied" : "Copy"}
      </Button>
    </Box>
  );
}

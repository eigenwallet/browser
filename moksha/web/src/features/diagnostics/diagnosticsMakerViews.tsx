import { Box, Typography } from "@mui/material";
import { formatAgo } from "@/shared/lib/formatTime";
import { useBrowserSelector } from "@/state/store";
import {
  selectLastDialErrors,
  selectMakerSubscription,
} from "@/state/makerSlice";
import { Section, TILE_SX } from "./diagnosticsCommonViews";
import { useNow } from "@/shared/lib/useNow";

export interface MakerDiagnostics {
  connection: string;
  quote: string;
  color: "default" | "success" | "warning" | "error";
  detail: string | null;
}

export function MakerPane({ maker }: { maker: MakerDiagnostics }) {
  const lastError = useBrowserSelector((state) => {
    const subscription = selectMakerSubscription(state);
    if (subscription?.type !== "subscribed") return null;
    return selectLastDialErrors(state)[subscription.peer_id] ?? null;
  });
  return (
    <Section title="Maker">
      <Box
        data-testid="app-connection-status"
        sx={{
          ...TILE_SX,
          p: 0,
          "& > * + *": { borderTop: "1px solid rgba(127, 127, 127, 0.25)" },
        }}
      >
        <Box role="status">
          <MakerRow
            label="Connection"
            value={maker.connection}
            color={
              maker.color === "default" ? "text.primary" : `${maker.color}.main`
            }
          />
        </Box>
        <MakerRow label="Quote" value={maker.quote} color="text.primary" />
        <Box data-testid="maker-last-error" sx={{ px: 2, py: 1.5 }}>
          <Box
            sx={{ display: "flex", justifyContent: "space-between", gap: 2 }}
          >
            <Typography color="text.secondary">
              Last connection error
            </Typography>
            <Typography color="text.secondary">
              {lastError == null ? "None" : <Ago atMs={lastError.at_ms} />}
            </Typography>
          </Box>
          {lastError != null && (
            <Typography
              variant="body2"
              sx={{
                mt: 1,
                fontFamily: "monospace",
                overflowWrap: "anywhere",
                color: "error.main",
              }}
            >
              {lastError.error}
            </Typography>
          )}
        </Box>
      </Box>
      {maker.detail != null && (
        <Typography
          data-testid="app-connection-detail"
          variant="body2"
          color="text.secondary"
          sx={{ overflowWrap: "anywhere" }}
        >
          {maker.detail}
        </Typography>
      )}
    </Section>
  );
}

function Ago({ atMs }: { atMs: number }) {
  return formatAgo(atMs, useNow(1_000));
}

function MakerRow({
  label,
  value,
  color,
}: {
  label: string;
  value: string;
  color: string;
}) {
  return (
    <Box
      sx={{
        display: "flex",
        justifyContent: "space-between",
        gap: 2,
        px: 2,
        py: 1.5,
      }}
    >
      <Typography color="text.secondary">{label}</Typography>
      <Typography sx={{ color, textAlign: "right" }}>{value}</Typography>
    </Box>
  );
}

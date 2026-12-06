import { Box, Button, Paper, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import type { EngineLifecycle } from "@/protocol/engineLifecycle";
import { useBrowserSelector } from "@/state/store";
import { selectSettingsAwaitingRestart } from "@/state/browserSettingsSlice";
import { selectWallet } from "@/state/walletSlice";
import { selectMemory } from "@/features/diagnostics/engineResourcesSlice";
import {
  ToneDot,
  type Tone,
} from "@/features/diagnostics/diagnosticsCommonViews";
import {
  RESTART_ENGINE_HELP,
  RestartEngineButton,
} from "@/extension/home/ExtensionEngineControls";
import { diagnosticsHash } from "@/app/routes";
import { SETTING_NAMES } from "./settingsSectionViews";

export type ShownEngineLifecycle = Extract<
  EngineLifecycle,
  { phase: "ready" | "dead" }
>;

export function enginePhase(lifecycle: ShownEngineLifecycle): {
  tone: Tone;
  word: string;
} {
  return lifecycle.phase === "ready"
    ? { tone: "success", word: "Running" }
    : { tone: "error", word: "Stopped" };
}

export default function EngineSettings({
  lifecycle,
}: {
  lifecycle: ShownEngineLifecycle;
}) {
  const phase = enginePhase(lifecycle);
  const fingerprint = useBrowserSelector(
    (state) => selectWallet(state)?.fingerprint,
  );
  const memory = useBrowserSelector(
    (state) => selectMemory(state).at(-1)?.bytes,
  );
  const awaiting = useBrowserSelector(selectSettingsAwaitingRestart);

  const details: string[] = [];
  if (lifecycle.phase === "dead") details.push(lifecycle.death.reason);
  else {
    details.push(
      fingerprint === undefined ? "No wallet open" : `Wallet ${fingerprint} open`,
    );
    if (memory !== undefined)
      details.push(`${(memory / 1024 / 1024).toFixed(1)} MiB`);
  }

  return (
    <Box sx={{ display: "grid", gap: 2, minWidth: 0 }}>
      <Paper
        variant="outlined"
        data-testid="settings-engine-card"
        sx={{ overflow: "hidden" }}
      >
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 2,
            p: 2.5,
          }}
        >
          <Box
            aria-hidden
            sx={{
              width: 48,
              height: 48,
              flex: "none",
              display: "grid",
              placeItems: "center",
              borderRadius: "50%",
              bgcolor: "action.hover",
              "& > span": { width: 16, height: 16 },
            }}
          >
            <ToneDot tone={phase.tone} />
          </Box>
          <Box sx={{ flex: "1 1 220px", minWidth: 0 }}>
            <Typography
              variant="h6"
              component="h2"
              fontWeight={700}
              data-testid="settings-engine-state"
              sx={{ lineHeight: 1.3 }}
            >
              {phase.word}
            </Typography>
            {details.length > 0 && (
              <Typography color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
                {details.join(" · ")}
              </Typography>
            )}
          </Box>
          <Box sx={{ flex: "none", textAlign: { sm: "right" } }}>
            <Typography fontWeight={700}>
              v{import.meta.env.VITE_MOKSHA_VERSION}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              core {import.meta.env.VITE_CORE_VERSION} ·{" "}
              <Box component="span" sx={{ fontFamily: "monospace" }}>
                {import.meta.env.VITE_GIT_COMMIT.slice(0, 9)}
              </Box>
            </Typography>
          </Box>
        </Box>
        <Box
          sx={{
            display: "grid",
            gap: 1.5,
            px: 2.5,
            py: 2,
            borderTop: "1px solid",
            borderColor: "divider",
          }}
        >
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
            <RestartEngineButton
              variant={awaiting.length > 0 ? "contained" : "outlined"}
            />
            <Button
              variant="outlined"
              data-testid="app-diagnostics-open"
              href={diagnosticsHash("Overview")}
              startIcon={<DiagnosticsIcon />}
              sx={{ whiteSpace: "nowrap" }}
            >
              Diagnostics
            </Button>
          </Box>
          <Typography variant="body2" color="text.secondary">
            {RESTART_ENGINE_HELP}
          </Typography>
        </Box>
      </Paper>
      {awaiting.length > 0 && (
        <Box
          role="status"
          data-testid="settings-engine-awaiting"
          sx={{
            display: "flex",
            alignItems: "center",
            gap: 1.5,
            px: 2,
            py: 1.25,
            borderRadius: 2,
            border: "2px solid",
            borderColor: "warning.tint",
            bgcolor: (theme) => alpha(theme.palette.warning.tint!, 0.08),
          }}
        >
          <ToneDot tone="warning" />
          <Typography>
            <b>Waiting for a restart:</b>{" "}
            {awaiting.map((setting) => SETTING_NAMES[setting]).join(", ")}
          </Typography>
        </Box>
      )}
    </Box>
  );
}

function DiagnosticsIcon() {
  return (
    <Box
      component="svg"
      viewBox="0 0 24 24"
      aria-hidden="true"
      sx={{ width: "1em", height: "1em", fill: "none", stroke: "currentColor" }}
    >
      <path
        strokeWidth="1.8"
        strokeLinecap="round"
        d="M4.5 20V10m5 10V6m5 14v-7m5 7V4"
      />
    </Box>
  );
}

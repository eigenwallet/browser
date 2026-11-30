import { Alert, Box, ButtonBase, Typography } from "@mui/material";
import { useState, type ReactNode } from "react";
import { useLogScrollback } from "gui-shared/store";
import { useBrowserSelector } from "@/state/store";
import { selectApolloStatus, selectSyncSummary } from "@/state/walletSyncSlice";
import { selectMemory } from "./engineResourcesSlice";
import EngineCrashesPanel from "./EngineCrashesPanel";
import { selectEngineCrashes } from "@/state/engineSlice";
import DismissedSwapFailures from "./DismissedSwapFailures";
import DiagnosticsLogView from "./DiagnosticsLogView";
import {
  Empty,
  Section,
  TILE_SX,
  TONE_COLOR,
  Waiting,
  type DiagnosticsSection,
  type Tone,
} from "./diagnosticsCommonViews";
import { backupsStatus, BackupsPane } from "./diagnosticsBackupViews";
import { BuildPane } from "./diagnosticsBuildViews";
import { MakerPane, type MakerDiagnostics } from "./diagnosticsMakerViews";
import {
  MemoryFailure,
  MoneroScanPane,
  OverviewList,
} from "./diagnosticsOverviewViews";
import { syncStatus, SyncSummaryStatus } from "./diagnosticsSyncViews";
import { selectOnChainBackup } from "@/state/browserSettingsSlice";

export default function BrowserDiagnosticsPanel({
  maker,
  faucet,
}: {
  maker: MakerDiagnostics;
  faucet: ReactNode;
}) {
  const [section, setSection] = useState<DiagnosticsSection>("Overview");
  const memory = useBrowserSelector(
    (state) => selectMemory(state).at(-1)?.bytes,
  );
  const sync = useBrowserSelector((state) =>
    syncStatus(selectSyncSummary(state)),
  );
  const backups = useBrowserSelector((state) =>
    backupsStatus(selectApolloStatus(state), selectOnChainBackup(state)),
  );
  const crashes = useBrowserSelector(
    (state) => selectEngineCrashes(state).reports.length,
  );

  const sections: { id: DiagnosticsSection; tone: Tone; summary: string }[] = [
    {
      id: "Overview",
      tone: "disabled",
      summary:
        memory == null
          ? "Engine and scans"
          : `Engine ${(memory / 1024 / 1024).toFixed(1)} MiB`,
    },
    {
      id: "Maker",
      tone: maker.color === "default" ? "disabled" : maker.color,
      summary: maker.connection,
    },
    { id: "Sync", ...sync },
    { id: "Backups", ...backups },
    { id: "Log", tone: "disabled", summary: "Engine log" },
    {
      id: "Crashes",
      tone: crashes === 0 ? "success" : "warning",
      summary: crashes === 0 ? "None" : `${crashes} recorded`,
    },
    {
      id: "Build",
      tone: "disabled",
      summary: `v${import.meta.env.VITE_MOKSHA_VERSION}`,
    },
  ];

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 3 }}>
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: {
            xs: "minmax(0, 1fr)",
            sm: "11rem minmax(0, 1fr)",
          },
          gap: 2,
          alignItems: "start",
        }}
      >
        <Box
          component="nav"
          aria-label="Diagnostics sections"
          sx={{
            display: "flex",
            flexDirection: { xs: "row", sm: "column" },
            gap: 0.25,
            overflowX: { xs: "auto", sm: "visible" },
            position: { sm: "sticky" },
            top: 0,
          }}
        >
          {sections.map(({ id, tone, summary }) => (
            <ButtonBase
              key={id}
              focusRipple
              data-testid={`diagnostics-section-${id.toLowerCase()}`}
              aria-current={section === id ? "page" : undefined}
              onClick={() => setSection(id)}
              sx={{
                justifyContent: "flex-start",
                gap: 1.25,
                px: 1.5,
                py: 1.25,
                borderRadius: 2.5,
                textAlign: "left",
                whiteSpace: "nowrap",
                color: section === id ? "text.primary" : "text.secondary",
                bgcolor: section === id ? "action.hover" : "transparent",
                "&:hover": { bgcolor: "action.hover", color: "text.primary" },
              }}
            >
              <Box
                sx={{
                  width: 8,
                  height: 8,
                  flexShrink: 0,
                  borderRadius: "50%",
                  bgcolor: TONE_COLOR[tone],
                }}
              />
              <Box sx={{ minWidth: 0 }}>
                <Typography fontWeight={500} fontSize="0.875rem">
                  {id}
                </Typography>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  noWrap
                  sx={{ display: { xs: "none", sm: "block" } }}
                >
                  {summary}
                </Typography>
              </Box>
            </ButtonBase>
          ))}
        </Box>
        <Box
          sx={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 3 }}
        >
          {section === "Overview" && (
            <>
              <DismissedSwapFailures />
              <OverviewList
                rows={sections.filter(
                  ({ id }) =>
                    id === "Maker" ||
                    id === "Sync" ||
                    id === "Backups" ||
                    id === "Crashes",
                )}
                memory={memory}
                onOpen={setSection}
              />
              {faucet != null && (
                <Box
                  sx={{
                    ...TILE_SX,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 2,
                  }}
                >
                  <Box>
                    <Typography fontWeight={500}>Test Bitcoin</Typography>
                    <Typography variant="body2" color="text.secondary">
                      Testnet only
                    </Typography>
                  </Box>
                  {faucet}
                </Box>
              )}
              <MemoryFailure />
              <MoneroScanPane />
            </>
          )}
          {section === "Maker" && <MakerPane maker={maker} />}
          {section === "Sync" && (
            <Section title="Sync">
              <SyncSummaryStatus />
            </Section>
          )}
          {section === "Backups" && <BackupsPane />}
          {section === "Log" && (
            <Box data-testid="log-pane" sx={{ minWidth: 0 }}>
              <LogPane />
            </Box>
          )}
          {section === "Crashes" && <EngineCrashesPanel />}
          {section === "Build" && <BuildPane />}
        </Box>
      </Box>
    </Box>
  );
}

function LogPane() {
  const { logs, failure } = useLogScrollback();

  let body: React.ReactNode;
  if (failure != null) {
    body = (
      <Alert severity="error">
        The log could not be read: {failure.message}
      </Alert>
    );
  } else if (logs == null) {
    body = <Waiting label="Reading the log" />;
  } else if (logs.length === 0) {
    body = <Empty>No log entries</Empty>;
  } else {
    body = <DiagnosticsLogView logs={logs} />;
  }
  return <Section title="Log">{body}</Section>;
}

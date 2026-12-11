import { Alert, Box, Tab, Tabs, Typography } from "@mui/material";
import type { ReactNode } from "react";
import { shallowEqual } from "react-redux";
import { useLogScrollback } from "gui-shared/store";
import { useBrowserSelector } from "@/state/store";
import { selectApolloStatus, selectSyncSummary } from "@/state/walletSyncSlice";
import { selectMemory } from "./engineResourcesSlice";
import EngineCrashesPanel from "./EngineCrashesPanel";
import { selectEngineCrashes } from "@/state/engineSlice";
import { selectNoSwapStarted } from "@/state/historySlice";
import LogViewer from "@/shared/ui/logViewer/LogViewer";
import SectionHeading from "@/shared/ui/SectionHeading";
import {
  Empty,
  Section,
  TILE_SX,
  ToneDot,
  Waiting,
  type DiagnosticsSection,
  type Tone,
} from "./diagnosticsCommonViews";
import { backupsStatus, BackupsPane } from "./diagnosticsBackupViews";
import { BuildPane } from "./diagnosticsBuildViews";
import { MakerPane, type MakerDiagnostics } from "./diagnosticsMakerViews";
import { MemoryFailure, OverviewList } from "./diagnosticsOverviewViews";
import { syncStatus, SyncSummaryStatus } from "./diagnosticsSyncViews";
import { StoragePane, useStorageDiagnostics } from "./diagnosticsStorageViews";
import { selectOnChainBackup } from "@/state/browserSettingsSlice";
import { PAGE_PANEL_ID } from "@/app/ContentFrame";
import { routeTabId } from "@/app/routes";

export interface DiagnosticsPageProps {
  section: DiagnosticsSection;
  onSectionChange: (section: DiagnosticsSection) => void;
  layout: (parts: { tabs: ReactNode; content: ReactNode }) => ReactNode;
}

export default function BrowserDiagnosticsPanel({
  maker,
  faucet,
  section,
  onSectionChange,
  layout,
}: DiagnosticsPageProps & {
  maker: MakerDiagnostics;
  faucet: ReactNode;
}) {
  const memory = useBrowserSelector(
    (state) => selectMemory(state).at(-1)?.bytes,
  );
  const sync = useBrowserSelector(
    (state) => syncStatus(selectSyncSummary(state), selectNoSwapStarted(state)),
    shallowEqual,
  );
  const backups = useBrowserSelector(
    (state) =>
      backupsStatus(selectApolloStatus(state), selectOnChainBackup(state)),
    shallowEqual,
  );
  const crashes = useBrowserSelector(
    (state) => selectEngineCrashes(state).reports.length,
  );
  const storage = useStorageDiagnostics(section === "Storage");

  type Status = { id: DiagnosticsSection; tone: Tone; summary: string };
  const makerSection: Status = {
    id: "Maker",
    tone: maker.color === "default" ? "disabled" : maker.color,
    summary: maker.connection,
  };
  const syncSection: Status = { id: "Sync", ...sync };
  const backupsSection: Status = { id: "Backups", ...backups };
  const storageSection: Status = { id: "Storage", ...storage.status };
  const crashesSection: Status = {
    id: "Crashes",
    tone: crashes === 0 ? "success" : "warning",
    summary: crashes === 0 ? "None" : `${crashes} recorded`,
  };
  const sections: { id: DiagnosticsSection; tone: Tone }[] = [
    { id: "Overview", tone: "disabled" },
    makerSection,
    syncSection,
    backupsSection,
    storageSection,
    { id: "Log", tone: "disabled" },
    crashesSection,
    { id: "Build", tone: "disabled" },
  ];

  const tabs = (
    <Tabs
      value={section}
      onChange={(_, id: DiagnosticsSection) => onSectionChange(id)}
      aria-label="Diagnostics sections"
    >
      {sections.map(({ id, tone }) => (
        <Tab
          key={id}
          value={id}
          id={routeTabId({ page: "diagnostics", section: id }) ?? undefined}
          aria-controls={PAGE_PANEL_ID}
          data-testid={`diagnostics-section-${id.toLowerCase()}`}
          data-tone={tone}
          label={
            <Box
              component="span"
              sx={{ display: "flex", alignItems: "center", gap: 1 }}
            >
              <ToneDot tone={tone} />
              {id}
            </Box>
          }
        />
      ))}
    </Tabs>
  );

  const content = (
    <Box
      sx={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        gap: 3,
      }}
    >
      {section === "Overview" && (
        <>
          <OverviewList
            rows={[
              makerSection,
              syncSection,
              backupsSection,
              storageSection,
              crashesSection,
            ]}
            memory={memory}
            onOpen={onSectionChange}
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
        </>
      )}
      {section === "Maker" && <MakerPane maker={maker} />}
      {section === "Sync" && (
        <Section title="Sync">
          <SyncSummaryStatus />
        </Section>
      )}
      {section === "Backups" && <BackupsPane />}
      {section === "Storage" && <StoragePane storage={storage} />}
      {section === "Log" && (
        <Box
          data-testid="log-pane"
          sx={{
            flex: 1,
            minHeight: 0,
            minWidth: 0,
            display: "flex",
            flexDirection: "column",
          }}
        >
          <LogPane />
        </Box>
      )}
      {section === "Crashes" && <EngineCrashesPanel />}
      {section === "Build" && <BuildPane />}
    </Box>
  );

  return layout({ tabs, content });
}

function LogPane() {
  const { logs, failure } = useLogScrollback();

  if (failure != null)
    return (
      <Section title="Log">
        <Alert severity="error">
          The log could not be read: {failure.message}
        </Alert>
      </Section>
    );
  if (logs == null)
    return (
      <Section title="Log">
        <Waiting label="Reading the log" />
      </Section>
    );
  if (logs.length === 0)
    return (
      <Section title="Log">
        <Empty>No log entries</Empty>
      </Section>
    );
  return (
    <LogViewer
      logs={logs}
      label="Log"
      heading={<SectionHeading>Log</SectionHeading>}
      fileName="moksha-log"
    />
  );
}

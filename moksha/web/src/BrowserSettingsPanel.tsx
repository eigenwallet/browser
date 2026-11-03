import {
  CheckCircleOutline,
  ExpandMore,
  HighlightOff,
} from "@mui/icons-material";
import type { ReactNode } from "react";
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Box,
  Button,
  FormControlLabel,
  MenuItem,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import {
  MONERO_LOCK_CONFIRMATION_CHOICES,
  type MoneroLockConfirmations,
  resetSettings,
  selectEndpoints,
  selectSyncServers,
  setEsploraUrl,
  setMoneroLockConfirmations,
  setMoneroNode,
  setOnChainBackup,
  setSyncServers,
} from "./browserTakerSlice";
import { useAppDispatch } from "gui-shared/store";
import { useBrowserSelector } from "./store";
import EndpointField from "./EndpointField";
import UrlLinesField from "./UrlLinesField";
import {
  type EndpointKind,
  type EndpointProbe,
  endpointLines,
  endpointReachability,
} from "./endpoints";
import { useEndpointProbes } from "./useEndpointProbes";

const MONERO_NODE_DATALIST_ID = "xmr-nodes";

function canonicalSyncServerUrl(url: string): string | null {
  if (!URL.canParse(url)) return null;
  return new URL(url).href.replace(/\/+$/, "");
}

export default function BrowserSettingsPanel({
  actions,
}: {
  actions?: ReactNode;
}) {
  const dispatch = useAppDispatch();
  const { esploraUrl, moneroNode } = useBrowserSelector(selectEndpoints);
  const syncServers = useBrowserSelector(selectSyncServers);
  const syncSummary = useBrowserSelector(
    (state) => state.browserTaker.syncSummary,
  );
  const moneroLockConfirmations = useBrowserSelector(
    (state) => state.browserTaker.moneroLockConfirmations,
  );
  const onChainBackup = useBrowserSelector(
    (state) => state.browserTaker.onChainBackup,
  );
  const moneroNodeSuggestions = useBrowserSelector(
    (state) =>
      state.browserTaker.moneroNodeSuggestions[state.browserTaker.network],
  );
  const configuredSyncSummary =
    syncSummary?.type === "Configured" ? syncSummary.content : null;
  const syncServerSynced = (url: string) => {
    const canonicalUrl = canonicalSyncServerUrl(url);
    const server = configuredSyncSummary?.servers.find(
      (candidate) => candidate.url === canonicalUrl,
    );
    return (
      server?.health.type === "Healthy" &&
      server.startup === "Confirmed" &&
      configuredSyncSummary?.rows.every(
        (row) =>
          row.local.type === "Skipped" ||
          (row.local.type === "Applied" &&
            row.servers.some(
              (target) =>
                target.server_id === server.server_id &&
                target.state.type === "Present",
            )),
      ) === true
    );
  };

  const esploraProbes = useEndpointProbes("esplora", esploraUrl);
  const moneroProbes = useEndpointProbes("monero-node", moneroNode);
  const syncUrls = endpointLines(syncServers).filter((url) => url != null);
  const syncedCount = syncUrls.filter(syncServerSynced).length;

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
      <SettingsSection
        title="Bitcoin Esplora Nodes"
        badge={reachableBadge("esplora", esploraUrl, esploraProbes)}
      >
        <EndpointField
          kind="esplora"
          label="Bitcoin Esplora Nodes"
          minRows={3}
          value={esploraUrl}
          probes={esploraProbes}
          onChange={(value) => dispatch(setEsploraUrl(value))}
          helperText="One URL per line, tried in order."
          testId="esplora-url"
        />
      </SettingsSection>

      <SettingsSection
        title="Monero daemons"
        badge={reachableBadge("monero-node", moneroNode, moneroProbes)}
      >
        <EndpointField
          kind="monero-node"
          label="Monero daemons"
          placeholder="http://127.0.0.1:18089"
          value={moneroNode}
          probes={moneroProbes}
          onChange={(value) => dispatch(setMoneroNode(value))}
          helperText="One URL per line, tried in order."
          testId="xmr-node"
          datalistId={MONERO_NODE_DATALIST_ID}
        />
        <datalist id={MONERO_NODE_DATALIST_ID}>
          {moneroNodeSuggestions.map((node) => (
            <option key={node} value={node} />
          ))}
        </datalist>
      </SettingsSection>

      <SettingsSection
        title="Sync servers"
        badge={
          syncUrls.length === 0
            ? { label: "None" }
            : syncedCount === syncUrls.length
              ? { label: "Synced", ok: true }
              : { label: `${syncedCount} of ${syncUrls.length} synced` }
        }
      >
        <UrlLinesField
          label="Sync server URLs"
          value={syncServers}
          onChange={(value) => dispatch(setSyncServers(value))}
          helperText="One HTTP(S) base URL per line. Applied when the wallet is created, restored, or reopened."
          testId="sync-server-urls"
          statuses={endpointLines(syncServers).map((url, index) => {
            if (url == null) return null;
            const synced = syncServerSynced(url);
            return (
              <Tooltip key={index} title={synced ? "Synced" : "Not synced"}>
                {synced ? (
                  <CheckCircleOutline fontSize="small" color="success" />
                ) : (
                  <HighlightOff fontSize="small" color="error" />
                )}
              </Tooltip>
            );
          })}
        />
      </SettingsSection>

      <SettingsSection
        title="Monero lock confirmations"
        badge={{ label: `${moneroLockConfirmations} blocks` }}
      >
        <TextField
          select
          fullWidth
          size="small"
          label="Monero lock confirmations"
          value={moneroLockConfirmations}
          onChange={(event) =>
            dispatch(
              setMoneroLockConfirmations(
                Number(event.target.value) as MoneroLockConfirmations,
              ),
            )
          }
          helperText="Confirmations on the maker's Monero lock before the swap continues. Applies after restarting the wallet engine."
          slotProps={{
            select: {
              inputProps: { "data-testid": "monero-lock-confirmations" },
            },
          }}
        >
          {MONERO_LOCK_CONFIRMATION_CHOICES.map((blocks) => (
            <MenuItem key={blocks} value={blocks}>
              {blocks} blocks
            </MenuItem>
          ))}
        </TextField>
      </SettingsSection>

      <SettingsSection
        title="On-chain backup"
        badge={{ label: onChainBackup ? "On" : "Off" }}
      >
        <FormControlLabel
          control={
            <Switch
              checked={onChainBackup}
              onChange={(event) =>
                dispatch(setOnChainBackup(event.target.checked))
              }
              data-testid="on-chain-backup"
            />
          }
          label="Store an encrypted backup of each new swap on the Bitcoin chain"
        />
        <Typography variant="caption" color="text.secondary" component="p">
          The backup costs one extra Bitcoin transaction per swap. With it, the
          swap can be restored from the recovery phrase alone. Applies to swaps
          started after restarting the wallet engine.
        </Typography>
      </SettingsSection>

      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1, mt: 1 }}>
        <Tooltip title="Restores network and swap settings. Restart the wallet engine to apply sync servers, lock confirmations and the on-chain backup.">
          <Button
            variant="outlined"
            size="small"
            onClick={() => dispatch(resetSettings())}
          >
            Reset to defaults
          </Button>
        </Tooltip>
        {actions}
      </Box>
    </Box>
  );
}

type SectionBadge = { label: string; ok?: boolean };

function reachableBadge(
  kind: EndpointKind,
  value: string,
  probes: Record<string, EndpointProbe>,
): SectionBadge {
  const { reachable, total, checking } = endpointReachability(
    kind,
    value,
    probes,
  );
  return {
    label: `${reachable} of ${total}${checking ? "…" : ""}`,
    ok: !checking && reachable === total,
  };
}

function SettingsSection({
  title,
  badge,
  children,
}: {
  title: string;
  badge: SectionBadge;
  children: ReactNode;
}) {
  return (
    <Accordion
      defaultExpanded
      disableGutters
      elevation={0}
      square
      sx={{
        borderRadius: 3,
        bgcolor: "action.hover",
        backgroundImage: "none",
        "&::before": { display: "none" },
        "&:first-of-type, &:last-of-type": { borderRadius: 3 },
      }}
    >
      <AccordionSummary
        expandIcon={<ExpandMore />}
        sx={{
          px: 2,
          "& .MuiAccordionSummary-content": { alignItems: "center", gap: 1.5 },
        }}
      >
        <Typography fontWeight={500} sx={{ flex: 1 }}>
          {title}
        </Typography>
        <Typography
          variant="caption"
          fontWeight={500}
          sx={{ color: badge.ok ? "success.main" : "text.secondary" }}
        >
          {badge.label}
        </Typography>
      </AccordionSummary>
      <AccordionDetails sx={{ px: 2, pt: 0, pb: 2 }}>
        {children}
      </AccordionDetails>
    </Accordion>
  );
}

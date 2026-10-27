import { CheckCircleOutline, HighlightOff } from "@mui/icons-material";
import {
  Box,
  Button,
  MenuItem,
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
  setSyncServers,
} from "./browserTakerSlice";
import { useAppDispatch } from "gui-shared/store";
import { useBrowserSelector } from "./store";
import EndpointField from "./EndpointField";
import SectionHeading from "./SectionHeading";
import UrlLinesField from "./UrlLinesField";
import { endpointLines } from "./endpoints";

const MONERO_NODE_DATALIST_ID = "xmr-nodes";

function canonicalSyncServerUrl(url: string): string | null {
  if (!URL.canParse(url)) return null;
  return new URL(url).href.replace(/\/+$/, "");
}

export default function BrowserSettingsPanel() {
  const dispatch = useAppDispatch();
  const { esploraUrl, moneroNode } = useBrowserSelector(selectEndpoints);
  const syncServers = useBrowserSelector(selectSyncServers);
  const syncSummary = useBrowserSelector(
    (state) => state.browserTaker.syncSummary,
  );
  const moneroLockConfirmations = useBrowserSelector(
    (state) => state.browserTaker.moneroLockConfirmations,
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
          row.local.type === "Applied" &&
          row.servers.some(
            (target) =>
              target.server_id === server.server_id &&
              target.state.type === "Present",
          ),
      ) === true
    );
  };

  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        gap: 2,
        "& > h2:not(:first-of-type)": { mt: 2 },
      }}
    >
      <SectionHeading>Network endpoints</SectionHeading>
      <EndpointField
        kind="esplora"
        label="Esplora URLs"
        minRows={3}
        value={esploraUrl}
        onChange={(value) => dispatch(setEsploraUrl(value))}
        helperText="One URL per line, tried in order."
        testId="esplora-url"
      />

      <UrlLinesField
        label="Sync server URLs"
        value={syncServers}
        onChange={(value) => dispatch(setSyncServers(value))}
        helperText="One HTTP(S) base URL per line. Applied when the wallet is created, restored, or reopened; every configured target must confirm each encrypted change."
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

      <EndpointField
        kind="monero-node"
        label="Monero daemons"
        placeholder="http://127.0.0.1:18089"
        value={moneroNode}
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

      <SectionHeading>Swap</SectionHeading>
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

      <Box>
        <Button variant="outlined" onClick={() => dispatch(resetSettings())}>
          Reset to defaults
        </Button>
        <Typography
          variant="caption"
          color="text.secondary"
          display="block"
          sx={{ mt: 1 }}
        >
          Restores network and swap settings for this network. Restart the
          wallet engine to apply sync servers and lock confirmations.
        </Typography>
      </Box>
    </Box>
  );
}

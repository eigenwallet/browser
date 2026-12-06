import { Link, MenuItem, Switch, TextField } from "@mui/material";
import { useId, useRef, type ReactNode, type RefObject } from "react";
import ReasonButton from "@/shared/ui/ReasonButton";
import {
  MONERO_LOCK_CONFIRMATION_CHOICES,
  type MoneroLockConfirmations,
  type ResettableSetting,
  type RestartSetting,
  selectEndpoints,
  selectSettingIsDefault,
  selectSettingsAwaitingRestart,
  selectSyncServers,
  setEsploraUrl,
  setMoneroLockConfirmations,
  setMoneroNode,
  setOnChainBackup,
  setSyncServers,
  settingReset,
  selectMoneroLockConfirmations,
  selectOnChainBackup,
  selectMoneroNodeSuggestions,
} from "@/state/browserSettingsSlice";
import { useAppDispatch } from "gui-shared/store";
import { useBrowserSelector } from "@/state/store";
import { selectSyncSummary } from "@/state/walletSyncSlice";
import {
  type EndpointKind,
  type EndpointProbe,
  endpointProbeKey,
  endpointReachability,
  endpointUrls,
} from "@/shared/lib/endpoints";
import { askNow, useEndpointProbes } from "./useEndpointProbes";
import { settingsHash } from "@/app/routes";
import {
  type BadgeTone,
  SettingBadge,
  SettingRow,
  SettingsList,
} from "./SettingRow";
import UrlListField, { type UrlState } from "./UrlListField";
import SyncAnimation from "./SyncAnimation";

const MONERO_NODE_DATALIST_ID = "xmr-nodes";

export const SETTING_NAMES: Record<ResettableSetting, string> = {
  esploraUrl: "Bitcoin Esplora nodes",
  moneroNode: "Monero daemons",
  syncServers: "Sync servers",
  moneroLockConfirmations: "Monero lock confirmations",
  onChainBackup: "On-chain backup",
};

function canonicalSyncServerUrl(url: string): string | null {
  if (!URL.canParse(url)) return null;
  return new URL(url).href.replace(/\/+$/, "");
}

export function BitcoinNodeSettings() {
  const dispatch = useAppDispatch();
  const { esploraUrl } = useBrowserSelector(selectEndpoints);
  return (
    <SettingsList>
      <EndpointListRow
        kind="esplora"
        setting="esploraUrl"
        value={esploraUrl}
        onChange={(value) => dispatch(setEsploraUrl(value))}
        badge={<AwaitingRestartBadge setting="esploraUrl" />}
        help={
          <AfterRestart setting="esploraUrl">
            Applied when the wallet is created, restored, or reopened.
          </AfterRestart>
        }
        testId="esplora-url"
      />
    </SettingsList>
  );
}

export function MoneroNodeSettings() {
  const dispatch = useAppDispatch();
  const { moneroNode } = useBrowserSelector(selectEndpoints);
  const moneroNodeSuggestions = useBrowserSelector(selectMoneroNodeSuggestions);
  return (
    <SettingsList>
      <EndpointListRow
        kind="monero-node"
        setting="moneroNode"
        value={moneroNode}
        onChange={(value) => dispatch(setMoneroNode(value))}
        placeholder="http://127.0.0.1:18089"
        testId="xmr-node"
        datalistId={MONERO_NODE_DATALIST_ID}
      />
      <datalist id={MONERO_NODE_DATALIST_ID}>
        {moneroNodeSuggestions.map((node) => (
          <option key={node} value={node} />
        ))}
      </datalist>
    </SettingsList>
  );
}

function EndpointListRow({
  kind,
  setting,
  value,
  onChange,
  badge,
  help,
  placeholder,
  testId,
  datalistId,
}: {
  kind: EndpointKind;
  setting: "esploraUrl" | "moneroNode";
  value: string;
  onChange: (value: string) => void;
  badge?: ReactNode;
  help?: ReactNode;
  placeholder?: string;
  testId: string;
  datalistId?: string;
}) {
  const probes = useEndpointProbes(kind, value);
  const { reachable, total, checking } = endpointReachability(
    kind,
    value,
    probes,
  );
  const field = useRef<{ focus(): void }>(null);
  const title = SETTING_NAMES[setting];
  return (
    <SettingRow
      title={title}
      badges={
        <>
          <ReachableBadge reachable={reachable} total={total} checking={checking} />
          {badge}
        </>
      }
      help={help}
      reset={<ResetButton setting={setting} control={field} />}
    >
      <UrlListField
        ref={field}
        label={title}
        value={value}
        onChange={onChange}
        stateOf={(url) =>
          probeState(probes[endpointProbeKey(kind, url)] ?? { type: "checking" })
        }
        onTestAll={() => askNow(kind, value)}
        testResult={checking ? null : `${reachable} of ${total} reachable`}
        placeholder={placeholder}
        testId={testId}
        datalistId={datalistId}
      />
    </SettingRow>
  );
}

function probeState(probe: EndpointProbe): UrlState {
  switch (probe.type) {
    case "checking":
      return { tone: "checking", word: "Checking…" };
    case "reachable":
      return { tone: "success", word: "reachable" };
    case "unreachable":
      return { tone: "error", word: "Not reachable", detail: probe.error };
  }
}

function ReachableBadge({
  reachable,
  total,
  checking,
}: ReturnType<typeof endpointReachability>) {
  if (total === 0) return <SettingBadge>None</SettingBadge>;
  let tone: BadgeTone | undefined;
  if (reachable === total) tone = "success";
  else if (!checking) tone = reachable > 0 ? "warning" : "error";
  return (
    <SettingBadge tone={tone}>
      {reachable} of {total} reachable{checking ? "…" : ""}
    </SettingBadge>
  );
}

export function SyncServerSettings() {
  const dispatch = useAppDispatch();
  const syncServers = useBrowserSelector(selectSyncServers);
  const syncSummary = useBrowserSelector(selectSyncSummary);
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
  const syncUrls = endpointUrls(syncServers);
  const syncedCount = syncUrls.filter(syncServerSynced).length;
  const field = useRef<{ focus(): void }>(null);

  return (
    <>
      <SyncAnimation />
      <SettingsList>
        <SettingRow
          title={SETTING_NAMES.syncServers}
          badges={
            <>
              {syncUrls.length === 0 ? (
                <SettingBadge>None</SettingBadge>
              ) : syncedCount === syncUrls.length ? (
                <SettingBadge tone="success">Synced</SettingBadge>
              ) : (
                <SettingBadge>
                  {syncedCount} of {syncUrls.length} synced
                </SettingBadge>
              )}
              <AwaitingRestartBadge setting="syncServers" />
            </>
          }
          help={
            <AfterRestart setting="syncServers">
              Sync servers store the swap data of this wallet, encrypted end to
              end. A wallet that you restore from the seed phrase gets its swaps
              from them.
            </AfterRestart>
          }
          reset={<ResetButton setting="syncServers" control={field} />}
        >
          <UrlListField
            ref={field}
            label={SETTING_NAMES.syncServers}
            value={syncServers}
            onChange={(value) => dispatch(setSyncServers(value))}
            stateOf={(url) =>
              syncServerSynced(url)
                ? { tone: "success", word: "synced" }
                : { tone: "error", word: "Not synced" }
            }
            testId="sync-server-urls"
          />
        </SettingRow>
      </SettingsList>
    </>
  );
}

export function SwapSettings() {
  const dispatch = useAppDispatch();
  const moneroLockConfirmations = useBrowserSelector(
    selectMoneroLockConfirmations,
  );
  const onChainBackup = useBrowserSelector(selectOnChainBackup);
  const lockTitleId = useId();
  const lockSelect = useRef<{ focus(): void }>(null);
  const backupSwitch = useRef<HTMLInputElement>(null);
  return (
    <SettingsList>
      <SettingRow
        title={SETTING_NAMES.moneroLockConfirmations}
        titleId={lockTitleId}
        badges={
          <>
            <SettingBadge>{moneroLockConfirmations} blocks</SettingBadge>
            <AwaitingRestartBadge setting="moneroLockConfirmations" />
          </>
        }
        help={
          <AfterRestart setting="moneroLockConfirmations">
            Confirmations on the maker&apos;s Monero lock before the swap
            continues. Applies after a restart.
          </AfterRestart>
        }
        reset={
          <ResetButton setting="moneroLockConfirmations" control={lockSelect} />
        }
        control={
          <TextField
            select
            size="small"
            hiddenLabel
            inputRef={lockSelect}
            value={moneroLockConfirmations}
            onChange={(event) =>
              dispatch(
                setMoneroLockConfirmations(
                  Number(event.target.value) as MoneroLockConfirmations,
                ),
              )
            }
            sx={{ minWidth: 140 }}
            slotProps={{
              select: {
                labelId: lockTitleId,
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
        }
      />
      <SettingRow
        title={SETTING_NAMES.onChainBackup}
        badges={
          <>
            <SettingBadge>{onChainBackup ? "On" : "Off"}</SettingBadge>
            <AwaitingRestartBadge setting="onChainBackup" />
          </>
        }
        help={
          <AfterRestart setting="onChainBackup">
            The backup costs about $1.50 per swap. With it, the swap can be
            restored from the seed phrase alone. Applies to swaps started
            after a restart.
          </AfterRestart>
        }
        reset={<ResetButton setting="onChainBackup" control={backupSwitch} />}
        control={
          <Switch
            inputRef={backupSwitch}
            checked={onChainBackup}
            onChange={(event) =>
              dispatch(setOnChainBackup(event.target.checked))
            }
            data-testid="on-chain-backup"
            slotProps={{
              input: { "aria-label": "Backup swap data on chain" },
            }}
          />
        }
      />
    </SettingsList>
  );
}

function AfterRestart({
  setting,
  children,
}: {
  setting: RestartSetting;
  children: ReactNode;
}) {
  const awaiting = useBrowserSelector((state) =>
    selectSettingsAwaitingRestart(state).includes(setting),
  );
  if (!awaiting) return children;
  return (
    <>
      {children}{" "}
      <Link
        href={settingsHash("engine")}
        data-testid="settings-restart-link"
        sx={{ fontWeight: 700, textUnderlineOffset: 3, whiteSpace: "nowrap" }}
      >
        Restart the engine to apply
      </Link>
    </>
  );
}

function AwaitingRestartBadge({ setting }: { setting: RestartSetting }) {
  const awaiting = useBrowserSelector((state) =>
    selectSettingsAwaitingRestart(state).includes(setting),
  );
  if (!awaiting) return null;
  return <SettingBadge tone="warning">Restart to apply</SettingBadge>;
}

function ResetButton({
  setting,
  control,
}: {
  setting: ResettableSetting;
  control: RefObject<{ focus(): void } | null>;
}) {
  const dispatch = useAppDispatch();
  const isDefault = useBrowserSelector((state) =>
    selectSettingIsDefault(state, setting),
  );
  return (
    <ReasonButton
      size="small"
      color="inherit"
      disabledReason={isDefault ? "Already the default" : null}
      tooltip="Restores the default of this setting"
      aria-label={`Reset ${SETTING_NAMES[setting]}`}
      data-testid={`settings-reset-${setting}`}
      onClick={() => {
        dispatch(settingReset(setting));
        control.current?.focus();
      }}
      sx={{ color: "text.secondary" }}
    >
      Reset
    </ReasonButton>
  );
}

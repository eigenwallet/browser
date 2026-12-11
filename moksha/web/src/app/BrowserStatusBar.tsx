import { Box, ButtonBase } from "@mui/material";
import {
  AccountBalanceWalletOutlined,
  ArrowCircleUpOutlined,
} from "@mui/icons-material";
import type { ReactNode } from "react";
import { type EngineState } from "@/engine-client/useEngine";
import { useBrowserSelector } from "@/state/store";
import { selectEndpoints } from "@/state/browserSettingsSlice";
import { selectSyncSummary } from "@/state/walletSyncSlice";
import { selectNoSwapStarted } from "@/state/historySlice";
import { selectNewerRelease } from "@/state/releaseSlice";
import { useEndpointProbes } from "@/features/settings/useEndpointProbes";
import { endpointReachability } from "@/shared/lib/endpoints";
import { routeHash, settingsHash } from "./routes";
import { INSET_FOCUS } from "@/shared/ui/lines";
import { VISUALLY_HIDDEN } from "@/shared/ui/visuallyHidden";
import OpenSwapsNotice from "@/features/swap/OpenSwapsNotice";
import { useOpenSwaps } from "@/features/swap/useOpenSwaps";
import { syncStatus } from "@/features/diagnostics/diagnosticsSyncViews";
import {
  ToneDot,
  type Tone,
} from "@/features/diagnostics/diagnosticsCommonViews";

const NARROW_BAR = "@container (max-width: 599.95px)";

const ITEM_SX = {
  flex: "none",
  height: "100%",
  px: 1.25,
  gap: 0.75,
  fontSize: 13,
  color: "text.primary",
  whiteSpace: "nowrap",
  "&:hover": { bgcolor: "action.hover" },
  "&.Mui-disabled": { color: "text.secondary" },
  [NARROW_BAR]: { px: 0.75 },
} as const;

export const STATUS_BAR_SX = {
  flex: "none",
  height: 34,
  borderTop: "1px solid",
  borderColor: "divider",
  bgcolor: "background.paper",
} as const;

export default function BrowserStatusBar({
  engine,
  walletScreensEnabled,
  balance,
}: {
  engine: EngineState;
  walletScreensEnabled: boolean;
  balance: ReactNode;
}) {
  const { esploraUrl, moneroNode } = useBrowserSelector(selectEndpoints);
  const bitcoin = endpointReachability(
    "esplora",
    esploraUrl,
    useEndpointProbes("esplora", esploraUrl),
  );
  const monero = endpointReachability(
    "monero-node",
    moneroNode,
    useEndpointProbes("monero-node", moneroNode),
  );
  const sync = syncStatus(
    useBrowserSelector(selectSyncSummary),
    useBrowserSelector(selectNoSwapStarted),
  );
  const openSwaps = useOpenSwaps();
  const engineDead = engine.lifecycle.phase === "dead";
  const syncName = sync.tone === "success" ? "State" : "Sync";

  return (
    <Box
      component="footer"
      data-testid="app-status-bar"
      sx={{
        ...STATUS_BAR_SX,
        containerType: "inline-size",
        display: "flex",
        alignItems: "center",
        overflowX: "auto",
        overflowY: "hidden",
        scrollbarWidth: "none",
      }}
    >
      <ButtonBase
        data-testid="app-wallet-open"
        className={INSET_FOCUS}
        component="a"
        href={walletScreensEnabled ? routeHash({ page: "wallet" }) : undefined}
        disabled={!walletScreensEnabled}
        sx={[ITEM_SX, { pl: 1.5 }]}
      >
        <AccountBalanceWalletOutlined
          sx={{
            fontSize: 18,
            [NARROW_BAR]: { display: openSwaps.length > 0 ? "none" : undefined },
          }}
        />
        <span style={VISUALLY_HIDDEN}>Wallet: </span>
        <Box component="span" sx={{ fontWeight: 700 }}>
          {walletScreensEnabled ? balance : "No wallet"}
        </Box>
      </ButtonBase>
      <OpenSwapsNotice
        openSwaps={openSwaps}
        sx={ITEM_SX}
        compact={NARROW_BAR}
      />
      <UpdateLink />
      <Box sx={{ flex: 1 }} />
      <StatusLink
        testId="app-status-bitcoin"
        href={settingsHash("bitcoin")}
        tone={reachabilityTone(bitcoin)}
        label={reachabilityLabel("Bitcoin", bitcoin)}
        title={`Bitcoin ${bitcoin.reachable}/${bitcoin.total}`}
        summary={` ${bitcoin.reachable}/${bitcoin.total}`}
      >
        Bitcoin
      </StatusLink>
      <StatusLink
        testId="app-status-monero"
        href={settingsHash("monero")}
        tone={reachabilityTone(monero)}
        label={reachabilityLabel("Monero", monero)}
        title={`Monero ${monero.reachable}/${monero.total}`}
        summary={` ${monero.reachable}/${monero.total}`}
      >
        Monero
      </StatusLink>
      <StatusLink
        testId="app-status-sync"
        href={settingsHash("sync")}
        tone={sync.tone}
        label={`${syncName} ${sync.summary}`}
        summary={
          <Box component="span" sx={{ color: "text.secondary" }}>
            {sync.summary}
          </Box>
        }
      >
        {syncName}
      </StatusLink>
      <StatusLink
        testId="app-status-engine"
        href={settingsHash("engine")}
        tone={engineDead ? "error" : "success"}
        label={engineDead ? "Engine stopped" : "Engine running"}
      >
        Engine
      </StatusLink>
    </Box>
  );
}

function UpdateLink() {
  const version = useBrowserSelector(selectNewerRelease);
  const websiteUrl = import.meta.env.VITE_WEBSITE_URL;
  if (version === null || typeof websiteUrl !== "string") return null;
  return (
    <ButtonBase
      data-testid="app-status-update"
      href={websiteUrl}
      target="_blank"
      rel="noopener"
      title={`Eigenwallet ${version} is available`}
      className={INSET_FOCUS}
      sx={ITEM_SX}
    >
      <ArrowCircleUpOutlined sx={{ fontSize: 18, color: "info.main" }} />
      <Box component="span" sx={{ [NARROW_BAR]: VISUALLY_HIDDEN }}>
        Update available
      </Box>
    </ButtonBase>
  );
}

function StatusLink({
  testId,
  href,
  tone,
  label,
  title = label,
  summary,
  children,
}: {
  testId: string;
  href: string;
  tone: Tone;
  label?: string;
  title?: string;
  summary?: ReactNode;
  children: ReactNode;
}) {
  return (
    <ButtonBase
      data-testid={testId}
      href={href}
      aria-label={label}
      title={title}
      className={INSET_FOCUS}
      sx={ITEM_SX}
    >
      <ToneDot tone={tone} />
      {children}
      {summary !== undefined && (
        <Box component="span" sx={{ [NARROW_BAR]: { display: "none" } }}>
          {summary}
        </Box>
      )}
    </ButtonBase>
  );
}

function reachabilityLabel(
  name: string,
  { reachable, total }: ReturnType<typeof endpointReachability>,
): string {
  if (total === 0) return `${name}: no nodes`;
  return `${name}: ${reachable} of ${total} nodes reachable`;
}

function reachabilityTone({
  reachable,
  total,
  checking,
}: ReturnType<typeof endpointReachability>): Tone {
  if (total === 0) return "disabled";
  if (reachable === total) return "success";
  if (reachable > 0) return "warning";
  return checking ? "disabled" : "error";
}

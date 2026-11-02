import { Box, Paper, Typography } from "@mui/material";
import { SatsAmount } from "gui-shared/components";
import {
  type EndpointKind,
  type EndpointProbe,
  endpointReachability,
} from "./endpoints";
import { selectEndpoints } from "./browserTakerSlice";
import { PAGE_MAX_WIDTH } from "./BrowserAppShell";
import { useEndpointProbes } from "./useEndpointProbes";
import {
  AccountBalanceWalletOutlined,
  ChevronRight,
  SettingsOutlined,
} from "@mui/icons-material";
import { useSyncExternalStore, type ReactNode } from "react";
import { selectSwapCardIds } from "./browserSwapsSlice";
import { selectVisibleResumableSwaps } from "./makerOffer";
import { useBrowserSelector } from "./store";
import {
  subscribeWebsiteControl,
  websiteControlSnapshot,
} from "./websiteControl";
import {
  subscribeWebsiteStart,
  websiteStartSnapshot,
} from "./websiteStart";

export default function ExtensionHome({
  swaps,
  setup,
  balance,
}: {
  swaps: ReactNode;
  setup: ReactNode;
  balance: ReactNode;
}) {
  const review = useSyncExternalStore(
    subscribeWebsiteControl,
    websiteControlSnapshot,
    websiteControlSnapshot,
  );
  const deposit = useSyncExternalStore(
    subscribeWebsiteStart,
    websiteStartSnapshot,
    websiteStartSnapshot,
  );
  const promptActive = useBrowserSelector(
    (state) =>
      state.browserTaker.wallet === null ||
      state.browserTaker.walletSetup !== null ||
      state.browserTaker.walletSetupInProgress ||
      state.browserTaker.died !== null ||
      state.browserSwaps.backupReminderVisible ||
      Object.values(state.browserSwaps.startFlows).some(
        (flow) => flow.request.step.type !== "Run",
      ) ||
      Object.values(state.rpc.state.approvalRequests).some(
        (approval) => approval.request_status.state === "Pending",
      ),
  );
  const hasSwaps = useBrowserSelector(
    (state) => selectSwapCardIds(state.browserSwaps).length > 0,
  );
  const resumable = useBrowserSelector(selectVisibleResumableSwaps);
  return (
    <Box
      data-testid="extension-home"
      sx={{
        maxWidth: 1080,
        width: "100%",
        mx: "auto",
        display: "grid",
        gap: 3,
      }}
    >
      {setup}
      {swaps}
      {!promptActive &&
        review === null &&
        deposit === null &&
        !hasSwaps &&
        resumable.length === 0 && <ExtensionDashboard balance={balance} />}
    </Box>
  );
}

const panel = {
  borderRadius: 6,
  border: "1px solid",
  borderColor: "divider",
  background: "linear-gradient(165deg, rgba(255,255,255,.025), transparent)",
  boxShadow: "inset 0 1px 0 rgba(255,255,255,.03)",
};

function ExtensionDashboard({ balance }: { balance: ReactNode }) {
  const bitcoin = useBrowserSelector((state) => state.browserTaker.bitcoin);
  const address = useBrowserSelector(
    (state) => state.browserTaker.wallet?.address,
  );
  const { esploraUrl, moneroNode } = useBrowserSelector(selectEndpoints);
  const esploraProbes = useEndpointProbes("esplora", esploraUrl);
  const moneroProbes = useEndpointProbes("monero-node", moneroNode);

  return (
    <Box
      data-testid="extension-dashboard"
      sx={{
        width: "100%",
        maxWidth: PAGE_MAX_WIDTH,
        mx: "auto",
        display: "grid",
        gridTemplateColumns: {
          xs: "minmax(0, 1fr)",
          sm: "minmax(0, 2fr) minmax(0, 1fr)",
        },
        gap: 2,
      }}
    >
      <QuickAction
        href="#wallet"
        title="Bitcoin wallet"
        icon={<AccountBalanceWalletOutlined />}
        action="Open wallet"
        details={[
          {
            label: "Confirmed",
            value:
              bitcoin == null ? (
                "—"
              ) : (
                <SatsAmount amount={bitcoin.confirmed_sats} />
              ),
          },
          {
            label: "Pending",
            value:
              bitcoin == null ? (
                "—"
              ) : (
                <SatsAmount amount={bitcoin.pending_sats} />
              ),
          },
          {
            label: "Address",
            value: address == null ? "—" : shortenAddress(address),
          },
        ]}
      >
        {balance}
      </QuickAction>
      <QuickAction
        href="#settings"
        title="Settings"
        icon={<SettingsOutlined />}
        action="Open settings"
        details={[
          reachableDetail("Monero", "monero-node", moneroNode, moneroProbes),
          reachableDetail(
            "Bitcoin Esplora Nodes",
            "esplora",
            esploraUrl,
            esploraProbes,
          ),
        ]}
      />
    </Box>
  );
}

function shortenAddress(address: string): string {
  return address.length <= 20
    ? address
    : `${address.slice(0, 10)}…${address.slice(-8)}`;
}

function reachableDetail(
  label: string,
  kind: EndpointKind,
  value: string,
  probes: Record<string, EndpointProbe>,
) {
  const { reachable, total, checking } = endpointReachability(
    kind,
    value,
    probes,
  );
  return {
    label,
    value: `${reachable} of ${total} reachable${checking ? "…" : ""}`,
    color: !checking && reachable === total ? "success.main" : undefined,
  };
}

function QuickAction({
  href,
  title,
  icon,
  action,
  details,
  children,
}: {
  href: string;
  title: string;
  icon: ReactNode;
  action: string;
  details: { label: string; value: ReactNode; color?: string }[];
  children?: ReactNode;
}) {
  return (
    <Paper
      component="a"
      href={href}
      variant="outlined"
      sx={{
        ...panel,
        p: 2.5,
        minWidth: 0,
        color: "text.primary",
        textDecoration: "none",
        display: "grid",
        gridTemplateColumns: "32px minmax(0, 1fr) auto",
        alignItems: "center",
        gap: 1,
        "&:hover": { borderColor: "text.secondary" },
        "&:focus-visible": {
          outline: "2px solid",
          outlineColor: "primary.main",
          outlineOffset: 3,
        },
      }}
    >
      <Box
        sx={{
          width: 32,
          height: 32,
          display: "grid",
          placeItems: "center",
          color: children ? "primary.main" : "text.secondary",
          border: "1px solid",
          borderColor: "divider",
          borderRadius: 3,
        }}
      >
        {icon}
      </Box>
      <Typography component="h2" variant="h6" fontWeight={700}>
        {title}
      </Typography>
      {children && (
        <Box
          sx={{
            justifySelf: "end",
            fontSize: 26,
            fontWeight: 700,
            lineHeight: 1.25,
          }}
        >
          {children}
        </Box>
      )}
      <Box
        sx={{
          gridColumn: "1 / -1",
          display: "grid",
          my: 0.5,
          px: 1.75,
          py: 0.5,
          fontSize: 14,
          borderRadius: 3,
          bgcolor: "action.hover",
        }}
      >
        {details.map(({ label, value, color }) => (
          <Box
            key={label}
            sx={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              columnGap: 1,
              minWidth: 0,
              py: 1,
              "& + &": { borderTop: "1px solid rgba(127, 127, 127, 0.25)" },
            }}
          >
            <Box component="span" sx={{ color: "text.secondary" }}>
              {label}
            </Box>
            <Box component="span" sx={{ color }}>
              {value}
            </Box>
          </Box>
        ))}
      </Box>
      <Box sx={{ gridColumn: "1 / -1", alignSelf: "end" }}>
        <Box
          component="span"
          sx={{
            display: "inline-flex",
            alignItems: "center",
            gap: 1,
            bgcolor: "action.selected",
            borderRadius: 2,
            px: 2,
            minHeight: 36,
            whiteSpace: "nowrap",
            fontWeight: 500,
          }}
        >
          {action}
          <ChevronRight fontSize="small" />
        </Box>
      </Box>
    </Paper>
  );
}

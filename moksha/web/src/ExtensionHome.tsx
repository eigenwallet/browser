import { SWAP_FLOW_MAX_WIDTH } from "./SwapFlowCard";
import { Box, Paper, Typography } from "@mui/material";
import {
  AccountBalanceWalletOutlined,
  ChevronRight,
  SettingsOutlined,
} from "@mui/icons-material";
import { WalletOperationKind } from "gui-shared/models";
import { useSyncExternalStore, type ReactNode } from "react";
import { selectSwapCardIds } from "./browserSwapsSlice";
import { selectVisibleResumableSwaps } from "./makerOffer";
import useModalDialogOpen from "./useModalDialogOpen";
import { useBrowserSelector } from "./store";
import {
  subscribeWebsiteControl,
  websiteControlSnapshot,
} from "./websiteControl";

export default function ExtensionHome({
  swaps,
  setup,
  balance,
}: {
  swaps: ReactNode;
  setup: ReactNode;
  balance: ReactNode;
}) {
  const modalOpen = useModalDialogOpen(
    '[role="dialog"][aria-modal="true"]:not([data-dialog-purpose="details"] [role="dialog"])',
  );
  const review = useSyncExternalStore(
    subscribeWebsiteControl,
    websiteControlSnapshot,
    websiteControlSnapshot,
  );
  const promptActive = useBrowserSelector(
    (state) =>
      state.browserTaker.wallet === null ||
      state.browserTaker.walletSetup !== null ||
      state.browserTaker.walletSetupInProgress ||
      state.browserTaker.activeWalletOperation === WalletOperationKind.Setup ||
      state.browserTaker.died !== null ||
      state.browserSwaps.backupReminderVisible ||
      state.browserTaker.captchaChallenges.length > 0 ||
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
        !modalOpen &&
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
  return (
    <Box
      data-testid="extension-dashboard"
      sx={{
        width: "100%",
        maxWidth: SWAP_FLOW_MAX_WIDTH,
        mx: "auto",
        display: "grid",
        gridTemplateColumns: {
          xs: "minmax(0, 1fr)",
          sm: "repeat(2, minmax(0, 1fr))",
        },
        gap: 2,
      }}
    >
      <QuickAction
        href="#wallet"
        title="Wallet"
        icon={<AccountBalanceWalletOutlined />}
        action="Open wallet"
      >
        {balance}
      </QuickAction>
      <QuickAction
        href="#settings"
        title="Settings"
        icon={<SettingsOutlined />}
        action="Open settings"
      />
    </Box>
  );
}

function QuickAction({
  href,
  title,
  icon,
  action,
  children,
}: {
  href: string;
  title: string;
  icon: ReactNode;
  action: string;
  children?: ReactNode;
}) {
  return (
    <Paper
      component="a"
      href={href}
      variant="outlined"
      sx={{
        ...panel,
        p: 2,
        minWidth: 0,
        color: "text.primary",
        textDecoration: "none",
        display: "grid",
        gridTemplateColumns: "32px minmax(0, 1fr)",
        alignItems: "center",
        gap: 1,
        "&:hover": { borderColor: "text.secondary", bgcolor: "action.hover" },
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
          color: title === "Wallet" ? "primary.main" : "text.secondary",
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
            gridColumn: "1 / -1",
            fontSize: 26,
            fontWeight: 700,
            lineHeight: 1.25,
          }}
        >
          {children}
        </Box>
      )}
      <Box sx={{ gridColumn: "1 / -1", alignSelf: "end" }}>
        <Box
          component="span"
          sx={{
            display: "inline-flex",
            alignItems: "center",
            gap: 1,
            border: "1px solid",
            borderColor: "divider",
            borderRadius: 2.5,
            px: 2,
            minHeight: 36,
            fontWeight: 600,
          }}
        >
          {action}
          <ChevronRight fontSize="small" />
        </Box>
      </Box>
    </Paper>
  );
}

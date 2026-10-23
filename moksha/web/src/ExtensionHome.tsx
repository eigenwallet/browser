import {
  Alert,
  Box,
  Button,
  IconButton,
  Paper,
  Popover,
  Tooltip,
  Typography,
} from "@mui/material";
import {
  AccountBalanceWalletOutlined,
  ArrowOutward,
  ChevronRight,
  HelpOutline,
  SettingsOutlined,
  SwapHoriz,
} from "@mui/icons-material";
import { WalletOperationKind } from "gui-shared/models";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { selectSwapCardIds } from "./browserSwapsSlice";
import useModalDialogOpen from "./useModalDialogOpen";
import { useBrowserSelector } from "./store";
import useExtensionSite from "./useExtensionSite";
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
      state.browserTaker.walletSetupComplete ||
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
      {!promptActive && review === null && !modalOpen && !hasSwaps && (
        <ExtensionDashboard balance={balance} />
      )}
      {setup}
      {swaps}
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
  const site = useExtensionSite();
  const [help, setHelp] = useState<HTMLElement | null>(null);
  return (
    <Box
      data-testid="extension-dashboard"
      sx={{
        display: "grid",
        gridTemplateColumns: {
          xs: "minmax(0, 1fr)",
          md: "minmax(0, 1.65fr) minmax(0, 1fr)",
        },
        gap: 2.5,
      }}
    >
      <Paper
        variant="outlined"
        sx={{
          ...panel,
          minHeight: { xs: 340, md: 540 },
          p: { xs: 3, md: 5 },
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          backgroundImage:
            "radial-gradient(ellipse at top left, rgba(240,98,42,.12), transparent 65%)",
        }}
      >
        <Box
          sx={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-start",
            justifyContent: "center",
            py: 3,
          }}
        >
          <Box
            sx={{
              width: 48,
              height: 48,
              display: "grid",
              placeItems: "center",
              border: "1px solid",
              borderColor: "primary.main",
              borderRadius: 3,
              color: "primary.main",
              mb: 2.5,
            }}
          >
            <SwapHoriz />
          </Box>
          <Typography
            component="h1"
            sx={{
              fontSize: { xs: 32, md: 42 },
              fontWeight: 750,
              lineHeight: 1.15,
              letterSpacing: "-.035em",
            }}
          >
            {site.connection ? "Ready to swap" : "Start a swap"}
          </Typography>
          <Typography
            color="text.secondary"
            sx={{ mt: 1.5, mb: 3, fontSize: 18 }}
          >
            {site.connection
              ? "Choose an offer on the site to start your swap."
              : "Open your swap site and choose an offer."}
          </Typography>
          <Button
            variant="contained"
            endIcon={<ArrowOutward />}
            disabled={site.opening}
            onClick={() => void site.open()}
            sx={{
              minHeight: 56,
              px: 3,
              borderRadius: 3,
              fontSize: 16,
              bgcolor: "text.primary",
              color: "background.default",
              "&:hover": { bgcolor: "text.secondary" },
            }}
          >
            {site.opening
              ? "Opening site…"
              : site.connection
                ? "Return to swap site"
                : "Start new swap"}
          </Button>
          {site.error !== null && (
            <Alert
              severity="error"
              sx={{ mt: 2 }}
              action={
                <Button href="#settings" color="inherit">
                  Settings
                </Button>
              }
            >
              {site.error}
            </Alert>
          )}
        </Box>
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            gap: 1.5,
            borderTop: "1px solid",
            borderColor: "divider",
            pt: 2.5,
            mt: 2,
          }}
        >
          <Box
            aria-hidden
            sx={{
              width: 8,
              height: 8,
              flexShrink: 0,
              borderRadius: "50%",
              bgcolor: site.connection ? "success.main" : "text.disabled",
            }}
          />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography variant="body2" color="text.secondary">
              {site.connection ? "Connected site" : "Swap site"}
            </Typography>
            <Typography fontWeight={600} sx={{ overflowWrap: "anywhere" }}>
              {new URL(site.origin).host}
            </Typography>
          </Box>
          <Tooltip title="How the extension works">
            <IconButton
              aria-label="How the extension works"
              onClick={(event) => setHelp(event.currentTarget)}
            >
              <HelpOutline fontSize="small" />
            </IconButton>
          </Tooltip>
        </Box>
      </Paper>
      <Box
        sx={{
          display: "grid",
          gap: 2.5,
          gridTemplateColumns: {
            xs: "minmax(0, 1fr)",
            sm: "repeat(2, minmax(0, 1fr))",
            md: "minmax(0, 1fr)",
          },
          gridTemplateRows: { md: "1fr 1fr" },
        }}
      >
        <QuickAction
          href="#wallet"
          title="Wallet"
          icon={<AccountBalanceWalletOutlined />}
          description="Balance and receive address"
          action="Open wallet"
        >
          {balance}
        </QuickAction>
        <QuickAction
          href="#settings"
          title="Settings"
          icon={<SettingsOutlined />}
          description="Swap sites, preferences and network"
          action="Open settings"
        />
      </Box>
      <Popover
        open={help !== null}
        anchorEl={help}
        onClose={() => setHelp(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        <Box sx={{ p: 2.5, maxWidth: 340, display: "grid", gap: 1 }}>
          <Typography fontWeight={700}>
            Your wallet, connected to swap sites
          </Typography>
          <Typography color="text.secondary">
            Swaps run inside the extension. You review and confirm them here.
            Keep this wallet tab open until your swap finishes. Your keys stay
            in the extension.
          </Typography>
        </Box>
      </Popover>
    </Box>
  );
}

function QuickAction({
  href,
  title,
  icon,
  description,
  action,
  children,
}: {
  href: string;
  title: string;
  icon: ReactNode;
  description: string;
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
        p: 3.5,
        minWidth: 0,
        minHeight: 210,
        color: "text.primary",
        textDecoration: "none",
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-start",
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
          width: 44,
          height: 44,
          display: "grid",
          placeItems: "center",
          color: title === "Wallet" ? "primary.main" : "text.secondary",
          border: "1px solid",
          borderColor: "divider",
          borderRadius: 3,
          mb: 1,
        }}
      >
        {icon}
      </Box>
      <Typography component="h2" variant="h6" fontWeight={700}>
        {title}
      </Typography>
      {children && (
        <Box sx={{ fontSize: 30, fontWeight: 700, lineHeight: 1.25 }}>
          {children}
        </Box>
      )}
      <Typography color="text.secondary">{description}</Typography>
      <Box sx={{ mt: "auto", pt: 2 }}>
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
            minHeight: 44,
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

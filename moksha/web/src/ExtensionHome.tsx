import {
  Box,
  IconButton,
  Paper,
  Popover,
  Tooltip,
  Typography,
} from "@mui/material";
import { WalletOperationKind } from "gui-shared/models";
import { HelpOutline } from "@mui/icons-material";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import ConnectedSites from "./ConnectedSites";
import useModalDialogOpen from "./useModalDialogOpen";
import { useBrowserSelector } from "./store";
import walletPicture from "./assets/eigen-orangefren-hug-rounded.svg";
import RequestActivity from "./RequestActivity";
import {
  subscribeWebsiteControl,
  websiteControlSnapshot,
} from "./websiteControl";

export default function ExtensionHome({
  swaps,
  setup,
}: {
  swaps: ReactNode;
  setup: ReactNode;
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
  return (
    <Box
      data-testid="extension-home"
      sx={{
        containerType: "inline-size",
        containerName: "extension-home",
        maxWidth: 920,
        width: "100%",
        mx: "auto",
        display: "grid",
        gap: 4,
        py: 2,
      }}
    >
      {!promptActive && review === null && !modalOpen && <ExtensionDiagram />}
      {setup}
      {swaps}
    </Box>
  );
}

function ExtensionDiagram() {
  const [help, setHelp] = useState<HTMLElement | null>(null);
  return (
    <Box
      data-testid="extension-diagram"
      role="group"
      aria-label="Connected swap sites communicate with the browser extension"
      sx={{
        display: "flex",
        alignItems: "stretch",
        justifyContent: "center",
        gap: 0,
        py: 3,
        "@container extension-home (max-width: 640px)": {
          flexDirection: "column-reverse",
          alignItems: "center",
        },
      }}
    >
      <Box sx={{ width: 320, maxWidth: "100%", minWidth: 0 }}>
        <ConnectedSites compact />
      </Box>
      <RequestActivity />
      <Paper
        variant="outlined"
        sx={{
          flexShrink: 0,
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          alignItems: "center",
          p: 3,
          textAlign: "center",
          borderColor: "primary.main",
          borderRadius: 4,
          background:
            "linear-gradient(145deg, rgba(255,155,65,.09), transparent)",
        }}
      >
        <Box
          component="img"
          src={walletPicture}
          alt=""
          sx={{ width: 110, height: "auto", mb: 1 }}
        />
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 0.5,
          }}
        >
          <Typography fontWeight={700}>Browser Extension</Typography>
          <Tooltip title="How the extension works">
            <IconButton
              size="small"
              aria-label="How the extension works"
              onClick={(event) => setHelp(event.currentTarget)}
            >
              <HelpOutline sx={{ fontSize: 17 }} />
            </IconButton>
          </Tooltip>
        </Box>
      </Paper>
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
          <Typography variant="body2" color="text.secondary">
            Swaps run inside the extension. Swap sites request swaps and show
            their progress. You review and confirm them here. Keep this wallet
            tab open until your swap finishes. Your keys stay in the extension.
          </Typography>
        </Box>
      </Popover>
    </Box>
  );
}

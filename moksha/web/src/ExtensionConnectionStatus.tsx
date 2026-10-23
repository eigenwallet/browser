import { Box, Paper, Tooltip, Typography } from "@mui/material";
import { ExtensionOutlined } from "@mui/icons-material";
import { WalletOperationKind } from "gui-shared/models";
import { useBrowserSelector } from "./store";
import useExtensionSite from "./useExtensionSite";
import RequestActivity from "./RequestActivity";

export default function ExtensionConnectionStatus() {
  const ready = useBrowserSelector(
    (state) =>
      state.browserTaker.wallet !== null &&
      state.browserTaker.walletSetup === null &&
      !state.browserTaker.walletSetupInProgress &&
      !state.browserTaker.walletSetupComplete &&
      state.browserTaker.activeWalletOperation !== WalletOperationKind.Setup &&
      state.browserTaker.died === null,
  );
  const { origin, connection, count } = useExtensionSite();
  if (!ready) return null;
  return (
    <Box
      sx={{
        display: "flex",
        justifyContent: "center",
        flexShrink: 0,
        position: "relative",
        zIndex: 1,
      }}
    >
      <Paper
        variant="outlined"
        data-testid="extension-connection-notch"
        role="status"
        sx={{
          height: 44,
          maxWidth: "calc(100% - 32px)",
          px: 2,
          display: "flex",
          alignItems: "center",
          gap: 1.25,
          borderTop: 0,
          borderRadius: "0 0 18px 18px",
          bgcolor: "background.paper",
          boxShadow:
            "inset 0 -1px 0 rgba(255,255,255,.06), 0 8px 16px -10px rgba(0,0,0,.8)",
        }}
      >
        <Tooltip title="Swaps run inside this extension. Your keys stay here.">
          <ExtensionOutlined
            aria-label="Browser Extension"
            sx={{ color: "primary.main", fontSize: 20 }}
          />
        </Tooltip>
        <RequestActivity />
        <Box
          aria-hidden
          sx={{
            width: 8,
            height: 8,
            flexShrink: 0,
            borderRadius: "50%",
            bgcolor: connection ? "success.main" : "text.disabled",
          }}
        />
        <Typography
          noWrap
          sx={{ fontSize: 14, fontWeight: 600, minWidth: 0 }}
          title={connection ? origin : undefined}
        >
          {connection ? new URL(origin).host : "No site connected"}
        </Typography>
        {count > 1 && (
          <Typography variant="caption" color="text.secondary">
            +{count - 1}
          </Typography>
        )}
      </Paper>
    </Box>
  );
}

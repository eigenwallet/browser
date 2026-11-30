import { useState } from "react";
import { selectWebsiteReview } from "@/state/websitesSlice";
import useModalDialogOpen from "@/shared/lib/useModalDialogOpen";
import {
  Alert,
  Box,
  Button,
  IconButton,
  Paper,
  Popover,
  Skeleton,
  Tooltip,
  Typography,
} from "@mui/material";
import {
  ArrowOutward,
  ExtensionOutlined,
  HelpOutline,
} from "@mui/icons-material";
import { WalletOperationKind } from "gui-shared/models";
import { useBrowserSelector } from "@/state/store";
import { selectBackupReminderVisible } from "@/state/swapCardsSlice";
import { selectPreRunStartFlow } from "@/state/swapsSlice";
import { selectCaptchaDialogOpen } from "@/features/captcha/captchaAside";
import useExtensionSite from "@/extension/sites/useExtensionSite";
import RequestActivity from "./RequestActivity";
import ExtensionSetupChecklist from "./ExtensionSetupChecklist";
import {
  selectWallet,
  selectWalletSetup,
  selectWalletSetupInProgress,
  selectActiveWalletOperation,
} from "@/state/walletSlice";
import { selectEngineLifecycle } from "@/state/engineSlice";

export default function ExtensionConnectionStatus() {
  const ready = useBrowserSelector(
    (state) =>
      selectWallet(state) !== null &&
      selectWalletSetup(state) === null &&
      !selectWalletSetupInProgress(state) &&
      selectActiveWalletOperation(state) !== WalletOperationKind.Setup &&
      selectEngineLifecycle(state).phase !== "dead",
  );
  const review = useBrowserSelector(selectWebsiteReview);
  const modalOpen = useModalDialogOpen(
    '[role="dialog"][aria-modal="true"]:not([data-dialog-purpose="details"] [role="dialog"])',
  );
  const prompting = useBrowserSelector(
    (state) =>
      selectCaptchaDialogOpen(state) ||
      selectBackupReminderVisible(state) ||
      selectPreRunStartFlow(state) !== null ||
      Object.values(state.rpc.state.approvalRequests).some(
        (approval) => approval.request_status.state === "Pending",
      ),
  );
  const { origin, connection, count, opening, error, open } =
    useExtensionSite();
  return (
    <Box
      sx={{
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) auto minmax(0, 1fr)",
        alignItems: "start",
        columnGap: 1.5,
        rowGap: 1,
        px: {
          xs: 2,
          sm: "max(24px, calc((100% - 1080px) / 2))",
          lg: "max(32px, calc((100% - 1080px) / 2))",
        },
        flexShrink: 0,
        position: "relative",
        zIndex: 1,
        height: { xs: "auto", sm: error === null ? 0 : "auto" },
        pointerEvents: "none",
        "& > *": { pointerEvents: "auto" },
      }}
    >
      <Paper
        variant="outlined"
        data-testid="extension-connection-notch"
        sx={{
          gridColumn: 2,
          minHeight: 44,
          width: "max-content",
          flexWrap: "wrap",
          justifyContent: "center",
          py: 0.5,
          maxWidth: "100%",
          minWidth: 0,
          flex: "0 1 auto",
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
        {!ready ? (
          <ConnectionSkeleton />
        ) : (
          <>
            <Box
              data-testid="extension-connection-details"
              sx={{
                display: "flex",
                alignItems: "center",
                gap: 1.25,
                flex: "0 1 auto",
                justifyContent: "center",
                minWidth: 0,
                minHeight: 36,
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
              {!prompting && review === null && !modalOpen && (
                <ConnectionHelp />
              )}
            </Box>
            {!prompting && review === null && !modalOpen && (
              <Button
                data-testid="extension-start-new-swap"
                variant="contained"
                disabled={opening}
                onClick={() => void open()}
                endIcon={<ArrowOutward />}
                sx={{
                  flex: "0 0 auto",
                  minHeight: 36,
                  whiteSpace: "nowrap",
                  bgcolor: "text.primary",
                  color: "background.default",
                  "&:hover": { bgcolor: "text.secondary" },
                }}
              >
                {opening ? "Opening site…" : "Start new swap"}
              </Button>
            )}
          </>
        )}
      </Paper>
      {ready && !prompting && review === null && !modalOpen && (
        <Box
          sx={{
            gridColumn: { xs: 2, sm: 3 },
            gridRow: { xs: 2, sm: 1 },
            justifySelf: { xs: "center", sm: "end" },
            alignSelf: "start",
            "&:empty": { display: "none" },
          }}
        >
          <ExtensionSetupChecklist />
        </Box>
      )}
      {error !== null && (
        <Alert severity="error" sx={{ gridColumn: "1 / -1" }}>
          {error}
        </Alert>
      )}
    </Box>
  );
}

function ConnectionSkeleton() {
  return (
    <Box
      data-testid="extension-connection-skeleton"
      aria-busy
      sx={{ display: "flex", alignItems: "center", gap: 1.25, minHeight: 36 }}
    >
      <Skeleton variant="circular" width={20} height={20} />
      <Skeleton variant="circular" width={8} height={8} />
      <Skeleton variant="text" width={140} sx={{ fontSize: 14 }} />
      <Skeleton variant="rounded" width={130} height={36} />
    </Box>
  );
}

function ConnectionHelp() {
  const [help, setHelp] = useState<HTMLElement | null>(null);
  return (
    <>
      <Tooltip title="How the extension works">
        <IconButton
          size="small"
          aria-label="How the extension works"
          onClick={(event) => setHelp(event.currentTarget)}
        >
          <HelpOutline fontSize="small" />
        </IconButton>
      </Tooltip>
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
            Swaps keep running with this tab closed while Firefox is open, and
            the extension brings this tab back when it needs you. Your keys stay
            in the extension.
          </Typography>
        </Box>
      </Popover>
    </>
  );
}

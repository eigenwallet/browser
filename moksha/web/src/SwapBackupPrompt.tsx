import {
  CheckCircleOutline,
  Close,
  DownloadOutlined,
} from "@mui/icons-material";
import { Box, IconButton, Paper, Typography } from "@mui/material";
import { PromiseInvokeButton } from "gui-shared/components";

export default function SwapBackupPrompt({
  onDownload,
  onClose,
}: {
  onDownload: () => Promise<void>;
  onClose: () => void;
}) {
  return (
    <Paper
      role="region"
      aria-label="Swap backup reminder"
      data-testid="swap-backup-prompt"
      elevation={0}
      sx={{
        position: "fixed",
        left: { xs: 16, sm: 24 },
        bottom: { xs: 16, sm: 24 },
        width: { xs: "calc(100% - 32px)", sm: 360 },
        maxWidth: 400,
        zIndex: (theme) => theme.zIndex.snackbar,
        p: 3,
        borderRadius: 4,
        boxShadow: "0 8px 40px rgba(0, 0, 0, 0.24)",
      }}
    >
      <IconButton
        aria-label="Dismiss backup reminder"
        onClick={onClose}
        size="small"
        sx={{ position: "absolute", top: 12, right: 12 }}
      >
        <Close fontSize="small" />
      </IconButton>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, pr: 3 }}>
        <CheckCircleOutline color="success" />
        <Typography
          component="h2"
          variant="h6"
          fontWeight={700}
          aria-live="polite"
        >
          Swap started!
        </Typography>
      </Box>
      <Typography sx={{ mt: 1, mb: 2 }} color="text.secondary">
        Back up your swap data now.
      </Typography>
      <PromiseInvokeButton
        variant="contained"
        color="success"
        size="large"
        fullWidth
        contextRequirement={false}
        onInvoke={onDownload}
        startIcon={<DownloadOutlined />}
        data-testid="swap-backup-download"
        sx={{ textTransform: "none" }}
      >
        Download backup
      </PromiseInvokeButton>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ display: "block", mt: 1.5 }}
      >
        Includes your seed. Keep this ZIP private.
      </Typography>
    </Paper>
  );
}

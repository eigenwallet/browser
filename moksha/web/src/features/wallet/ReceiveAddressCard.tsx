import CheckIcon from "@mui/icons-material/Check";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import QrCode2Icon from "@mui/icons-material/QrCode2";
import { Box, Button, Paper, Tooltip, Typography } from "@mui/material";
import { GroupedAddress, useCopyWithFeedback } from "gui-shared/components";
import { useState } from "react";
import QrCodeDialog from "@/shared/ui/QrCodeDialog";

const MONOSPACE = {
  fontFamily: "monospace",
  overflowWrap: "anywhere",
} as const;

function CopyAddressButton({
  copied,
  onCopy,
  variant,
  testId,
}: {
  copied: boolean;
  onCopy: () => void;
  variant: "contained" | "outlined";
  testId?: string;
}) {
  return (
    <Button
      variant={variant}
      startIcon={copied ? <CheckIcon /> : <ContentCopyIcon />}
      onClick={onCopy}
      data-testid={testId}
    >
      Copy address
    </Button>
  );
}

export function ReceiveAddressCard({ address }: { address: string }) {
  const [qrOpen, setQrOpen] = useState(false);
  const { copied, copy } = useCopyWithFeedback(address);
  const onCopy = () => void copy();

  return (
    <Paper
      variant="outlined"
      sx={{ p: 2.5, display: "grid", gap: 1.5, justifyItems: "start" }}
    >
      <Typography component="h2" color="text.secondary">
        Your Bitcoin address
      </Typography>
      <Tooltip title={copied ? "" : "Click to copy"} disableFocusListener>
        <Typography
          data-testid="receive-address"
          onClick={onCopy}
          sx={{ ...MONOSPACE, fontSize: 16, cursor: "pointer" }}
        >
          <GroupedAddress address={address} />
        </Typography>
      </Tooltip>
      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
        <CopyAddressButton
          copied={copied}
          onCopy={onCopy}
          variant="contained"
          testId="receive-address-copy"
        />
        <Button
          variant="outlined"
          startIcon={<QrCode2Icon />}
          aria-haspopup="dialog"
          data-testid="receive-address-qr-open"
          onClick={() => setQrOpen(true)}
        >
          Show QR code
        </Button>
      </Box>
      <QrCodeDialog
        open={qrOpen}
        onClose={() => setQrOpen(false)}
        title="Scan QR code"
        value={address}
        label="QR code"
        testId="receive-address-qr"
        actions={
          <CopyAddressButton
            copied={copied}
            onCopy={onCopy}
            variant="outlined"
          />
        }
      >
        <Typography sx={{ ...MONOSPACE, maxWidth: 260, textAlign: "center" }}>
          <GroupedAddress address={address} />
        </Typography>
      </QrCodeDialog>
    </Paper>
  );
}

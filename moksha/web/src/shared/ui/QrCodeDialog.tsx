import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
} from "@mui/material";
import { useId, type ReactNode } from "react";
import QRCode from "react-qr-code";
import { focusOnMount } from "@/shared/lib/focusOnMount";

export default function QrCodeDialog({
  open,
  onClose,
  title,
  value,
  label,
  testId,
  fullWidth,
  actions,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  value: string;
  label: string;
  testId: string;
  fullWidth?: boolean;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const titleId = useId();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      disableScrollLock
      maxWidth="xs"
      fullWidth={fullWidth}
      aria-labelledby={titleId}
    >
      <DialogTitle
        id={titleId}
        tabIndex={-1}
        ref={focusOnMount}
        sx={{ outline: "none" }}
      >
        {title}
      </DialogTitle>
      <DialogContent
        data-testid={testId}
        sx={{ display: "grid", gap: 2, justifyItems: "center" }}
      >
        <QRCode
          value={value}
          size={240}
          role="img"
          aria-label={label}
          style={{
            boxSizing: "border-box",
            width: "100%",
            maxWidth: 240,
            height: "auto",
            backgroundColor: "white",
            borderRadius: 8,
            padding: 8,
          }}
        />
        {children}
      </DialogContent>
      <DialogActions>
        {actions}
        <Button variant="contained" onClick={onClose}>
          Done
        </Button>
      </DialogActions>
    </Dialog>
  );
}

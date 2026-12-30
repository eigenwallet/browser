import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
} from "@mui/material";
import { useId, type ReactNode } from "react";
import { revealOnTab } from "@/shared/lib/revealOnTab";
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
      sx={{
        "@media (max-height: 440px), (max-width: 360px)": {
          "& .MuiDialog-paper": { m: 1, maxHeight: "calc(100% - 16px)" },
          "& .MuiDialog-paperFullWidth": { width: "calc(100% - 16px)" },
          "& .MuiDialogTitle-root": { py: 0.5, px: 1, fontSize: "1rem" },
          "& .MuiDialogContent-root": { py: 0, px: 1 },
          "& .MuiDialogActions-root": { py: 0.5, px: 1, flexWrap: "wrap" },
          "& .MuiDialogActions-root > .MuiButton-root": {
            flexBasis: "auto",
            ml: 0,
          },
        },
      }}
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
        sx={{
          flexShrink: 0,
          display: "grid",
          gap: 2,
          justifyItems: "center",
        }}
      >
        <QRCode
          value={value}
          size={240}
          role="img"
          aria-label={label}
          style={{
            boxSizing: "border-box",
            width: "100%",
            maxWidth: "clamp(104px, 50vh, 240px)",
            height: "auto",
            backgroundColor: "white",
            borderRadius: 8,
            padding: 8,
          }}
        />
        {children}
      </DialogContent>
      <DialogActions onKeyUp={revealOnTab}>
        {actions}
        <Button variant="contained" onClick={onClose}>
          Done
        </Button>
      </DialogActions>
    </Dialog>
  );
}

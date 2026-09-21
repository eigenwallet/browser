import {
  Box,
  Button,
  ButtonBase,
  IconButton,
  Modal,
  Paper,
  Tooltip,
  Typography,
} from "@mui/material";
import {
  Check,
  FileCopyOutlined,
  QrCode as QrCodeIcon,
} from "@mui/icons-material";
import { copyToClipboard } from "#host/host.ts";
import { useId, useState } from "react";
import MonospaceTextBox from "./MonospaceTextBox";
import QRCode from "react-qr-code";
import { useSnackbar } from "notistack";

type ModalProps = {
  open: boolean;
  onClose: () => void;
  content: string;
};

type Props = {
  content: string | null;
  displayCopyIcon?: boolean;
  enableQrCode?: boolean;
  light?: boolean;
  initiallyRevealed?: boolean;
  onReveal?: () => void;
  spoilerText?: string;
  truncate?: boolean;
};

function QRCodeModal({ open, onClose, content }: ModalProps) {
  const titleId = useId();
  const valueId = useId();

  return (
    <Modal open={open} onClose={onClose}>
      <Box
        sx={{
          display: "grid",
          placeItems: "center",
          height: "100%",
          p: 2,
          boxSizing: "border-box",
        }}
      >
        <Paper
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={valueId}
          elevation={8}
          sx={{
            boxSizing: "border-box",
            width: "100%",
            maxWidth: "32rem",
            maxHeight: "100%",
            overflowY: "auto",
            p: { xs: 2, sm: 3 },
            display: "flex",
            flexDirection: "column",
            gap: 2,
            alignItems: "center",
          }}
        >
          <Typography id={titleId} component="h2" variant="h5">
            Scan QR code
          </Typography>
          <QRCode
            value={content}
            size={500}
            role="img"
            aria-label="QR code"
            style={{
              boxSizing: "border-box",
              width: "100%",
              maxWidth: "min(100%, calc(100dvh - 13rem))",
              height: "auto",
              backgroundColor: "white",
              borderRadius: 2,
              padding: "1rem",
              border: "1rem solid #e0e0e0",
            }}
            viewBox="0 0 500 500"
          />
          <Typography
            id={valueId}
            variant="body2"
            color="text.secondary"
            textAlign="center"
            sx={{ overflowWrap: "anywhere", fontFamily: "monospace" }}
          >
            {content}
          </Typography>
          <Button
            onClick={onClose}
            size="large"
            variant="contained"
            color="primary"
          >
            Done
          </Button>
        </Paper>
      </Box>
    </Modal>
  );
}

export default function ActionableMonospaceTextBox({
  content,
  displayCopyIcon = true,
  enableQrCode = true,
  light = false,
  initiallyRevealed = false,
  onReveal,
  spoilerText,
  truncate = false,
}: Props) {
  const [copied, setCopied] = useState(false);
  const [qrCodeOpen, setQrCodeOpen] = useState(false);
  const [isEitherButtonHovered, setEitherButtonHovered] = useState(false);
  const [copyHintSuppressed, setCopyHintSuppressed] = useState(false);
  const [isRevealed, setIsRevealed] = useState(
    initiallyRevealed || !spoilerText,
  );
  const { enqueueSnackbar } = useSnackbar();
  const concealed = spoilerText != null && !isRevealed;

  const handleCopy = async () => {
    if (!content) return;
    try {
      await copyToClipboard(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      enqueueSnackbar("Copied", {
        variant: "default",
        autoHideDuration: 2000,
        preventDuplicate: true,
        action: () => null,
        anchorOrigin: { vertical: "bottom", horizontal: "center" },
      });
    } catch (error: unknown) {
      enqueueSnackbar(
        `Could not copy to the clipboard: ${error instanceof Error ? error.message : String(error)}`,
        { variant: "error" },
      );
    }
  };

  return (
    <>
      <Box sx={{ position: "relative" }}>
        <Tooltip
          disableFocusListener
          disableHoverListener={copyHintSuppressed}
          title={isEitherButtonHovered || copied ? "" : "Click to copy"}
          arrow
        >
          <Box
            aria-hidden={concealed || undefined}
            sx={{
              cursor: "pointer",
              visibility: concealed ? "hidden" : "visible",
            }}
            onClick={handleCopy}
            onMouseLeave={() => setCopyHintSuppressed(false)}
          >
            <MonospaceTextBox
              light={light}
              truncate={truncate}
              actions={
                <>
                  {displayCopyIcon && (
                    <Tooltip title={copied ? "" : "Copy to clipboard"} arrow>
                      <IconButton
                        aria-label={copied ? "Copied" : "Copy to clipboard"}
                        data-testid="copy-button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleCopy();
                        }}
                        size="small"
                        tabIndex={concealed ? -1 : undefined}
                        onMouseEnter={() => setEitherButtonHovered(true)}
                        onMouseLeave={() => setEitherButtonHovered(false)}
                        sx={{
                          width: 40,
                          height: 40,
                          "&.Mui-focusVisible": {
                            outline: "3px solid",
                            outlineColor: "primary.main",
                            outlineOffset: 2,
                          },
                        }}
                      >
                        {copied ? (
                          <Check color="success" />
                        ) : (
                          <FileCopyOutlined />
                        )}
                      </IconButton>
                    </Tooltip>
                  )}
                  {enableQrCode && (
                    <Tooltip title="Show QR Code" arrow>
                      <IconButton
                        onClick={(e) => {
                          e.stopPropagation();
                          setQrCodeOpen(true);
                        }}
                        size="small"
                        tabIndex={concealed ? -1 : undefined}
                        onMouseEnter={() => setEitherButtonHovered(true)}
                        onMouseLeave={() => setEitherButtonHovered(false)}
                        sx={{
                          width: 40,
                          height: 40,
                          "&.Mui-focusVisible": {
                            outline: "3px solid",
                            outlineColor: "primary.main",
                            outlineOffset: 2,
                          },
                        }}
                      >
                        <QrCodeIcon />
                      </IconButton>
                    </Tooltip>
                  )}
                </>
              }
            >
              {content}
            </MonospaceTextBox>
          </Box>
        </Tooltip>

        {concealed && (
          <ButtonBase
            onClick={() => {
              setCopyHintSuppressed(true);
              setIsRevealed(true);
              onReveal?.();
            }}
            sx={{
              position: "absolute",
              inset: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              bgcolor: "rgba(0, 0, 0, 0.1)",
              borderRadius: 1,
              "&.Mui-focusVisible": {
                outline: "3px solid",
                outlineColor: "primary.main",
                outlineOffset: 2,
              },
            }}
          >
            <Box
              sx={{
                bgcolor: "primary.main",
                color: "primary.contrastText",
                px: 2,
                py: 1,
                borderRadius: 2,
                boxShadow: 3,
                fontWeight: 600,
              }}
            >
              {spoilerText}
            </Box>
          </ButtonBase>
        )}
      </Box>

      {enableQrCode && content && (
        <QRCodeModal
          open={qrCodeOpen}
          onClose={() => setQrCodeOpen(false)}
          content={content}
        />
      )}
    </>
  );
}

import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import { Box, Tooltip } from "@mui/material";
import { ReactNode, useState } from "react";
import { copyToClipboard } from "#host/host.ts";
import { useSnackbar } from "notistack";

type Props = {
  content: string | null | undefined;
  children: ReactNode;
  showTooltip?: boolean;
  showIcon?: boolean;
};

export default function ClickToCopy({
  content,
  children,
  showTooltip = true,
  showIcon = false,
}: Props) {
  const [copied, setCopied] = useState(false);
  const { enqueueSnackbar } = useSnackbar();

  const handleCopy = async () => {
    if (content == null) {
      return;
    }

    try {
      await copyToClipboard(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (error: unknown) {
      enqueueSnackbar(
        `Could not copy to the clipboard: ${error instanceof Error ? error.message : String(error)}`,
        { variant: "error" },
      );
    }
  };

  const wrapper = (
    <Box
      onClick={content == null ? undefined : handleCopy}
      sx={{
        cursor: content == null ? undefined : "pointer",
        display: "inline-flex",
        alignItems: "center",
        gap: 0.75,
      }}
    >
      {children}
      {showIcon && <ContentCopyIcon sx={{ fontSize: "0.8em" }} />}
    </Box>
  );

  if (!showTooltip || content == null) {
    return wrapper;
  }

  return (
    <Tooltip title={copied ? "Copied!" : "Click to copy"} arrow>
      {wrapper}
    </Tooltip>
  );
}

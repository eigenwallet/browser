import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import { Box, Tooltip } from "@mui/material";
import { ReactNode, useRef, useState } from "react";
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
  const [copied, setCopied] = useState<string | null>(null);
  const { enqueueSnackbar } = useSnackbar();

  const latest = useRef(0);
  if (copied !== null && copied !== content) setCopied(null);

  const handleCopy = async () => {
    if (content == null) {
      return;
    }

    const attempt = ++latest.current;
    setCopied(null);
    try {
      await copyToClipboard(content);
      if (attempt !== latest.current) return;
      setCopied(content);
      setTimeout(() => {
        if (attempt === latest.current) setCopied(null);
      }, 2000);
    } catch (error: unknown) {
      if (attempt !== latest.current) return;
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
    <Tooltip title={copied === content ? "Copied!" : "Click to copy"} arrow>
      {wrapper}
    </Tooltip>
  );
}

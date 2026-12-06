import { copyToClipboard } from "#host/host.ts";
import { useSnackbar } from "notistack";
import { useState } from "react";

export default function useCopyWithFeedback(content: string | null) {
  const [copied, setCopied] = useState(false);
  const { enqueueSnackbar } = useSnackbar();

  const copy = async () => {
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

  return { copied, copy };
}

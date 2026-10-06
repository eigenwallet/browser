import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Link,
  Typography,
} from "@mui/material";
import { Close, ShieldOutlined } from "@mui/icons-material";
import type { Theme } from "@mui/material/styles";
import { useEffect, useState } from "react";
import { useSnackbar } from "notistack";
import { PromiseInvokeButton } from "gui-shared/components";
import {
  readPersistentStoragePermission,
  requestPersistentStorage,
  type PersistentStoragePermission,
} from "./persistentStorage";

export default function PersistentStorageNotice() {
  const [permission, setPermission] = useState<
    PersistentStoragePermission | "checking" | "error"
  >("checking");
  const [outcome, setOutcome] = useState<"denied" | "failed" | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [learnMoreOpen, setLearnMoreOpen] = useState(false);
  const { enqueueSnackbar } = useSnackbar();

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const result = await readPersistentStoragePermission();
        if (active) {
          setPermission(result);
        }
      } catch (error: unknown) {
        if (active) {
          console.warn("Could not check storage protection", error);
          setPermission("error");
        }
      }
    };
    void refresh();
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  const request = async () => {
    try {
      const granted = await requestPersistentStorage();
      setPermission(granted ? "granted" : "required");
      setOutcome(granted ? null : "denied");
      if (granted) {
        enqueueSnackbar("Storage protection enabled", {
          variant: "success",
          autoHideDuration: 3000,
          anchorOrigin: { vertical: "bottom", horizontal: "center" },
        });
      }
    } catch (error: unknown) {
      console.warn("Could not enable storage protection", error);
      setOutcome("failed");
    }
  };

  if (dismissed || permission === "checking" || permission === "granted") {
    return null;
  }

  const text =
    permission === "unavailable"
      ? "This browser cannot protect storage"
      : outcome === "failed"
        ? "Could not enable protection"
        : permission === "error"
          ? "Could not check storage protection"
          : outcome === "denied"
            ? "Browser did not enable protection"
            : "Storage not protected";
  const canRequest = permission === "required" && outcome == null;
  const actionSx = {
    minHeight: 40,
    flexShrink: 0,
    fontWeight: 700,
    bgcolor: (theme: Theme) =>
      theme.palette.mode === "dark" ? "#141414" : "#ffffff",
  };

  return (
    <Box
      component="section"
      aria-label="Storage protection"
      data-testid="storage-protection-notice"
      sx={{
        width: "100%",
        maxWidth: "32rem",
        mx: "auto",
        display: "flex",
        alignItems: "center",
        gap: 1,
        minHeight: 48,
        pl: 1.5,
        pr: 0.5,
        py: 0.5,
        borderRadius: 3,
        bgcolor: "action.hover",
      }}
    >
      <ShieldOutlined
        aria-hidden
        sx={{ fontSize: 20, color: "text.secondary", flexShrink: 0 }}
      />
      <Typography
        variant="body2"
        role="status"
        sx={{ flex: 1, minWidth: 0, lineHeight: 1.35 }}
      >
        {text}
      </Typography>
      {canRequest ? (
        <PromiseInvokeButton
          variant="outlined"
          contextRequirement={false}
          displayErrorSnackbar={false}
          onInvoke={request}
          data-testid="storage-protection-request"
          sx={actionSx}
        >
          Protect
        </PromiseInvokeButton>
      ) : (
        <Button
          variant="outlined"
          aria-haspopup="dialog"
          data-testid="storage-protection-learn-more"
          onClick={() => setLearnMoreOpen(true)}
          sx={actionSx}
        >
          Learn more
        </Button>
      )}
      <IconButton
        aria-label="Close"
        onClick={() => setDismissed(true)}
        sx={{ width: 40, height: 40, flexShrink: 0, color: "text.secondary" }}
      >
        <Close fontSize="small" />
      </IconButton>
      <Dialog
        open={learnMoreOpen}
        onClose={() => setLearnMoreOpen(false)}
        maxWidth="sm"
        fullWidth
        aria-labelledby="storage-protection-title"
        data-testid="storage-protection-dialog"
      >
        <DialogTitle id="storage-protection-title">
          Storage protection in your browser
        </DialogTitle>
        <DialogContent
          sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}
        >
          <BrowserNote title="Safari on iPhone and Mac">
            Safari decides automatically whether to enable storage protection.
            Adding this site as a web app may help:{" "}
            <Link
              href="https://support.apple.com/guide/iphone/iphea86e5236/ios"
              target="_blank"
              rel="noopener noreferrer"
            >
              iPhone instructions
            </Link>{" "}
            ·{" "}
            <Link
              href="https://support.apple.com/en-us/104996"
              target="_blank"
              rel="noopener noreferrer"
            >
              Mac instructions
            </Link>
            . Set up the web app before starting a swap; your existing wallet
            data may not transfer automatically.
          </BrowserNote>
          <BrowserNote title="Firefox">
            Open Page Info → Permissions → Store Data in Persistent Storage.
            Uncheck “Use Default”, then select “Allow”. This protects the site’s
            saved data from automatic deletion when your browser needs space.
            You can still delete it manually.
          </BrowserNote>
          <BrowserNote title="Chrome and Edge">
            Chrome and Edge decide automatically whether to grant protection and
            may not show a prompt. You can try again later.
          </BrowserNote>
        </DialogContent>
        <DialogActions>
          {permission === "unavailable" ? null : (
            <PromiseInvokeButton
              variant="outlined"
              contextRequirement={false}
              displayErrorSnackbar={false}
              onInvoke={request}
              data-testid="storage-protection-retry"
            >
              Try again
            </PromiseInvokeButton>
          )}
          <Button variant="contained" onClick={() => setLearnMoreOpen(false)}>
            Done
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

function BrowserNote({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <Box component="section">
      <Typography component="h3" variant="subtitle1" fontWeight={700}>
        {title}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {children}
      </Typography>
    </Box>
  );
}

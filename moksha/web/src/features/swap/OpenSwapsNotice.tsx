import { Close } from "@mui/icons-material";
import {
  Box,
  Button,
  ButtonBase,
  Dialog,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  List,
  ListItem,
  ListItemText,
  Typography,
} from "@mui/material";
import { swapIdColor } from "gui-shared/utils";
import { useSnackbar } from "notistack";
import { useState } from "react";
import { resumeSwap } from "@/engine-client/engine";
import { openSwapsLabel, selectOpenSwaps } from "./openSwaps";
import { useBrowserSelector } from "@/state/store";
import { usesExtension } from "@/engine-client/extensionTransport";
import { selectResumableSwaps } from "@/state/historySlice";
import { selectSwapDrivers, selectSwapProgresses } from "@/state/swapsSlice";

export default function OpenSwapsNotice() {
  const drivers = useBrowserSelector(selectSwapDrivers);
  const progress = useBrowserSelector(selectSwapProgresses);
  const resumableSwaps = useBrowserSelector(selectResumableSwaps);
  const openSwaps = selectOpenSwaps({ drivers, progress, resumableSwaps });
  const [open, setOpen] = useState(false);
  const [resuming, setResuming] = useState(false);
  const { enqueueSnackbar } = useSnackbar();

  const resume = async (swapIds: string[]) => {
    setResuming(true);
    try {
      await Promise.all(swapIds.map((swapId) => resumeSwap(swapId)));
    } catch (error: unknown) {
      enqueueSnackbar(
        `Could not resume swap: ${error instanceof Error ? error.message : String(error)}`,
        { variant: "error" },
      );
    } finally {
      setResuming(false);
    }
  };

  if (openSwaps.length === 0) {
    return null;
  }

  return (
    <>
      <Button
        aria-label="View unfinished swaps"
        data-testid="open-swaps-notice"
        onClick={() => setOpen(true)}
        sx={{
          minWidth: 0,
          minHeight: 40,
          px: 1.5,
          borderRadius: 999,
          bgcolor: "action.hover",
          color: "text.primary",
          whiteSpace: "nowrap",
          "& .MuiButton-startIcon": { color: "primary.main" },
          "&:hover": { bgcolor: "action.selected" },
        }}
      >
        <Typography
          component="span"
          variant="body2"
          fontWeight={700}
          sx={{ display: { xs: "none", sm: "inline" } }}
        >
          {openSwapsLabel(openSwaps)}
        </Typography>
        <Typography
          component="span"
          variant="body2"
          fontWeight={700}
          sx={{ display: { sm: "none" } }}
        >
          {openSwaps.length} {openSwaps.length === 1 ? "swap" : "swaps"}
        </Typography>
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        fullWidth
        maxWidth="xs"
        aria-labelledby="open-swaps-title"
        data-testid="open-swaps-dialog"
      >
        <DialogTitle
          id="open-swaps-title"
          sx={{ display: "flex", alignItems: "center", pr: 1 }}
        >
          <Box component="span" sx={{ flex: 1 }}>
            Open swaps
          </Box>
          <IconButton aria-label="Close" onClick={() => setOpen(false)}>
            <Close />
          </IconButton>
        </DialogTitle>
        <DialogContent dividers sx={{ borderBottom: "none", pb: 2.5 }}>
          <DialogContentText>
            {usesExtension
              ? "Swaps run in the extension. You can close the Orange Fren website."
              : "These swaps run in the extension's background. Keep Firefox running until they finish."}
          </DialogContentText>
          <List disablePadding>
            {openSwaps.map((swap, index) => (
              <ListItem
                key={swap.swapId}
                disableGutters
                divider={index < openSwaps.length - 1}
                secondaryAction={
                  swap.running ? null : (
                    <Button
                      variant="outlined"
                      disabled={resuming}
                      onClick={() => void resume([swap.swapId])}
                      sx={{ minHeight: 40 }}
                    >
                      Resume
                    </Button>
                  )
                }
              >
                <ListItemText
                  primary={
                    <Box
                      component="span"
                      sx={{ display: "flex", alignItems: "center", gap: 1 }}
                    >
                      <Box
                        component="span"
                        aria-hidden
                        sx={{
                          flexShrink: 0,
                          width: 10,
                          height: 10,
                          borderRadius: "50%",
                          bgcolor: swapIdColor(swap.swapId),
                        }}
                      />
                      Swap {swap.swapId.slice(0, 5)}
                    </Box>
                  }
                  secondary={`${swap.running ? "Running" : "Stopped"} · ${swap.step}`}
                  slotProps={{ primary: { sx: { fontFamily: "monospace" } } }}
                />
              </ListItem>
            ))}
          </List>
        </DialogContent>
      </Dialog>
    </>
  );
}

import { Close } from "@mui/icons-material";
import {
  Box,
  Button,
  ButtonBase,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  List,
  ListItem,
  ListItemText,
  Typography,
} from "@mui/material";
import { useSnackbar } from "notistack";
import { useMemo, useState } from "react";
import { resumeSwap } from "./engine";
import { selectOpenSwaps } from "./openSwaps";
import { useBrowserSelector } from "./store";

export default function OpenSwapsNotice() {
  const drivers = useBrowserSelector((state) => state.browserSwaps.drivers);
  const progress = useBrowserSelector((state) => state.browserSwaps.progress);
  const resumableSwaps = useBrowserSelector(
    (state) => state.browserTaker.resumableSwaps,
  );
  const openSwaps = useMemo(
    () => selectOpenSwaps({ drivers, progress, resumableSwaps }),
    [drivers, progress, resumableSwaps],
  );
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

  const stopped = openSwaps.filter((swap) => !swap.running);
  const label =
    stopped.length === 0
      ? "Swap running. Keep this tab open."
      : stopped.length === 1
        ? "1 swap is stopped"
        : `${stopped.length} swaps are stopped`;

  return (
    <>
      <Box
        data-testid="open-swaps-notice"
        sx={{
          bgcolor: stopped.length > 0 ? "#ffc043" : "background.paper",
          color: stopped.length > 0 ? "#000000" : "text.primary",
          borderBottom: stopped.length > 0 ? 0 : 1,
          borderColor: "divider",
          px: { xs: 1.5, sm: 2.5 },
        }}
      >
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            gap: 1.5,
            minHeight: 56,
            maxWidth: "60rem",
            mx: "auto",
          }}
        >
          <ButtonBase
            onClick={() => setOpen(true)}
            sx={{
              flex: 1,
              justifyContent: "flex-start",
              minHeight: 48,
              textAlign: "left",
              font: "inherit",
            }}
          >
            <Typography component="span" fontWeight={700}>
              {label}
            </Typography>
          </ButtonBase>
          {stopped.length > 0 && (
            <Button
              variant="contained"
              data-testid="open-swaps-resume"
              disabled={resuming}
              onClick={() => void resume(stopped.map((swap) => swap.swapId))}
              sx={{
                minHeight: 40,
                bgcolor: "#000000",
                color: "#ffffff",
                "@media (hover: hover)": { "&:hover": { bgcolor: "#282828" } },
              }}
            >
              {stopped.length === 1 ? "Resume" : "Resume all"}
            </Button>
          )}
        </Box>
      </Box>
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
        <DialogContent dividers>
          <List disablePadding>
            {openSwaps.map((swap) => (
              <ListItem
                key={swap.swapId}
                disableGutters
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
                  primary={`Swap ${swap.swapId.slice(0, 5)}`}
                  secondary={swap.running ? "Running" : "Stopped"}
                  slotProps={{ primary: { sx: { fontFamily: "monospace" } } }}
                />
              </ListItem>
            ))}
          </List>
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={() => setOpen(false)}>
            Close
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

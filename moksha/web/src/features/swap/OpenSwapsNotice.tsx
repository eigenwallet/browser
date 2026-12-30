import { Close, SwapHoriz } from "@mui/icons-material";
import { BROWSER_NAME } from "@/shared/lib/browserName";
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
} from "@mui/material";
import { swapIdColor } from "gui-shared/utils";
import type { SxProps, Theme } from "@mui/material/styles";
import { useSnackbar } from "notistack";
import { useState } from "react";
import { resumeSwap } from "@/engine-client/engine";
import { INSET_FOCUS } from "@/shared/ui/lines";
import { type OpenSwap, openSwapsLabel } from "./openSwaps";

export default function OpenSwapsNotice({
  openSwaps,
  sx,
  compact,
}: {
  openSwaps: OpenSwap[];
  sx: SxProps<Theme>;
  compact: string;
}) {
  const [open, setOpen] = useState(false);
  const [resuming, setResuming] = useState(false);
  const { enqueueSnackbar } = useSnackbar();

  const resume = async (swapIds: string[]) => {
    setResuming(true);
    try {
      await Promise.all(swapIds.map((swapId) => resumeSwap(swapId)));
    } catch (error: unknown) {
      enqueueSnackbar(error instanceof Error ? error.message : String(error), {
        variant: "error",
      });
    } finally {
      setResuming(false);
    }
  };

  if (openSwaps.length === 0) {
    return null;
  }

  return (
    <>
      <ButtonBase
        aria-label={`Open swaps: ${openSwapsLabel(openSwaps)}`}
        title={openSwapsLabel(openSwaps)}
        data-testid="open-swaps-notice"
        className={INSET_FOCUS}
        onClick={() => setOpen(true)}
        sx={sx}
      >
        <SwapHoriz aria-hidden sx={{ fontSize: 18 }} />
        <Box
          component="span"
          sx={{ fontWeight: 700, [compact]: { display: "none" } }}
        >
          {openSwapsLabel(openSwaps)}
        </Box>
        <Box
          component="span"
          sx={{ fontWeight: 700, display: "none", [compact]: { display: "inline" } }}
        >
          {openSwaps.length}
        </Box>
      </ButtonBase>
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
            These swaps run in the extension&apos;s background. Keep{" "}
            {BROWSER_NAME} running until they finish.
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

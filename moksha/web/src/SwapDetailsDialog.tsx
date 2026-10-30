import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  SvgIcon,
  Tooltip,
  Typography,
} from "@mui/material";
import { PiconeroAmount, SatsAmount } from "gui-shared/components";
import { useState, type ReactNode } from "react";

export interface SwapDetails {
  makerAddress: string | null;
  btcAmount: number | null;
  xmrAmount: number | null;
  btcLockFee: number | null;
  cancelTimelock: number | null;
  punishTimelock: number | null;
}

export default function SwapDetailsDialog({
  swapId,
  details,
}: {
  swapId: string;
  details: SwapDetails;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Tooltip title="Swap details">
        <IconButton
          size="small"
          aria-label="Show swap details"
          data-testid={`swap-details-open-${swapId}`}
          onClick={() => setOpen(true)}
        >
          <InformationIcon />
        </IconButton>
      </Tooltip>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        fullWidth
        maxWidth="sm"
        aria-labelledby={`swap-details-title-${swapId}`}
        data-testid={`swap-details-dialog-${swapId}`}
        data-dialog-purpose="details"
      >
        <DialogTitle id={`swap-details-title-${swapId}`}>
          Swap details
        </DialogTitle>
        <DialogContent dividers>
          <Box
            component="dl"
            sx={{
              display: "grid",
              gridTemplateColumns: { xs: "1fr", sm: "9rem minmax(0, 1fr)" },
              columnGap: 2,
              rowGap: { xs: 0.5, sm: 1.5 },
              m: 0,
              "& dd": { m: 0 },
              "& dt:not(:first-of-type)": { mt: { xs: 1, sm: 0 } },
            }}
          >
            <Detail label="Maker address">
              <Typography
                component="span"
                variant="body2"
                sx={{ fontFamily: "monospace", overflowWrap: "anywhere" }}
              >
                {details.makerAddress ?? "—"}
              </Typography>
            </Detail>
            <Detail label="Bitcoin amount">
              {details.btcAmount == null ? (
                "—"
              ) : (
                <SatsAmount amount={details.btcAmount} />
              )}
            </Detail>
            <Detail label="Monero amount">
              {details.xmrAmount == null ? (
                "—"
              ) : (
                <PiconeroAmount amount={details.xmrAmount} />
              )}
            </Detail>
            <Detail label="Bitcoin lock fee">
              {details.btcLockFee == null ? (
                "—"
              ) : (
                <SatsAmount amount={details.btcLockFee} />
              )}
            </Detail>
            <Detail label="Time locks">
              {details.cancelTimelock == null ||
              details.punishTimelock == null ? (
                "—"
              ) : (
                <Box sx={{ display: "flex", flexDirection: "column" }}>
                  <span>Cancel: {details.cancelTimelock} blocks</span>
                  <span>Punish: {details.punishTimelock} blocks</span>
                </Box>
              )}
            </Detail>
          </Box>
        </DialogContent>
        <DialogActions>
          <Button variant="contained" onClick={() => setOpen(false)}>
            Done
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

export function Detail({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <>
      <Typography component="dt" variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Typography component="dd" variant="body2">
        {children}
      </Typography>
    </>
  );
}

export function InformationIcon() {
  return (
    <SvgIcon fontSize="small">
      <path d="M11 17h2v-6h-2v6Zm1-15a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16ZM11 9h2V7h-2v2Z" />
    </SvgIcon>
  );
}

import ExpandMoreRounded from "@mui/icons-material/ExpandMoreRounded";
import {
  Box,
  ButtonBase,
  CircularProgress,
  ClickAwayListener,
  Paper,
  Popper,
  Typography,
} from "@mui/material";
import { type ReactNode, useId, useState } from "react";
import ExpandableErrorDetails from "@/shared/ui/ExpandableErrorDetails";

const AMBER = "#ffc043";

const pillSx = {
  height: 36,
  flex: "none",
  display: "inline-flex",
  alignItems: "center",
  gap: 1,
  pl: 1.5,
  borderRadius: 999,
  bgcolor: "action.hover",
  color: "text.primary",
  fontFamily: "inherit",
  fontSize: "0.8125rem",
  fontWeight: 500,
  lineHeight: 1,
  whiteSpace: "nowrap",
} as const;
const labelSx = { display: { xs: "none", sm: "inline" } } as const;

export default function WalletSyncStatus({
  errors,
  syncing,
  retry,
}: {
  errors: string[];
  syncing: boolean;
  retry: ReactNode;
}) {
  const failed = errors.length > 0;
  const [recovering, setRecovering] = useState(false);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const panelId = useId();
  if (failed && !recovering) setRecovering(true);
  if (!failed && !syncing && recovering) {
    setRecovering(false);
    setOpen(false);
  }

  if (!failed) {
    if (!recovering || !syncing) return null;
    return (
      <Box
        role="status"
        aria-label="Syncing the wallet"
        data-testid="wallet-sync-retrying"
        sx={{ ...pillSx, pr: { xs: 1.5, sm: 1.75 } }}
      >
        <CircularProgress size={14} thickness={5} color="inherit" />
        <Box component="span" sx={labelSx}>
          Syncing…
        </Box>
      </Box>
    );
  }

  return (
    <ClickAwayListener onClickAway={() => setOpen(false)}>
      <Box
        sx={{ display: "contents" }}
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
        }}
      >
        <ButtonBase
          ref={setAnchor}
          data-testid="wallet-sync-failed"
          onClick={() => setOpen((value) => !value)}
          aria-label="Wallet not synced"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          sx={{
            ...pillSx,
            pr: { xs: 1.5, sm: 1 },
            "&:hover": { bgcolor: "action.selected" },
            "&.Mui-focusVisible": {
              outline: "2px solid",
              outlineColor: "text.primary",
              outlineOffset: 2,
            },
          }}
        >
          <Box
            aria-hidden
            sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: AMBER }}
          />
          <Box component="span" sx={labelSx}>
            Not synced
          </Box>
          <ExpandMoreRounded
            sx={{
              ...labelSx,
              fontSize: 18,
              color: "text.secondary",
              transform: open ? "rotate(180deg)" : "none",
            }}
          />
        </ButtonBase>
        <Popper
          id={panelId}
          disablePortal
          open={open && anchor !== null}
          anchorEl={anchor}
          placement="bottom-start"
          modifiers={[
            { name: "offset", options: { offset: [0, 8] } },
            { name: "preventOverflow", options: { padding: 16 } },
          ]}
          sx={{ zIndex: "modal" }}
        >
          <Paper
            variant="outlined"
            role="region"
            aria-label="Wallet sync failed"
            data-testid="wallet-sync-panel"
            sx={{
              width: "min(320px, calc(100vw - 32px))",
              p: 2,
              borderRadius: 3,
              boxShadow: "0 8px 32px rgba(0, 0, 0, 0.24)",
            }}
          >
            <Typography sx={{ fontSize: "0.9375rem", fontWeight: 700 }}>
              Wallet sync failed
            </Typography>
            <Typography
              variant="body2"
              color="text.secondary"
              sx={{ mt: 0.5, mb: 1.5, lineHeight: 1.45 }}
            >
              Your balance may be out of date. The wallet tries again by itself.
            </Typography>
            {retry}
            <Box sx={{ mt: 1, color: "text.secondary" }}>
              <ExpandableErrorDetails error={errors.join("\n")} />
            </Box>
          </Paper>
        </Popper>
      </Box>
    </ClickAwayListener>
  );
}

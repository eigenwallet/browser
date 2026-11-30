import {
  Box,
  ButtonBase,
  IconButton,
  Paper,
  SvgIcon,
  Tooltip,
  Typography,
} from "@mui/material";
import { SWAP_CONTENT_MAX_WIDTH } from "gui-shared/components";
import { swapIdColor } from "gui-shared/utils";
import { useSnackbar } from "notistack";
import type { ReactNode } from "react";
import { writeClipboard } from "@/shared/lib/clipboard";
import { SWAP_CARD_HEIGHT } from "@/shared/ui/SwapFlowCard";

export default function SwapCardFrame({
  swapId,
  collapsed = false,
  onCollapsedChange,
  maxWidth = SWAP_CONTENT_MAX_WIDTH,
  identityAction,
  headerStatus,
  headerAction,
  frameless = false,
  children,
}: {
  swapId: string;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  maxWidth?: number;
  identityAction?: ReactNode;
  headerStatus?: ReactNode;
  headerAction?: ReactNode;
  frameless?: boolean;
  children: ReactNode;
}) {
  const color = swapIdColor(swapId);

  return (
    <Box
      id={`swap-${swapId}`}
      data-testid={`swap-card-${swapId}`}
      sx={{
        display: "flex",
        flexDirection: "column",
        gap: 1,
        width: "100%",
        height: frameless ? "100%" : undefined,
        maxWidth: frameless ? "none" : maxWidth,
        marginX: "auto",
        "& a": {
          textDecorationColor: color,
          textDecorationThickness: "2px",
          textUnderlineOffset: "3px",
        },
      }}
    >
      <Box
        sx={(theme) => ({
          display: "flex",
          flexDirection: "column",
          height: collapsed
            ? undefined
            : frameless
              ? "100%"
              : { sm: SWAP_CARD_HEIGHT },
          borderRadius: frameless ? 0 : 4,
          border: frameless ? 0 : "1px solid",
          borderColor: "divider",
          boxShadow:
            frameless || theme.palette.mode === "dark"
              ? "none"
              : "0 4px 20px rgba(0, 0, 0, 0.06)",
          overflow: "hidden",
          "& > .MuiPaper-root": {
            boxShadow: "none",
            borderRadius: 0,
          },
          "& > .MuiPaper-root + .MuiPaper-root": {
            flex: 1,
            minHeight: 0,
            overflow: "hidden",
            borderTop: "1px solid",
            borderColor: "divider",
            ...(collapsed && { gap: 0 }),
            "& > :first-of-type": {
              flex: 1,
              minHeight: 0,
              overflow: "auto",
              mx: -2,
              mt: -2,
              px: 2,
              pt: 2,
              justifyContent: "safe center",
            },
          },
        })}
      >
        <Paper
          elevation={3}
          sx={{
            display: "grid",
            gridTemplateColumns: "1fr auto 1fr",
            alignItems: "center",
            gap: 1,
            px: { xs: 1.5, sm: 2 },
            py: 1.25,
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.25 }}>
            <SwapIdentity swapId={swapId} />
            {identityAction}
          </Box>
          <Box sx={{ justifySelf: "center" }}>{headerStatus}</Box>
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              justifySelf: "end",
              gap: 0.5,
            }}
          >
            {headerAction}
            {onCollapsedChange && (
              <Tooltip title={collapsed ? "Expand swap" : "Collapse swap"}>
                <IconButton
                  size="small"
                  aria-label={collapsed ? "Expand swap" : "Collapse swap"}
                  data-testid={`swap-${collapsed ? "expand" : "collapse"}-${swapId}`}
                  onClick={() => onCollapsedChange(!collapsed)}
                >
                  {collapsed ? <ExpandSwapIcon /> : <CollapseSwapIcon />}
                </IconButton>
              </Tooltip>
            )}
          </Box>
        </Paper>
        {children}
      </Box>
    </Box>
  );
}

export function SwapIdentity({ swapId }: { swapId: string }) {
  const { enqueueSnackbar } = useSnackbar();
  const copy = () =>
    writeClipboard(swapId).then(
      () =>
        enqueueSnackbar("Swap ID copied", {
          variant: "default",
          autoHideDuration: 2000,
          preventDuplicate: true,
          action: () => null,
          anchorOrigin: { vertical: "bottom", horizontal: "center" },
        }),
      (error: unknown) =>
        enqueueSnackbar(`Could not copy the swap ID: ${String(error)}`, {
          variant: "error",
        }),
    );
  return (
    <Tooltip title="Copy full swap ID">
      <ButtonBase
        aria-label={`Copy full swap ID ${swapId}`}
        data-testid={`swap-id-${swapId}`}
        onClick={() => void copy()}
        sx={{
          gap: 0.75,
          py: 0.5,
          pl: 1,
          pr: 1.25,
          flexShrink: 0,
          borderRadius: 999,
          bgcolor: "action.hover",
          "&:hover": { bgcolor: "action.selected" },
        }}
      >
        <Box
          aria-hidden
          sx={{
            width: 10,
            height: 10,
            borderRadius: "50%",
            bgcolor: swapIdColor(swapId),
          }}
        />
        <Typography
          variant="caption"
          component="span"
          fontFamily="monospace"
          fontWeight={500}
          noWrap
        >
          Swap: {swapId.slice(0, 5)}
        </Typography>
      </ButtonBase>
    </Tooltip>
  );
}

function CollapseSwapIcon() {
  return (
    <SvgIcon>
      <path d="M7.41 15.41 12 10.83l4.59 4.58L18 14l-6-6-6 6z" />
    </SvgIcon>
  );
}

function ExpandSwapIcon() {
  return (
    <SvgIcon>
      <path d="M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6z" />
    </SvgIcon>
  );
}

import { Box, Typography } from "@mui/material";
import {
  BitcoinIcon,
  MoneroIcon,
  PiconeroAmount,
  SatsAmount,
} from "gui-shared/components";
import type { ResumableSwap } from "gui-shared/models";
import type { SwapAmounts } from "./browserSwapsSlice";

export function selectSwapAmounts(
  resumable: ResumableSwap[],
  approved: Record<string, SwapAmounts>,
  swapId: string,
): SwapAmounts | null {
  for (const entry of resumable) {
    if (entry.type === "Ready" && entry.content.swap_id === swapId) {
      return entry.content;
    }
  }
  return approved[swapId] ?? null;
}

export default function SwapAmountsToolbar({
  swapId,
  amounts,
  etaMinutes = null,
  refunded = false,
}: {
  swapId: string;
  amounts: SwapAmounts | null;
  refunded?: boolean;
  etaMinutes?: number | null;
}) {
  if (amounts == null) {
    return null;
  }

  return (
    <Box
      data-testid={`swap-amounts-${swapId}`}
      sx={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 2,
        mx: -2,
        mt: -2,
        mb: 2,
        px: 2,
        py: 1.5,
        borderBottom: 1,
        borderColor: "divider",
      }}
    >
      <Typography
        variant="body1"
        component="span"
        fontWeight={500}
        sx={{
          minWidth: 0,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          "& svg": { verticalAlign: "text-bottom", mr: 0.5 },
        }}
      >
        <BitcoinIcon fontSize="small" sx={{ color: "#f7931a" }} />
        <SatsAmount amount={amounts.btc_amount} />
        {refunded ? null : (
          <>
            {" "}
            → <MoneroIcon fontSize="small" sx={{ color: "primary.main" }} />
            <PiconeroAmount amount={amounts.xmr_amount} />
          </>
        )}
      </Typography>
      {etaMinutes != null && (
        <Typography
          variant="body2"
          component="span"
          fontWeight={700}
          data-testid={`swap-eta-${swapId}`}
          sx={{
            flexShrink: 0,
            whiteSpace: "nowrap",
            px: 1.25,
            py: 0.75,
            borderRadius: 2,
            bgcolor: "text.primary",
            color: "background.default",
          }}
        >
          ≈ {etaMinutes} min left
        </Typography>
      )}
    </Box>
  );
}

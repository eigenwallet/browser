import { Box, Paper, Typography } from "@mui/material";
import { selectDismissedSwapFailures } from "@/features/swap-setup/makerOffer";
import { useBrowserSelector } from "@/state/store";

export default function DismissedSwapFailures() {
  const failures = useBrowserSelector(selectDismissedSwapFailures);
  if (failures.length === 0) {
    return null;
  }

  return (
    <Box component="details" data-testid="dismissed-swap-failures">
      <Typography component="summary" variant="subtitle2">
        Dismissed swap errors ({failures.length})
      </Typography>
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1, mt: 1 }}>
        {failures.map((failure) => (
          <Paper key={failure.swapId} variant="outlined" sx={{ padding: 1.5 }}>
            <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>
              {failure.swapId}
            </Typography>
            <Typography variant="body2" color="error" sx={{ mt: 0.5 }}>
              {failure.error}
            </Typography>
          </Paper>
        ))}
      </Box>
    </Box>
  );
}

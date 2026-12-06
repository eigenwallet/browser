import { Box } from "@mui/material";
import { type EngineState } from "@/engine-client/useEngine";
import { SwapCards } from "@/features/swap/swapCardViews";
import {
  AutoResumeFailure,
  ResumableSwaps,
  SwapDriverRegistryFailure,
  SwapSetupErrors,
} from "@/features/swap/swapStatusViews";

export function ExtensionActivity({ engine }: { engine: EngineState }) {
  return (
    <Box
      sx={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 3 }}
    >
      <AutoResumeFailure />
      <SwapDriverRegistryFailure />
      <SwapSetupErrors />
      <SwapCards engine={engine} ref={null} />
      <ResumableSwaps engine={engine} />
    </Box>
  );
}

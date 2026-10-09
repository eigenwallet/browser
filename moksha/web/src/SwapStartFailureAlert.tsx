import SwapSetupFailureDialog from "./SwapSetupFailureDialog";

export default function SwapStartFailureAlert({
  error,
  onDone,
}: {
  error: string | null;
  onDone: () => void;
}) {
  if (error == null) {
    return null;
  }

  return <SwapSetupFailureDialog key={error} error={error} onDone={onDone} />;
}

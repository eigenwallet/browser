import { CircularProgress, type ButtonProps } from "@mui/material";
import { useSnackbar } from "notistack";
import { startTransition, useActionState, useRef } from "react";
import LiveStatus from "./LiveStatus";
import ReasonButton from "./ReasonButton";

export default function ActionButton<T>({
  onInvoke,
  onSuccess,
  displayErrorSnackbar = true,
  loading = false,
  showProgress = true,
  tooltipTitle,
  disabled = false,
  disabledReason = null,
  busyStatus,
  endIcon,
  children,
  ...rest
}: Omit<ButtonProps, "onClick"> & {
  onInvoke: () => Promise<T>;
  onSuccess?: (result: T) => void;
  displayErrorSnackbar?: boolean;
  loading?: boolean;
  showProgress?: boolean;
  tooltipTitle?: string;
  disabledReason?: string | null;
  busyStatus?: string;
}) {
  const { enqueueSnackbar } = useSnackbar();
  const running = useRef(false);
  const [, invoke, pending] = useActionState(async () => {
    try {
      const result = await onInvoke();
      onSuccess?.(result);
    } catch (error: unknown) {
      console.error(error);
      if (displayErrorSnackbar)
        enqueueSnackbar(error instanceof Error ? error.message : String(error), {
          autoHideDuration: 60 * 1000,
          variant: "error",
        });
    } finally {
      running.current = false;
    }
    return null;
  }, null);
  const busy = pending || loading;

  const button = (
    <ReasonButton
      {...rest}
      disabled={disabled}
      disabledReason={disabledReason}
      busy={busy}
      tooltip={tooltipTitle}
      endIcon={
        busy && showProgress ? (
          <CircularProgress size={24} color="inherit" />
        ) : (
          endIcon
        )
      }
      onClick={() => {
        if (running.current) return;
        running.current = true;
        startTransition(invoke);
      }}
    >
      {children}
    </ReasonButton>
  );
  if (busyStatus === undefined) return button;
  return (
    <>
      {button}
      <LiveStatus>{busy ? busyStatus : null}</LiveStatus>
    </>
  );
}

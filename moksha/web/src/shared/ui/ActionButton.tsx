import { Button, CircularProgress, Tooltip, type ButtonProps } from "@mui/material";
import { useSnackbar } from "notistack";
import { startTransition, useActionState } from "react";

export default function ActionButton<T>({
  onInvoke,
  onSuccess,
  displayErrorSnackbar = true,
  loading = false,
  tooltipTitle,
  disabled = false,
  endIcon,
  children,
  ...rest
}: Omit<ButtonProps, "onClick"> & {
  onInvoke: () => Promise<T>;
  onSuccess?: (result: T) => void;
  displayErrorSnackbar?: boolean;
  loading?: boolean;
  tooltipTitle?: string;
}) {
  const { enqueueSnackbar } = useSnackbar();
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
    }
    return null;
  }, null);
  const busy = pending || loading;

  const button = (
    <span>
      <Button
        {...rest}
        disabled={disabled || busy}
        endIcon={busy ? <CircularProgress size={24} color="inherit" /> : endIcon}
        onClick={() => startTransition(invoke)}
      >
        {children}
      </Button>
    </span>
  );
  if (tooltipTitle === undefined) return button;
  return <Tooltip title={tooltipTitle}>{button}</Tooltip>;
}

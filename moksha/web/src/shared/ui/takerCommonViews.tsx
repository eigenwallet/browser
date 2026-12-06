import ActionButton from "@/shared/ui/ActionButton";
import { type ReactNode } from "react";
import { type ButtonProps, Typography } from "@mui/material";
import {
  CircularProgressWithSubtitle,
} from "gui-shared/components";
import { type SwapSetupErrorKind } from "gui-shared/models";
import { errorKind } from "@/protocol/swapSetupErrors";
import { EngineState } from "@/engine-client/useEngine";

export function Waiting({ label }: { label: ReactNode }) {
  return <CircularProgressWithSubtitle description={label} />;
}

export function Empty({ children }: { children: React.ReactNode }) {
  return (
    <Typography variant="body2" color="text.secondary">
      {children}
    </Typography>
  );
}

export function EngineButton({
  engine,
  testId,
  command,
  disabled = false,
  loading = false,
  showProgress,
  ariaLabel,
  fullWidth = false,
  variant = "contained",
  size,
  tooltipTitle,
  sx,
  startIcon,
  onError,
  onSuccess,
  children,
}: {
  engine: EngineState;
  testId: string;
  command: () => Parameters<EngineState["run"]>[0];
  disabled?: boolean;
  loading?: boolean;
  showProgress?: boolean;
  ariaLabel?: string;
  fullWidth?: boolean;
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  tooltipTitle?: string;
  sx?: ButtonProps["sx"];
  startIcon?: ButtonProps["startIcon"];
  onError?: (error: SwapSetupErrorKind | null) => void;
  onSuccess?: () => void;
  children: React.ReactNode;
}) {
  return (
    <ActionButton
      variant={variant}
      size={size}
      displayErrorSnackbar
      fullWidth={fullWidth}
      disabled={disabled || engine.lifecycle.phase === "dead"}
      loading={loading}
      showProgress={showProgress}
      aria-label={ariaLabel}
      tooltipTitle={tooltipTitle}
      sx={sx}
      startIcon={startIcon}
      onInvoke={async () => {
        onError?.(null);
        const request = command();
        try {
          await engine.run(request);
          onSuccess?.();
        } catch (error: unknown) {
          onError?.(errorKind(error));
          throw error;
        } finally {
          if (
            request.cmd === "sync_wallet" ||
            request.cmd === "full_scan_wallet"
          ) {
            await new Promise((resolve) => window.setTimeout(resolve, 500));
          }
        }
      }}
      data-testid={testId}
    >
      {children}
    </ActionButton>
  );
}

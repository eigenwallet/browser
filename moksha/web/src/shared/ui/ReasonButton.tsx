import { Button, Tooltip, type ButtonProps } from "@mui/material";
import { useId } from "react";
import { VISUALLY_HIDDEN } from "./visuallyHidden";

export default function ReasonButton({
  disabledReason = null,
  busy = false,
  tooltip,
  className,
  onClick,
  children,
  ...rest
}: ButtonProps & {
  disabledReason?: string | null;
  busy?: boolean;
  tooltip?: string;
}) {
  const reasonId = useId();
  const inactive = busy || disabledReason !== null;
  const describedBy = [
    rest["aria-describedby"],
    disabledReason === null ? undefined : reasonId,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <Tooltip title={disabledReason ?? tooltip ?? ""}>
      <span
        aria-label={undefined}
        onClick={
          inactive || rest.disabled
            ? (event) => event.stopPropagation()
            : undefined
        }
      >
        <Button
          {...rest}
          className={inactive ? `${className ?? ""} Mui-disabled`.trim() : className}
          aria-disabled={inactive || undefined}
          aria-describedby={describedBy === "" ? undefined : describedBy}
          onClick={(event) => {
            if (!inactive) return onClick?.(event);
            event.preventDefault();
          }}
        >
          {children}
        </Button>
        {disabledReason !== null && (
          <span id={reasonId} style={VISUALLY_HIDDEN}>
            {disabledReason}
          </span>
        )}
      </span>
    </Tooltip>
  );
}

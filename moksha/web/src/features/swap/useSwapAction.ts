import { useSnackbar } from "notistack";
import { useActionState, useLayoutEffect, useMemo, useRef } from "react";

export function useSwapAction(action: () => Promise<void>, scopeKey = "") {
  const scope = useMemo(() => Symbol(scopeKey), [scopeKey]);
  const { enqueueSnackbar } = useSnackbar();
  const notice = useRef<{ scope: symbol | null; error: string | null }>({
    scope,
    error: null,
  });
  useLayoutEffect(() => {
    const current = notice.current;
    current.scope = scope;
    return () => {
      current.scope = null;
      if (current.error != null) {
        enqueueSnackbar(current.error, { variant: "error" });
        current.error = null;
      }
    };
  }, [enqueueSnackbar, scope]);

  function dismiss() {
    notice.current.error = null;
  }

  const [lastError, run, pending] = useActionState(async () => {
    dismiss();
    try {
      await action();
      return null;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      if (notice.current.scope !== scope) {
        enqueueSnackbar(message, { variant: "error" });
        return null;
      }
      notice.current.error = message;
      return { scope, message };
    }
  }, null);
  const error =
    !pending && lastError?.scope === scope ? lastError.message : null;
  return { error, run, pending, dismiss };
}

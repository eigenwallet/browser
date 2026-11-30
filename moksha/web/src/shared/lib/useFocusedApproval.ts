import { useEffect, useState } from "react";

export function approvalIsFocused() {
  return document.hasFocus() && document.visibilityState === "visible";
}

export default function useFocusedApproval(
  request: string | object,
  visible = true,
) {
  const [reviewed, setReviewed] = useState<string | object | null>(null);
  if (!visible && reviewed !== null) setReviewed(null);
  useEffect(() => {
    if (!visible) return;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timeout);
      if (approvalIsFocused()) {
        timeout = setTimeout(() => setReviewed(request), 1_000);
      }
    };
    const reset = () => {
      setReviewed(null);
      arm();
    };
    window.addEventListener("focus", reset);
    window.addEventListener("blur", reset);
    document.addEventListener("visibilitychange", reset);
    arm();
    return () => {
      clearTimeout(timeout);
      window.removeEventListener("focus", reset);
      window.removeEventListener("blur", reset);
      document.removeEventListener("visibilitychange", reset);
    };
  }, [request, visible]);
  return visible && reviewed === request;
}

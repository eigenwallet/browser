import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["role", "aria-modal", "data-dialog-purpose"],
  });
  return () => observer.disconnect();
}

export default function useModalDialogOpen(
  selector = '[role="dialog"][aria-modal="true"]',
) {
  return useSyncExternalStore(
    subscribe,
    () => document.querySelector(selector) !== null,
    () => false,
  );
}

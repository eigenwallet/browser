export type ExtensionConnectionState =
  | "checking"
  | "unavailable"
  | "permission_required"
  | "permission_pending"
  | "wallet_closed"
  | "connecting"
  | "connected"
  | "engine_stopped"
  | "error"
  | "update_required";
export type ExtensionUpdate = { installed: string; expected: string };
export type ExtensionConnection = {
  state: ExtensionConnectionState;
  detail?: string;
  update?: ExtensionUpdate;
};
let current: ExtensionConnection = { state: "checking" };
const listeners = new Set<() => void>();
export const extensionConnectionSnapshot = () => current;
export function subscribeExtensionConnection(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function setExtensionConnection(next: ExtensionConnection) {
  if (
    current.state === next.state &&
    current.detail === next.detail &&
    current.update?.installed === next.update?.installed
  )
    return false;
  current = next;
  for (const listener of listeners) listener();
  return true;
}

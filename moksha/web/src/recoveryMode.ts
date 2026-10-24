let recovering = false;
const listeners = new Set<() => void>();

export const recoveryModeSnapshot = () => recovering;
export function subscribeRecoveryMode(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function recoveryModeReceived(next: boolean) {
  if (next === recovering) return;
  recovering = next;
  for (const listener of listeners) listener();
}

export const RECOVERY_STARTUP_KEY = "moksha-recovery-startup";

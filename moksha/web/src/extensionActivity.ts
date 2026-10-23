const listeners = new Set<() => void>();

export function subscribeWebsiteRequests(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function websiteRequestReceived() {
  for (const listener of listeners) listener();
}

const listeners = new Set<() => void>();
let received = 0;
let replicated = false;

export const websiteRequestCount = () => received;
export function subscribeWebsiteRequests(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function websiteRequestReceived() {
  received += 1;
  for (const listener of listeners) listener();
}

export function websiteRequestCountReceived(count: number) {
  const fresh = replicated && count > received;
  replicated = true;
  received = count;
  if (fresh) for (const listener of listeners) listener();
}

const connections = new Set<{ origin: string }>();
const listeners = new Set<() => void>();
let origins: readonly string[] = [];
export const connectedWebsiteSnapshot = () => origins;
export function subscribeConnectedWebsites(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish() {
  origins = [...new Set([...connections].map((site) => site.origin))].sort();
  for (const listener of listeners) listener();
}
export function websiteConnected(origin: string) {
  const connection = { origin };
  connections.add(connection);
  publish();
  return () => {
    connections.delete(connection);
    publish();
  };
}

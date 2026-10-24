export type ConnectedWebsite = { origin: string; privateWindow: boolean };
const connections = new Set<ConnectedWebsite>();
const listeners = new Set<() => void>();
let origins: readonly string[] = [];
let sites: readonly ConnectedWebsite[] = [];
export const connectedWebsiteSnapshot = () => origins;
export const connectedSiteSnapshot = () => sites;
export function subscribeConnectedWebsites(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish() {
  sites = [
    ...new Map(
      [...connections].map((site) => [
        `${site.privateWindow}:${site.origin}`,
        site,
      ]),
    ).values(),
  ];
  origins = [...new Set(sites.map((site) => site.origin))].sort();
  for (const listener of listeners) listener();
}
export function websiteConnected(origin: string, privateWindow: boolean) {
  const connection = { origin, privateWindow };
  connections.add(connection);
  publish();
  return () => {
    connections.delete(connection);
    publish();
  };
}

export function connectedSitesReceived(next: readonly ConnectedWebsite[]) {
  if (JSON.stringify(next) === JSON.stringify(sites)) return;
  sites = next;
  origins = [...new Set(sites.map((site) => site.origin))].sort();
  for (const listener of listeners) listener();
}

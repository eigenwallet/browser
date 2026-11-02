import { useState, useSyncExternalStore } from "react";
import { extensionApi } from "./extensionApi";
import {
  connectedSiteSnapshot,
  subscribeConnectedWebsites,
} from "./extensionConnections";
import { useBrowserSelector } from "./store";

export function usePreferredSwapSite() {
  const preferred = useBrowserSelector(
    (state) => state.browserTaker.preferredSwapSite,
  );
  return preferred === null
    ? new URL(import.meta.env.VITE_SITE_URL).origin
    : preferred;
}

export async function openExtensionSite(origin: string) {
  const reply = (await extensionApi().runtime.sendMessage({
    type: "moksha-open-site",
    origin,
  })) as { ok?: boolean } | undefined;
  if (reply?.ok !== true)
    throw new Error("The extension did not open this website");
}

export default function useExtensionSite() {
  const preferred = usePreferredSwapSite();
  const sites = useSyncExternalStore(
    subscribeConnectedWebsites,
    connectedSiteSnapshot,
    connectedSiteSnapshot,
  );
  const connection =
    sites.find((site) => site.origin === preferred) ?? sites.at(-1);
  const origin = connection ? connection.origin : preferred;
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = async () => {
    setOpening(true);
    setError(null);
    try {
      await openExtensionSite(origin);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setOpening(false);
    }
  };
  return { origin, connection, count: sites.length, opening, error, open };
}

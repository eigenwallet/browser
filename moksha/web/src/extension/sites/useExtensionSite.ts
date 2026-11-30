import { useState } from "react";
import { extensionApi } from "@/shared/lib/extensionApi";
import { useBrowserSelector } from "@/state/store";
import { selectPreferredSwapSite } from "@/state/browserSettingsSlice";
import { selectConnectedWebsites } from "@/state/websitesSlice";

export function usePreferredSwapSite() {
  const preferred = useBrowserSelector(selectPreferredSwapSite);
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
  const sites = useBrowserSelector(selectConnectedWebsites);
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

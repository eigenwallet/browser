import { useEffect, useState } from "react";
import { DISABLED_SITES_KEY, SITES_PORT } from "../../../firefox/site-policy";
import { extensionApi } from "@/shared/lib/extensionApi";

const CONNECT_DEADLINE_MS = 15_000;
const CONNECT_RETRY_MS = 250;

export type SwapSite = {
  origin: string;
  enabled: boolean;
  privateWindow: boolean;
  standard: boolean;
  unreachedTabs: number;
};

export const swapSiteKey = (site: {
  origin: string;
  privateWindow: boolean;
}) => `${site.privateWindow}:${site.origin}`;

export function reloadTabsText(unreachedTabs: number): string {
  return unreachedTabs === 1
    ? "Reload the open tab of this site to show the swap form."
    : `Reload the ${unreachedTabs} open tabs of this site to show the swap form.`;
}

export function useSwapSites(): {
  sites: SwapSite[] | null;
  error: string | null;
} {
  const [sites, setSites] = useState<SwapSite[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const api = extensionApi();
    let active = true;
    let generation = 0;
    let port: ReturnType<typeof api.runtime.connect> | null = null;
    let deadline: number | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      const request = ++generation;
      const current = () => active && port !== null && request === generation;
      try {
        const next = (await api.runtime.sendMessage({
          type: "moksha-list-sites",
        })) as SwapSite[];
        if (current()) {
          setSites(next);
          setError(null);
        }
      } catch (failure) {
        if (current()) setError(String(failure));
      }
    };
    const changed = (changes: unknown, area: string) => {
      if (
        area === "session" ||
        (area === "local" &&
          Object.hasOwn(changes as object, DISABLED_SITES_KEY))
      )
        void refresh();
    };
    const open = () => {
      const opened = api.runtime.connect({ name: SITES_PORT });
      port = opened;
      opened.onMessage.addListener(() => {
        deadline = null;
        void refresh();
      });
      opened.onDisconnect.addListener(() => {
        if (!active || port !== opened) return;
        port = null;
        generation += 1;
        setSites(null);
        setError(null);
        deadline ??= Date.now() + CONNECT_DEADLINE_MS;
        if (Date.now() < deadline) {
          retry = setTimeout(open, CONNECT_RETRY_MS);
          return;
        }
        setError(
          "The extension's background page does not answer. Reload this page to see the swap sites.",
        );
      });
    };
    api.storage.onChanged.addListener(changed);
    open();
    return () => {
      active = false;
      clearTimeout(retry);
      api.storage.onChanged.removeListener(changed);
      port?.disconnect();
    };
  }, []);
  return { sites, error };
}

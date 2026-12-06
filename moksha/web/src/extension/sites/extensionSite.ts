import { extensionApi } from "@/shared/lib/extensionApi";
import { useBrowserSelector } from "@/state/store";
import { selectPreferredSwapSite } from "@/state/browserSettingsSlice";

export function usePreferredSwapSite() {
  const preferred = useBrowserSelector(selectPreferredSwapSite);
  return preferred === null
    ? new URL(import.meta.env.VITE_SITE_URL).origin
    : preferred;
}

export async function openExtensionSite(
  origin: string,
  privateWindow?: boolean,
) {
  const reply = (await extensionApi().runtime.sendMessage({
    type: "moksha-open-site",
    origin,
    privateWindow,
  })) as { ok?: boolean } | undefined;
  if (reply?.ok !== true)
    throw new Error("The extension did not open this website");
}

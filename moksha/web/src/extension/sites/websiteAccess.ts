import { hostPattern } from "../../../firefox/site-policy";
import { extensionApi } from "@/shared/lib/extensionApi";

export interface AccessibleSite {
  origin: string;
  privateWindow: boolean;
  standard: boolean;
}

export function setWebsiteAccess(
  site: AccessibleSite,
  enabled: boolean,
): Promise<void> {
  const api = extensionApi();
  const host =
    enabled && !site.standard
      ? api.permissions.request({ origins: [hostPattern(site.origin)] })
      : Promise.resolve(true);
  return host.then(async (allowed) => {
    if (!allowed)
      throw new Error(
        "Firefox did not give the extension access to this website.",
      );
    await api.runtime.sendMessage({
      type: "moksha-set-site",
      origin: site.origin,
      privateWindow: site.privateWindow,
      enabled,
    });
  });
}

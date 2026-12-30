import { hostPattern } from "../../../firefox/site-policy";
import { BROWSER_NAME } from "@/shared/lib/browserName";
import { extensionApi } from "@/shared/lib/extensionApi";

export interface AccessibleSite {
  origin: string;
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
    if (!allowed) throw new WebsiteAccessDenied(site.origin);
    const answer = (await api.runtime.sendMessage({
      type: "moksha-set-site",
      origin: site.origin,
      enabled,
    })) as { ok?: boolean } | undefined;
    if (answer?.ok !== true)
      throw new Error(
        "The wallet did not answer. Check the site in Settings to see whether access changed.",
      );
  });
}

export class WebsiteAccessDenied extends Error {
  readonly origin: string;

  constructor(origin: string) {
    super(`${BROWSER_NAME} did not give the extension access to this website.`);
    this.origin = origin;
  }
}

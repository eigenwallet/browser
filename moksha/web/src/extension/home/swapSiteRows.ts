import type {
  ConnectedWebsite,
  WebsiteMaker,
  WebsiteSite,
} from "@/state/websitesSlice";
import { ENGINE_STOPPED_TITLE } from "@/features/engine-status/engineStopped";
import { swapSiteKey, type SwapSite } from "@/extension/sites/useSwapSites";

export const SETUP_BLOCKS = "Finish the swap setup in the popup first";

export type SiteState = "setup" | "connected" | "reload" | "closed";

export type SiteAction = "finish" | "swap" | "goToTab" | "open";

type RowBase = {
  key: string;
  standard: boolean;
  state: SiteState;
  maker: WebsiteMaker | "several" | null;
  unreachedTabs: number;
  blocked: string | null;
  primary: boolean;
};

export type SiteLinkRow = RowBase & {
  action: Exclude<SiteAction, "finish">;
  origin: string;
  privateWindow: boolean;
};

export type SetupRow = RowBase & {
  action: "finish";
  origin: string | null;
  privateWindow: boolean | null;
};

export type SwapSiteRow = SiteLinkRow | SetupRow;

export type SwapSetup = {
  site: WebsiteSite | null;
  origin: string | null;
};

const SETUP_ROW_KEY = "setup";

export function swapSiteRows({
  sites,
  connected,
  setup,
  engineRunning,
  defaultOrigin,
  privateContext,
}: {
  sites: SwapSite[];
  connected: ConnectedWebsite[];
  setup: SwapSetup | null;
  engineRunning: boolean;
  defaultOrigin: string;
  privateContext: boolean;
}): SwapSiteRow[] {
  const isDefault = (site: SwapSite) =>
    site.origin === defaultOrigin && site.privateWindow === privateContext;
  const enabled = sites
    .filter((site) => site.enabled)
    .sort((a, b) => Number(isDefault(b)) - Number(isDefault(a)));
  const connection = (site: SwapSite) =>
    connected.find((other) => swapSiteKey(other) === swapSiteKey(site));
  const anyConnected = enabled.some((site) => connection(site) !== undefined);
  const setupSite = setup?.site ?? null;
  const setupKey = setupSite === null ? null : swapSiteKey(setupSite);
  const missing =
    setupSite !== null &&
    !enabled.some((site) => swapSiteKey(site) === setupKey)
      ? [
          {
            origin: setupSite.origin,
            privateWindow: setupSite.privateWindow,
            enabled: true,
            standard: false,
            unreachedTabs: 0,
          },
        ]
      : [];
  const setupRow = {
    state: "setup",
    maker: null,
    action: "finish",
    blocked: engineRunning ? null : ENGINE_STOPPED_TITLE,
    primary: true,
  } as const;
  const rows = [...missing, ...enabled].map((site): SwapSiteRow => {
    const row = {
      key: swapSiteKey(site),
      origin: site.origin,
      privateWindow: site.privateWindow,
      standard: site.standard,
      unreachedTabs: site.unreachedTabs,
    };
    if (row.key === setupKey) return { ...row, ...setupRow };
    let blocked: string | null = null;
    if (!engineRunning) blocked = ENGINE_STOPPED_TITLE;
    else if (setup !== null) blocked = SETUP_BLOCKS;
    const live = connection(site);
    if (live !== undefined)
      return {
        ...row,
        state: "connected",
        maker: siteMaker(live.makers),
        action: "swap",
        blocked,
        primary: true,
      };
    if (site.unreachedTabs > 0)
      return {
        ...row,
        state: "reload",
        maker: null,
        action: "goToTab",
        blocked,
        primary: false,
      };
    return {
      ...row,
      state: "closed",
      maker: null,
      action: "open",
      blocked,
      primary: !anyConnected && isDefault(site),
    };
  });
  if (setup === null || rows.some((row) => row.action === "finish"))
    return rows;
  return [
    {
      key: SETUP_ROW_KEY,
      origin: setup.origin,
      privateWindow: null,
      standard: false,
      unreachedTabs: 0,
      ...setupRow,
    },
    ...rows,
  ];
}

function siteMaker(makers: WebsiteMaker[]): SwapSiteRow["maker"] {
  if (makers.length === 0) return null;
  if (makers.length === 1) return makers[0];
  return "several";
}

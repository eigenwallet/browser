import {
  DIAGNOSTICS_SECTIONS,
  type DiagnosticsSection,
} from "@/features/diagnostics/diagnosticsCommonViews";

export type AppPage =
  | "swap"
  | "history"
  | "transactions"
  | "wallet"
  | "withdraw"
  | "recovery"
  | "settings"
  | "diagnostics";

export type PlainPage = Exclude<AppPage, "settings" | "diagnostics">;

export const SETTINGS_TABS = [
  { tab: "appearance", label: "Appearance" },
  { tab: "bitcoin", label: "Bitcoin" },
  { tab: "monero", label: "Monero" },
  { tab: "sync", label: "Sync servers" },
  { tab: "swap", label: "Swap" },
  { tab: "sites", label: "Sites" },
  { tab: "wallet", label: "Wallet" },
  { tab: "engine", label: "Engine" },
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number]["tab"];

export type Route =
  | { page: PlainPage }
  | { page: "settings"; tab: SettingsTab }
  | { page: "diagnostics"; section: DiagnosticsSection };

export const HOME: Route = { page: "swap" };
export const FIRST_SETTINGS_TAB: Route = {
  page: "settings",
  tab: SETTINGS_TABS[0].tab,
};

export const PAGES: Record<
  AppPage,
  {
    title: string;
    needsWallet?: boolean;
    fullWidth?: boolean;
    back?: Route;
  }
> = {
  swap: { title: "Swap" },
  history: { title: "History", needsWallet: true, fullWidth: true },
  transactions: { title: "Transactions", needsWallet: true, fullWidth: true },
  wallet: { title: "Wallet", needsWallet: true, fullWidth: true },
  withdraw: { title: "Withdraw", needsWallet: true },
  recovery: {
    title: "Seed phrase",
    needsWallet: true,
    back: { page: "wallet" },
  },
  settings: { title: "Settings", back: HOME },
  diagnostics: { title: "Diagnostics", back: HOME },
};

const PLAIN_PAGES = (Object.keys(PAGES) as AppPage[]).filter(
  (page): page is PlainPage => page !== "settings" && page !== "diagnostics",
);

export function routeTabId(route: Route): string | null {
  if (route.page === "recovery") return null;
  if (route.page === "settings") return `tab-settings-${route.tab}`;
  if (route.page === "diagnostics")
    return `tab-diagnostics-${route.section.toLowerCase()}`;
  return `tab-${route.page}`;
}

export function settingsHash(tab: SettingsTab): string {
  return `#settings/${tab}`;
}

export function diagnosticsHash(section: DiagnosticsSection): string {
  return `#diagnostics/${section.toLowerCase()}`;
}

export function routeHash(route: Route): string {
  if (route.page === "swap") return "";
  if (route.page === "settings") return settingsHash(route.tab);
  if (route.page === "diagnostics") return diagnosticsHash(route.section);
  return `#${route.page}`;
}

export function routeHref(route: Route): string {
  return routeHash(route) || "#";
}

export function routeFromHash(hash: string): Route {
  if (hash === "#settings")
    return { page: "settings", tab: SETTINGS_TABS[0].tab };
  const settingsTab = SETTINGS_TABS.find(
    ({ tab }) => hash === settingsHash(tab),
  );
  if (settingsTab !== undefined)
    return { page: "settings", tab: settingsTab.tab };
  if (hash === "#diagnostics")
    return { page: "diagnostics", section: DIAGNOSTICS_SECTIONS[0] };
  const section = DIAGNOSTICS_SECTIONS.find(
    (id) => hash === diagnosticsHash(id),
  );
  if (section !== undefined) return { page: "diagnostics", section };
  const page = PLAIN_PAGES.find((name) => hash === `#${name}`);
  if (page === undefined) return { page: "swap" };
  return { page };
}

export const WALLET: Route = { page: "wallet" };

export function shownRoute(
  route: Route,
  walletScreensEnabled: boolean,
  setupOpen: boolean,
): Route {
  if (route.page === "settings" || route.page === "diagnostics") return route;
  if (setupOpen) return WALLET;
  return PAGES[route.page].needsWallet && !walletScreensEnabled ? HOME : route;
}

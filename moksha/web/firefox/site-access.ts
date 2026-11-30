import { fromWalletTab, PROMPT_PAGE } from "../src/extension/platform/walletTab";
import { hostPattern } from "./site-policy";

export interface SiteFilter {
  origin?: string;
  privateWindow?: boolean;
}

export interface WebsiteHost {
  attach(message: {
    origin: string;
    network: string;
    session: string;
    tabId: number;
    privateWindow: boolean;
  }): Promise<unknown>;
  closeSites(filter?: SiteFilter): void;
}

export interface SiteAccessConfig {
  standardOrigins: string[];
  defaultOrigins?: string[];
  network: string;
  openWallet: (site: { granted: boolean }) => Promise<unknown>;
  websites: Promise<WebsiteHost>;
}

interface Site {
  origin: string;
  privateWindow: boolean;
}

type SiteMessage = Record<string, unknown> | undefined;

const TITLE_LIMIT = 200;

function senderTab(sender: ExtensionSender): ExtensionTab {
  if (sender.tab === undefined)
    throw new Error("Only website tabs can make this request");
  return sender.tab;
}

export function siteOrigin(
  sender: ExtensionSender,
  extensionId: string,
): string {
  if (
    sender.id !== extensionId ||
    sender.tab?.id === undefined ||
    sender.frameId !== 0
  )
    throw new Error("Only top-level website tabs can connect");
  const url = new URL(sender.url!);
  if (!["http:", "https:"].includes(url.protocol))
    throw new Error("Unsupported website origin");
  return url.origin;
}

function websiteOrigin(tab: ExtensionTab): string | null {
  if (tab.url === undefined) return null;
  try {
    const url = new URL(tab.url);
    return ["http:", "https:"].includes(url.protocol) ? url.origin : null;
  } catch {
    return null;
  }
}

export function installSiteAccess(
  {
    standardOrigins,
    defaultOrigins = [],
    network,
    openWallet,
    websites,
  }: SiteAccessConfig,
  api: ExtensionBrowser = browser,
) {
  let updating = Promise.resolve();
  const updatePermissions = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = updating.then(operation);
    updating = result.then(
      () => {},
      () => {},
    );
    return result;
  };
  const promptPage = api.runtime.getURL(PROMPT_PAGE);
  const scope = (privateWindow: boolean) =>
    privateWindow ? "private" : "normal";
  const grantKey = (origin: string, privateWindow: boolean) =>
    `moksha-site:${scope(privateWindow)}:${origin}`;
  const fromWallet = (sender: ExtensionSender) => fromWalletTab(sender, api);
  const keySite = (key: string) => {
    const parts = /^moksha-site:(normal|private):(.+)$/.exec(key);
    return parts === null
      ? null
      : { origin: parts[2], privateWindow: parts[1] === "private" };
  };
  const enabledSites = (all: Record<string, unknown>) =>
    Object.entries(all).flatMap(([key, value]) => {
      const site = keySite(key);
      return site !== null &&
        value === true &&
        !standardOrigins.includes(site.origin)
        ? [site]
        : [];
    });
  const granted = (
    all: Record<string, unknown>,
    origin: string,
    privateWindow: boolean,
  ) =>
    standardOrigins.includes(origin)
      ? all[grantKey(origin, privateWindow)] !== false
      : all[grantKey(origin, privateWindow)] === true;
  async function listSites() {
    const all = await api.storage.session.get(null);
    const sites = new Map<string, Site>(
      standardOrigins.map((origin) => [
        grantKey(origin, false),
        { origin, privateWindow: false },
      ]),
    );
    for (const origin of defaultOrigins)
      sites.set(grantKey(origin, false), { origin, privateWindow: false });
    for (const key of Object.keys(all)) {
      const site = keySite(key);
      if (site !== null && !sites.has(key)) sites.set(key, site);
    }
    return [...sites.values()]
      .map((site) => ({
        ...site,
        enabled: granted(all, site.origin, site.privateWindow),
        standard: standardOrigins.includes(site.origin),
      }))
      .sort(
        (a, b) =>
          a.origin.localeCompare(b.origin) ||
          Number(a.privateWindow) - Number(b.privateWindow),
      );
  }
  async function openSite(origin: unknown, sender: ExtensionSender) {
    if (typeof origin !== "string")
      throw new Error("This website is not in the extension's site list");
    if (!(await listSites()).some((site) => site.origin === origin))
      throw new Error("This website is not in the extension's site list");
    const all = await api.storage.session.get(null);
    const openable = (privateWindow: boolean) =>
      all[grantKey(origin, privateWindow)] !== false;
    const tabs = await api.tabs.query({});
    const tab = tabs.find(
      (tab) =>
        tab.url &&
        new URL(tab.url).origin === origin &&
        openable(tab.incognito === true),
    );
    if (tab) {
      await api.tabs.update(tab.id, { active: true });
      await api.windows.update(tab.windowId, { focused: true });
      return { ok: true };
    }
    const { incognito: privateWindow, windowId } = senderTab(sender);
    if (!openable(privateWindow))
      throw new Error("Enable this website in the extension Settings first");
    const opened = await api.tabs.create(
      sender.url?.split("#")[0] === promptPage
        ? { url: origin, active: true }
        : { url: origin, windowId, active: true },
    );
    await api.windows.update(opened.windowId, { focused: true });
    return { ok: true };
  }
  async function closeConnections(filter: SiteFilter = {}) {
    (await websites).closeSites(filter);
  }

  async function syncContentScripts() {
    const sites = enabledSites(await api.storage.session.get(null));
    const wanted = new Map(
      sites.map(({ origin }) => [
        `moksha-site:${origin}`,
        hostPattern(origin),
      ]),
    );
    const registered = await api.scripting.getRegisteredContentScripts();
    const stale = registered
      .filter(({ id }) => id.startsWith("moksha-site:") && !wanted.has(id))
      .map(({ id }) => id);
    if (stale.length > 0)
      await api.scripting.unregisterContentScripts({ ids: stale });
    const known = new Set(registered.map(({ id }) => id));
    const missing = [...wanted]
      .filter(([id]) => !known.has(id))
      .map(([id, pattern]) => ({
        id,
        matches: [pattern],
        js: ["content.js"],
        runAt: "document_start" as const,
        allFrames: false,
        persistAcrossSessions: false,
      }));
    if (missing.length > 0) await api.scripting.registerContentScripts(missing);
  }

  async function dropUnusedHostPermissions() {
    const needed = new Set(
      enabledSites(await api.storage.session.get(null)).map(({ origin }) =>
        hostPattern(origin),
      ),
    );
    const required = new Set(api.runtime.getManifest().permissions);
    const held = (await api.permissions.getAll()).origins ?? [];
    const unused = held.filter(
      (pattern) => !required.has(pattern) && !needed.has(pattern),
    );
    if (unused.length > 0) await api.permissions.remove({ origins: unused });
  }

  async function attachOpenPages(origin: string, privateWindow: boolean) {
    const tabs = await api.tabs.query({});
    for (const tab of tabs) {
      if (
        websiteOrigin(tab) !== origin ||
        (tab.incognito === true) !== privateWindow
      )
        continue;
      try {
        await api.scripting.executeScript({
          target: { tabId: tab.id, frameIds: [0] },
          files: ["content.js"],
        });
      } catch (error) {
        console.warn(
          "Could not attach the wallet bridge to an existing page",
          error,
        );
      }
    }
  }

  async function setSite(message: Record<string, unknown>) {
    const { origin, privateWindow, enabled } = message;
    if (
      typeof origin !== "string" ||
      typeof privateWindow !== "boolean" ||
      typeof enabled !== "boolean" ||
      new URL(origin).origin !== origin ||
      !["https:", "http:"].includes(new URL(origin).protocol)
    )
      throw new Error("Invalid website permission");
    const standard = standardOrigins.includes(origin);
    if (
      enabled &&
      !standard &&
      !(await api.permissions.contains({ origins: [hostPattern(origin)] }))
    )
      throw new Error(
        "Firefox has not given the extension access to this website",
      );
    await api.storage.session.set({ [grantKey(origin, privateWindow)]: enabled });
    if (!enabled) {
      await closeConnections({ origin, privateWindow });
      await dropUnusedHostPermissions();
    }
    await syncContentScripts();
    if (enabled && !standard) await attachOpenPages(origin, privateWindow);
    return { ok: true };
  }
  const isGranted = async (origin: string, sender: ExtensionSender) =>
    granted(
      await api.storage.session.get(null),
      origin,
      senderTab(sender).incognito === true,
    );

  async function listOpenTabs(sender: ExtensionSender) {
    const privateWindow = senderTab(sender).incognito === true;
    const all = await api.storage.session.get(null);
    const sites = new Map<string, { origin: string; title: string; tabs: number }>();
    for (const tab of await api.tabs.query({})) {
      const origin = websiteOrigin(tab);
      if (origin === null || (tab.incognito === true) !== privateWindow)
        continue;
      const site = sites.get(origin);
      if (site === undefined)
        sites.set(origin, {
          origin,
          title: (tab.title ?? "").slice(0, TITLE_LIMIT),
          tabs: 1,
        });
      else site.tabs += 1;
    }
    return [...sites.values()]
      .map((site) => ({
        ...site,
        enabled: granted(all, site.origin, privateWindow),
        standard: standardOrigins.includes(site.origin),
      }))
      .sort((a, b) => a.origin.localeCompare(b.origin));
  }

  async function connect(
    message: Record<string, unknown>,
    sender: ExtensionSender,
  ) {
    const origin = siteOrigin(sender, api.runtime.id);
    if (
      message.network !== network ||
      typeof message.session !== "string" ||
      message.session.length > 100
    )
      throw new Error("Invalid website connection request");
    if (!(await isGranted(origin, sender)))
      return { state: "permission_required" };
    const host = await websites;
    const { attached } = await updatePermissions(async () => {
      const all = await api.storage.session.get(null);
      const privateWindow = senderTab(sender).incognito === true;
      if (!granted(all, origin, privateWindow))
        throw new Error("Website access was revoked");
      const key = grantKey(origin, privateWindow);
      if (standardOrigins.includes(origin) && all[key] === undefined)
        await api.storage.session.set({ [key]: true });
      return {
        attached: host.attach({
          origin,
          network,
          session: message.session as string,
          tabId: senderTab(sender).id,
          privateWindow,
        }),
      };
    });
    return attached;
  }

  api.permissions.onRemoved.addListener(() => {
    void updatePermissions(async () => {
      const sites = enabledSites(await api.storage.session.get(null));
      const revoked = [];
      for (const site of sites)
        if (
          !(await api.permissions.contains({
            origins: [hostPattern(site.origin)],
          }))
        )
          revoked.push(site);
      if (revoked.length === 0) return;
      await api.storage.session.set(
        Object.fromEntries(
          revoked.map((site) => [
            grantKey(site.origin, site.privateWindow),
            false,
          ]),
        ),
      );
      for (const site of revoked) await closeConnections(site);
      await syncContentScripts();
    }).catch(console.error);
  });

  void updatePermissions(async () => {
    await dropUnusedHostPermissions();
    await syncContentScripts();
  }).catch(console.error);

  api.runtime.onMessage.addListener((message: SiteMessage, sender) => {
    if (message?.type === "moksha-open-site") {
      if (!fromWallet(sender))
        return Promise.reject(
          new Error("Only the extension's wallet can open a website"),
        );
      return openSite(message.origin, sender);
    }
    if (message?.type === "moksha-list-sites" && fromWallet(sender))
      return listSites();
    if (message?.type === "moksha-list-open-tabs" && fromWallet(sender))
      return listOpenTabs(sender);
    if (message?.type === "moksha-set-site" && fromWallet(sender))
      return updatePermissions(() => setSite(message));
    if (message?.type === "moksha-site-connect")
      return connect(message, sender);
    if (message?.type === "moksha-open-wallet") {
      return (async () => {
        const origin = siteOrigin(sender, api.runtime.id);
        const accessible =
          standardOrigins.includes(origin) || (await isGranted(origin, sender));
        if (!accessible)
          throw new Error(
            "Enable this website in the extension Settings first",
          );
        await openWallet({ granted: await isGranted(origin, sender) });
      })();
    }
    if (message?.type === "moksha-disconnect-sites" && fromWallet(sender)) {
      return updatePermissions(async () => {
        const sites = await listSites();
        await api.storage.session.set(
          Object.fromEntries(
            sites.flatMap((site) =>
              (site.standard ? [false, true] : [site.privateWindow]).map(
                (privateWindow) => [grantKey(site.origin, privateWindow), false],
              ),
            ),
          ),
        );
        await closeConnections();
        await dropUnusedHostPermissions();
        await syncContentScripts();
        return { ok: true };
      });
    }
    return undefined;
  });
}

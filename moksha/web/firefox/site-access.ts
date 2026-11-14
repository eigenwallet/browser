import { fromWalletTab, PROMPT_PAGE } from "../src/walletTab";
import { siteAllowed } from "./site-policy";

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
  defaultSites?: { origin: string; url: string }[];
  network: string;
  openWallet: (site: { granted: boolean }) => Promise<unknown>;
  development: boolean;
  websites: Promise<WebsiteHost>;
}

interface Site {
  origin: string;
  url: string;
  privateWindow: boolean;
}

interface PendingRequest {
  id: string;
  origin: string;
  privateWindow: boolean;
  session: string;
  tabId: number;
  expires: number;
  windowId?: number;
}

type SiteMessage = Record<string, unknown> | undefined;

function senderTab(sender: ExtensionSender): ExtensionTab {
  if (sender.tab === undefined)
    throw new Error("Only website tabs can make this request");
  return sender.tab;
}

export function siteOrigin(
  sender: ExtensionSender,
  extensionId: string,
  origins: readonly string[],
  development: boolean,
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
  if (!siteAllowed(url.origin, origins, development))
    throw new Error("This build does not allow access from this website");
  return url.origin;
}

export function installSiteAccess(
  {
    standardOrigins,
    defaultSites = [],
    network,
    openWallet,
    development,
    websites,
  }: SiteAccessConfig,
  api: ExtensionBrowser = browser,
) {
  const pendingKey = "moksha-site-pending";
  let updating = Promise.resolve();
  const updatePermissions = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = updating.then(operation);
    updating = result.then(
      () => {},
      () => {},
    );
    return result;
  };
  const permissionPage = api.runtime.getURL("site-permission.html");
  const promptPage = api.runtime.getURL(PROMPT_PAGE);
  const scope = (privateWindow: boolean) =>
    privateWindow ? "private" : "normal";
  const seenKey = (origin: string, privateWindow: boolean) =>
    `moksha-site-seen:${scope(privateWindow)}:${origin}`;
  const disabledKey = (origin: string, privateWindow: boolean) =>
    `moksha-site-disabled:${scope(privateWindow)}:${origin}`;
  const fromWallet = (sender: ExtensionSender) => fromWalletTab(sender, api);
  const pendingRequest = async () =>
    (await api.storage.session.get(pendingKey))[pendingKey] as
      PendingRequest | undefined;
  const granted = (
    all: Record<string, unknown>,
    origin: string,
    privateWindow: boolean,
  ) =>
    siteAllowed(origin, standardOrigins, development) &&
    all[disabledKey(origin, privateWindow)] !== true &&
    (standardOrigins.includes(origin) ||
      all[grantKey(origin, privateWindow)] === true);
  async function listSites() {
    const all = await api.storage.session.get(null);
    const sites = new Map<string, Site>(
      standardOrigins.map((origin) => [
        seenKey(origin, false),
        { origin, url: origin, privateWindow: false },
      ]),
    );
    for (const site of defaultSites)
      sites.set(seenKey(site.origin, false), { ...site, privateWindow: false });
    for (const [key, value] of Object.entries(all)) {
      const site = value as Site;
      if (
        key.startsWith("moksha-site-seen:") &&
        siteAllowed(site.origin, standardOrigins, development)
      )
        sites.set(key, site);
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
    if (
      typeof origin !== "string" ||
      !siteAllowed(origin, standardOrigins, development)
    )
      throw new Error("This build does not allow opening this website");
    const all = await api.storage.session.get(null);
    const openable = (privateWindow: boolean) =>
      all[disabledKey(origin, privateWindow)] !== true;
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
    const site = (await listSites()).find(
      (entry) =>
        entry.origin === origin && entry.privateWindow === privateWindow,
    );
    const url = site ? site.url : origin;
    const opened = await api.tabs.create(
      sender.url?.split("#")[0] === promptPage
        ? { url, active: true }
        : { url, windowId, active: true },
    );
    await api.windows.update(opened.windowId, { focused: true });
    return { ok: true };
  }
  async function closeConnections(filter: SiteFilter = {}) {
    (await websites).closeSites(filter);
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
    if (!siteAllowed(origin, standardOrigins, development))
      throw new Error("This build does not allow access from this website");
    const all = await api.storage.session.get(null);
    if (
      all[seenKey(origin, privateWindow)] === undefined &&
      !standardOrigins.includes(origin)
    )
      throw new Error("This website has not requested access");
    await api.storage.session.set({
      [grantKey(origin, privateWindow)]: enabled,
      [disabledKey(origin, privateWindow)]: !enabled,
      [seenKey(origin, privateWindow)]: {
        origin,
        url:
          (all[seenKey(origin, privateWindow)] as Site | undefined)?.url ??
          origin,
        privateWindow,
      },
    });
    if (!enabled) await closeConnections({ origin, privateWindow });
    const pending = await pendingRequest();
    if (pending?.origin === origin && pending.privateWindow === privateWindow)
      await finishPending(pending, enabled);
    return { ok: true };
  }
  const grantKey = (origin: string, privateWindow: boolean) =>
    `moksha-site:${privateWindow ? "private" : "normal"}:${origin}`;
  const isGranted = async (origin: string, sender: ExtensionSender) =>
    granted(
      await api.storage.session.get(null),
      origin,
      senderTab(sender).incognito === true,
    );

  async function finishPending(pending: PendingRequest, allowed: boolean) {
    await api.storage.session.remove([pendingKey]);
    if (allowed)
      await api.storage.session.set({
        [grantKey(pending.origin, pending.privateWindow)]: true,
      });
    void api.tabs
      .sendMessage(
        pending.tabId,
        {
          type: "moksha-site-access-result",
          session: pending.session,
          allowed,
        },
        { frameId: 0 },
      )
      .catch(console.error);
    if (pending.windowId !== undefined)
      void api.windows.remove(pending.windowId).catch(console.error);
  }

  api.windows.onRemoved.addListener((windowId) => {
    void updatePermissions(async () => {
      const pending = await pendingRequest();
      if (pending?.windowId === windowId) await finishPending(pending, false);
    }).catch(console.error);
  });

  async function authorize(
    origin: string,
    sender: ExtensionSender,
    session: string,
  ) {
    const tab = senderTab(sender);
    const privateWindow = tab.incognito === true;
    await api.storage.session.set({
      [seenKey(origin, privateWindow)]: {
        origin,
        url: origin + new URL(sender.url!).pathname,
        privateWindow,
      },
    });
    if (await isGranted(origin, sender)) return true;
    if (
      (await api.storage.session.get(disabledKey(origin, privateWindow)))[
        disabledKey(origin, privateWindow)
      ] === true
    )
      throw new Error(
        "Website access is disabled. Enable it in the extension Settings.",
      );
    const previous = await pendingRequest();
    if (previous && previous.expires > Date.now()) {
      if (
        previous.tabId === tab.id &&
        previous.origin === origin &&
        previous.privateWindow === privateWindow
      ) {
        await api.storage.session.set({
          [pendingKey]: { ...previous, session },
        });
        return false;
      }
      throw new Error(
        "Another website is waiting for access. Finish that request, then reconnect.",
      );
    }
    const id = crypto.randomUUID();
    const pending: PendingRequest = {
      id,
      origin,
      privateWindow,
      session,
      tabId: tab.id,
      expires: Date.now() + 120_000,
    };
    await api.storage.session.set({ [pendingKey]: pending });
    try {
      const prompt = await api.windows.create({
        url: `${permissionPage}?request=${id}`,
        type: "popup",
        width: 620,
        height: 640,
        incognito: privateWindow,
      });
      await api.storage.session.set({
        [pendingKey]: { ...pending, windowId: prompt.id },
      });
    } catch (error) {
      await api.storage.session.remove([pendingKey]);
      throw error;
    }
    return false;
  }

  async function connect(
    message: Record<string, unknown>,
    sender: ExtensionSender,
  ) {
    const origin = siteOrigin(
      sender,
      api.runtime.id,
      standardOrigins,
      development,
    );
    if (
      message.network !== network ||
      typeof message.session !== "string" ||
      message.session.length > 100
    )
      throw new Error("Invalid website connection request");
    if (message.probe === true) {
      const all = await api.storage.session.get(null);
      const privateWindow = senderTab(sender).incognito === true;
      if (!granted(all, origin, privateWindow)) {
        const pending = all[pendingKey] as PendingRequest | undefined;
        return {
          state:
            pending?.origin === origin &&
            pending.privateWindow === privateWindow &&
            pending.expires > Date.now()
              ? "permission_pending"
              : "permission_required",
        };
      }
    } else if (
      !(await updatePermissions(() =>
        authorize(origin, sender, message.session as string),
      ))
    ) {
      return { pending: true, state: "permission_pending" };
    }
    const host = await websites;
    const { attached } = await updatePermissions(async () => {
      if (!(await isGranted(origin, sender)))
        throw new Error("Website access was revoked");
      return {
        attached: host.attach({
          origin,
          network,
          session: message.session as string,
          tabId: senderTab(sender).id,
          privateWindow: senderTab(sender).incognito === true,
        }),
      };
    });
    return attached;
  }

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
    if (message?.type === "moksha-set-site" && fromWallet(sender))
      return updatePermissions(() => setSite(message));
    if (message?.type === "moksha-site-connect")
      return connect(message, sender);
    if (message?.type === "moksha-open-wallet") {
      return (async () => {
        const origin = siteOrigin(
          sender,
          api.runtime.id,
          standardOrigins,
          development,
        );
        const privateWindow = senderTab(sender).incognito === true;
        await api.storage.session.set({
          [seenKey(origin, privateWindow)]: {
            origin,
            url: origin + new URL(sender.url!).pathname,
            privateWindow,
          },
        });
        await openWallet({ granted: await isGranted(origin, sender) });
      })();
    }
    if (message?.type === "moksha-disconnect-sites" && fromWallet(sender)) {
      return updatePermissions(async () => {
        const all = await api.storage.session.get(null);
        await api.storage.session.remove(
          Object.keys(all).filter((key) => key.startsWith("moksha-site:")),
        );
        const sites = await listSites();
        await api.storage.session.set(
          Object.fromEntries(
            sites.flatMap((site) =>
              (site.standard ? [false, true] : [site.privateWindow]).map(
                (privateWindow) => [
                  disabledKey(site.origin, privateWindow),
                  true,
                ],
              ),
            ),
          ),
        );
        await closeConnections();
        const pending = await pendingRequest();
        if (pending) await finishPending(pending, false);
        return { ok: true };
      });
    }
    if (message?.type !== "moksha-site-decision") return undefined;
    if (
      sender.id !== api.runtime.id ||
      sender.url !== `${permissionPage}?request=${message.id}`
    )
      return Promise.reject(
        new Error("Site decisions must come from the extension prompt"),
      );
    return updatePermissions(async () => {
      const pending = await pendingRequest();
      if (
        !pending ||
        pending.id !== message.id ||
        pending.expires <= Date.now()
      )
        throw new Error(
          "This connection request has expired. Reconnect from the website.",
        );
      if (message.action === "inspect")
        return {
          origin: pending.origin,
          standard: standardOrigins.includes(pending.origin),
        };
      if (message.action !== "allow" && message.action !== "deny")
        throw new Error("Invalid connection decision");
      await finishPending(pending, message.action === "allow");
      return { ok: true };
    });
  });
}

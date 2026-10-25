import { siteAllowed } from "./site-policy.js";

export function siteOrigin(sender, extensionId, origins, development) {
  if (
    sender.id !== extensionId ||
    sender.tab?.id === undefined ||
    sender.frameId !== 0
  )
    throw new Error("Only top-level website tabs can connect");
  const url = new URL(sender.url);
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
  },
  api = browser,
) {
  const pendingKey = "moksha-site-pending";
  let updating = Promise.resolve();
  const updatePermissions = (operation) => {
    const result = updating.then(operation);
    updating = result.then(
      () => {},
      () => {},
    );
    return result;
  };
  const permissionPage = api.runtime.getURL("site-permission.html");
  const walletPage = api.runtime.getURL("index.html");
  const scope = (privateWindow) => (privateWindow ? "private" : "normal");
  const seenKey = (origin, privateWindow) =>
    `moksha-site-seen:${scope(privateWindow)}:${origin}`;
  const disabledKey = (origin, privateWindow) =>
    `moksha-site-disabled:${scope(privateWindow)}:${origin}`;
  const fromManager = (sender) => fromWallet(sender);
  const granted = (all, origin, privateWindow) =>
    siteAllowed(origin, standardOrigins, development) &&
    all[disabledKey(origin, privateWindow)] !== true &&
    (standardOrigins.includes(origin) ||
      all[grantKey(origin, privateWindow)] === true);
  async function listSites() {
    const all = await api.storage.session.get(null);
    const sites = new Map(
      standardOrigins.map((origin) => [
        seenKey(origin, false),
        { origin, url: origin, privateWindow: false },
      ]),
    );
    for (const site of defaultSites)
      sites.set(seenKey(site.origin, false), { ...site, privateWindow: false });
    for (const [key, site] of Object.entries(all)) {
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
  async function openSite(origin, sender) {
    if (
      typeof origin !== "string" ||
      !siteAllowed(origin, standardOrigins, development)
    )
      throw new Error("This build does not allow opening this website");
    const all = await api.storage.session.get(null);
    const openable = (privateWindow) =>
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
    const privateWindow = sender.tab.incognito === true;
    if (!openable(privateWindow))
      throw new Error("Enable this website in the extension Settings first");
    const site = (await listSites()).find(
      (entry) =>
        entry.origin === origin && entry.privateWindow === privateWindow,
    );
    const url = site ? site.url : origin;
    await api.tabs.create({ url, windowId: sender.tab.windowId, active: true });
    await api.windows.update(sender.tab.windowId, { focused: true });
    return { ok: true };
  }
  async function closeConnections(filter = {}) {
    (await websites).closeSites(filter);
  }
  async function setSite(message) {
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
        url: all[seenKey(origin, privateWindow)]?.url ?? origin,
        privateWindow,
      },
    });
    if (!enabled) await closeConnections({ origin, privateWindow });
    const pending = (await api.storage.session.get(pendingKey))[pendingKey];
    if (pending?.origin === origin && pending.privateWindow === privateWindow)
      await finishPending(pending, enabled);
    return { ok: true };
  }
  const grantKey = (origin, privateWindow) =>
    `moksha-site:${privateWindow ? "private" : "normal"}:${origin}`;
  const fromWallet = (sender) =>
    sender.id === api.runtime.id &&
    sender.url?.split("#")[0] === walletPage &&
    sender.tab?.id !== undefined;
  const isGranted = async (origin, sender) =>
    granted(
      await api.storage.session.get(null),
      origin,
      sender.tab.incognito === true,
    );

  async function finishPending(pending, allowed) {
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
  }

  api.windows.onRemoved.addListener((windowId) => {
    void updatePermissions(async () => {
      const pending = (await api.storage.session.get(pendingKey))[pendingKey];
      if (pending?.windowId === windowId) await finishPending(pending, false);
    }).catch(console.error);
  });

  async function authorize(origin, sender, session) {
    const privateWindow = sender.tab.incognito === true;
    await api.storage.session.set({
      [seenKey(origin, privateWindow)]: {
        origin,
        url: origin + new URL(sender.url).pathname,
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
    const previous = (await api.storage.session.get(pendingKey))[pendingKey];
    if (previous && previous.expires > Date.now()) {
      if (
        previous.tabId === sender.tab.id &&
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
    const pending = {
      id,
      origin,
      privateWindow,
      session,
      tabId: sender.tab.id,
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

  async function connect(message, sender) {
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
      if (!granted(all, origin, sender.tab.incognito === true)) {
        const pending = all[pendingKey];
        return {
          state:
            pending?.origin === origin && pending.expires > Date.now()
              ? "permission_pending"
              : "permission_required",
        };
      }
    } else if (
      !(await updatePermissions(() =>
        authorize(origin, sender, message.session),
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
          session: message.session,
          tabId: sender.tab.id,
          privateWindow: sender.tab.incognito === true,
        }),
      };
    });
    return attached;
  }

  api.runtime.onMessage.addListener((message, sender) => {
    if (message?.type === "moksha-open-site" && fromWallet(sender))
      return openSite(message.origin, sender);
    if (message?.type === "moksha-list-sites" && fromManager(sender))
      return listSites();
    if (message?.type === "moksha-set-site" && fromManager(sender))
      return updatePermissions(() => setSite(message, sender));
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
        await api.storage.session.set({
          [seenKey(origin, sender.tab.incognito === true)]: {
            origin,
            url: origin + new URL(sender.url).pathname,
            privateWindow: sender.tab.incognito === true,
          },
        });
        await openWallet();
      })();
    }
    if (message?.type === "moksha-disconnect-sites" && fromManager(sender)) {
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
                (privateWindow) => [disabledKey(site.origin, privateWindow), true],
              ),
            ),
          ),
        );
        await closeConnections();
        const pending = (await api.storage.session.get(pendingKey))[pendingKey];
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
      const pending = (await api.storage.session.get(pendingKey))[pendingKey];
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

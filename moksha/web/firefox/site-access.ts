import { parseWidgetMaker } from "../src/makerConfig";
import {
  fromWalletUi,
  PROMPT_PAGE,
} from "../src/extension/platform/walletTab";
import type { SiteFilter, WidgetRegistration } from "../src/widgetHost";
import {
  WIDGET_NONCE,
  WIDGET_PAGE,
  WIDGET_PORT,
  WIDGET_REFUSED,
  WIDGET_REGISTER,
  WIDGET_RETRY,
  WIDGET_THEMES,
  type WidgetTheme,
} from "../src/widgetProtocol";
import {
  DISABLED_SITES_KEY,
  hostPattern,
  siteAllowed,
  siteGrantable,
  SITES_PORT,
} from "./site-policy";

export type { SiteFilter };

export interface WidgetHost {
  serve(port: ExtensionPort, registration: WidgetRegistration): void;
  closeSites(filter?: SiteFilter): void;
}

export interface SiteAccessConfig {
  standardOrigins: string[];
  defaultOrigins?: string[];
  network: string;
  development: boolean;
  grantLoopback: boolean;
  widgets: Promise<WidgetHost>;
  reportFailure(origin: string | null, error: unknown): Promise<void>;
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

export const REGISTRATION_LIFETIME_MS = 10_000;
const WAITING_PER_TAB = 64;

function randomId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

class WidgetRefused extends Error {
  readonly retry: boolean;
  constructor(message: string, retry: boolean) {
    super(message);
    this.retry = retry;
  }
}

export function createWidgetRegistry(now: () => number = Date.now) {
  const waiting = new Map<
    string,
    { registration: WidgetRegistration; expires: number }
  >();
  const dropExpired = () => {
    for (const [nonce, { expires }] of waiting)
      if (expires <= now()) waiting.delete(nonce);
  };
  return {
    register(
      site: Omit<WidgetRegistration, "nonce">,
    ): { nonce: string } | { wait: number } {
      dropExpired();
      const tabExpiries = [...waiting.values()]
        .filter(({ registration }) => registration.tabId === site.tabId)
        .map(({ expires }) => expires);
      if (tabExpiries.length >= WAITING_PER_TAB)
        return { wait: Math.min(...tabExpiries) - now() };
      const nonce = randomId();
      waiting.set(nonce, {
        registration: { ...site, nonce },
        expires: now() + REGISTRATION_LIFETIME_MS,
      });
      return { nonce };
    },
    claim(nonce: unknown, tabId: number): WidgetRegistration {
      dropExpired();
      if (typeof nonce !== "string" || !WIDGET_NONCE.test(nonce))
        throw new Error("The widget frame presented no nonce");
      const entry = waiting.get(nonce);
      if (entry === undefined)
        throw new WidgetRefused(
          "The widget's nonce is unknown, used or expired",
          true,
        );
      if (entry.registration.tabId !== tabId)
        throw new WidgetRefused(
          "The widget's nonce belongs to another tab",
          false,
        );
      waiting.delete(nonce);
      return entry.registration;
    },
  };
}

function widgetFrameTab(
  sender: ExtensionSender | undefined,
  api: ExtensionBrowser,
): number {
  if (
    sender?.id !== api.runtime.id ||
    sender.url?.split("#")[0] !== api.runtime.getURL(WIDGET_PAGE) ||
    sender.tab?.id === undefined ||
    sender.frameId === undefined ||
    sender.frameId === 0
  )
    throw new Error("Only a framed swap widget can use the widget port");
  return sender.tab.id;
}

export function installSiteAccess(
  {
    standardOrigins,
    defaultOrigins = [],
    network,
    development,
    grantLoopback,
    widgets,
    reportFailure,
  }: SiteAccessConfig,
  api: ExtensionBrowser = browser,
) {
  const registry = createWidgetRegistry();
  const unreached = new Map<number, Site>();
  const settingsPorts = new Set<ExtensionPort>();
  let changes = 0;
  const tabChanged = new Map<number, number>();
  const siteChanged = new Map<string, number>();
  let attaching = 0;
  const backgroundSession = randomId();
  const promptPage = api.runtime.getURL(PROMPT_PAGE);
  const scope = (privateWindow: boolean) =>
    privateWindow ? "private" : "normal";
  const seenKey = (origin: string, privateWindow: boolean) =>
    `moksha-site-seen:${scope(privateWindow)}:${origin}`;
  const disabledKey = (origin: string, privateWindow: boolean) =>
    `${scope(privateWindow)}:${origin}`;
  const grantKey = (origin: string, privateWindow: boolean) =>
    `moksha-site:${scope(privateWindow)}:${origin}`;
  const sameSite = (a: Site, b: Site) =>
    a.origin === b.origin && a.privateWindow === b.privateWindow;
  const keySite = (key: string) => {
    const parts = /^moksha-site:(normal|private):(.+)$/.exec(key);
    return parts === null
      ? null
      : { origin: parts[2], privateWindow: parts[1] === "private" };
  };
  const builtIn = (origin: string) =>
    siteAllowed(origin, standardOrigins, development && !grantLoopback);
  const grantable = (origin: string) => siteGrantable(origin, grantLoopback);
  const enabledSites = (session: Record<string, unknown>) =>
    Object.entries(session).flatMap(([key, value]) => {
      const site = keySite(key);
      return site !== null && value === true && !builtIn(site.origin)
        ? [site]
        : [];
    });
  const enabled = (
    session: Record<string, unknown>,
    disabled: ReadonlySet<string>,
    origin: string,
    privateWindow: boolean,
  ) =>
    builtIn(origin)
      ? !disabled.has(disabledKey(origin, privateWindow))
      : grantable(origin) && session[grantKey(origin, privateWindow)] === true;
  const hasAccess = async (origin: string, privateWindow: boolean) =>
    enabled(
      await api.storage.session.get(null),
      await disabledSites(),
      origin,
      privateWindow,
    );
  let updating = Promise.resolve();
  const updateAccess = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = updating.then(operation);
    updating = result.then(
      () => {},
      () => {},
    );
    return result;
  };
  const fromWallet = (sender: ExtensionSender) => fromWalletUi(sender, api);
  const siteIs =
    (origin: string, privateWindow: boolean) =>
    (tabOrigin: string, tabPrivate: boolean) =>
      tabOrigin === origin && tabPrivate === privateWindow;
  const disabledSites = async () => {
    const stored =
      (await api.storage.local.get(DISABLED_SITES_KEY))[DISABLED_SITES_KEY] ??
      [];
    if (
      !Array.isArray(stored) ||
      !stored.every((key) => typeof key === "string")
    )
      throw new Error("The stored website settings are not readable");
    return new Set<string>(stored);
  };

  function tellSettings() {
    for (const port of settingsPorts)
      try {
        port.postMessage({ type: "moksha-sites-changed" });
      } catch (error) {
        console.error(
          "Could not tell the Settings about a tab to reload",
          error,
        );
      }
  }

  function tabChange(tabId: number) {
    if (attaching > 0) tabChanged.set(tabId, ++changes);
    if (unreached.delete(tabId)) tellSettings();
  }

  function siteChange(site: Site) {
    if (attaching > 0)
      siteChanged.set(disabledKey(site.origin, site.privateWindow), ++changes);
    const tabs = [...unreached].filter(([, tabSite]) =>
      sameSite(tabSite, site),
    );
    for (const [tabId] of tabs) unreached.delete(tabId);
    if (tabs.length > 0) tellSettings();
  }

  function attachEnded() {
    attaching -= 1;
    if (attaching > 0) return;
    tabChanged.clear();
    siteChanged.clear();
  }

  async function listSites() {
    const seen = await api.storage.session.get(null);
    const disabled = await disabledSites();
    const sites = new Map<string, Site>(
      standardOrigins.map((origin) => [
        seenKey(origin, false),
        { origin, privateWindow: false },
      ]),
    );
    for (const origin of defaultOrigins)
      sites.set(seenKey(origin, false), { origin, privateWindow: false });
    for (const key of Object.keys(seen)) {
      const site = keySite(key);
      if (site !== null && !builtIn(site.origin))
        sites.set(seenKey(site.origin, site.privateWindow), site);
    }
    const shown = Object.entries(seen).flatMap(([key, value]) =>
      key.startsWith("moksha-site-seen:") ? [value as Site] : [],
    );
    for (const site of [...shown, ...unreached.values()]) {
      const row = seenKey(site.origin, site.privateWindow);
      if (builtIn(site.origin) || sites.has(row)) sites.set(row, site);
    }
    const tabSites = [...unreached.values()];
    return [...sites.values()]
      .map((site) => {
        const on = enabled(seen, disabled, site.origin, site.privateWindow);
        return {
          ...site,
          enabled: on,
          standard: builtIn(site.origin),
          unreachedTabs: on
            ? tabSites.filter((tabSite) => sameSite(tabSite, site)).length
            : 0,
        };
      })
      .sort(
        (a, b) =>
          a.origin.localeCompare(b.origin) ||
          Number(a.privateWindow) - Number(b.privateWindow),
      );
  }

  async function openSite(
    origin: unknown,
    windowKind: unknown,
    sender: ExtensionSender,
  ) {
    if (typeof origin !== "string") throw new Error("Invalid website to open");
    if (windowKind !== undefined && typeof windowKind !== "boolean")
      throw new Error("Invalid window kind to open");
    const session = await api.storage.session.get(null);
    const disabled = await disabledSites();
    const openable = (privateWindow: boolean) =>
      enabled(session, disabled, origin, privateWindow);
    const tabs = await api.tabs.query({});
    const tab = tabs.find(
      (tab) =>
        tab.url &&
        new URL(tab.url).origin === origin &&
        (windowKind === undefined || (tab.incognito === true) === windowKind) &&
        openable(tab.incognito === true),
    );
    if (tab) {
      await api.tabs.update(tab.id, { active: true });
      await api.windows.update(tab.windowId, { focused: true });
      return { ok: true };
    }
    const { incognito, windowId } = senderTab(sender);
    const privateWindow = windowKind ?? incognito === true;
    if (!openable(privateWindow))
      throw new Error("Enable this website in the extension Settings first");
    if (privateWindow !== (incognito === true)) {
      const window = (
        await api.windows.getAll({ windowTypes: ["normal"] })
      ).find((window) => window.incognito === privateWindow);
      if (window?.id === undefined) {
        await api.windows.create({ url: origin, incognito: privateWindow });
        return { ok: true };
      }
      await api.tabs.create({ url: origin, windowId: window.id, active: true });
      await api.windows.update(window.id, { focused: true });
      return { ok: true };
    }
    const opened = await api.tabs.create(
      sender.url?.split("#")[0] === promptPage
        ? { url: origin, active: true }
        : { url: origin, windowId, active: true },
    );
    await api.windows.update(opened.windowId, { focused: true });
    return { ok: true };
  }

  async function syncContentScripts() {
    const sites = enabledSites(await api.storage.session.get(null));
    const wanted = new Map(
      sites.map(({ origin }) => [`moksha-site:${origin}`, hostPattern(origin)]),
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

  async function attachOpenPages(
    wanted: (origin: string, privateWindow: boolean) => boolean,
  ) {
    const listed = changes;
    const changedSince = (mark: number | undefined) =>
      mark !== undefined && mark > listed;
    attaching += 1;
    try {
      for (const tab of await api.tabs.query({})) {
        const origin = websiteOrigin(tab);
        const privateWindow = tab.incognito === true;
        if (
          origin === null ||
          tab.discarded === true ||
          !wanted(origin, privateWindow)
        )
          continue;
        const site = { origin, privateWindow };
        const loading = tab.status === "loading";
        attaching += 1;
        void attachPage(tab).then(attachEnded, (error: unknown) => {
          if (
            !loading &&
            !changedSince(tabChanged.get(tab.id)) &&
            !changedSince(siteChanged.get(disabledKey(origin, privateWindow)))
          ) {
            unreached.set(tab.id, site);
            tellSettings();
          }
          attachEnded();
          const failure = new Error(
            `The swap widget did not reach the open page in tab ${tab.id}. ${String(error)}`,
          );
          return reportFailure(privateWindow ? null : origin, failure).catch(
            (reportError: unknown) => console.error(failure, reportError),
          );
        });
      }
    } finally {
      attachEnded();
    }
  }

  async function attachPage(tab: ExtensionTab) {
    const retried = await api.tabs
      .sendMessage(
        tab.id,
        { type: WIDGET_RETRY, session: backgroundSession },
        { frameId: 0 },
      )
      .then(
        (answer) => answer === true,
        () => false,
      );
    if (retried) return;
    await api.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] },
      files: ["content.js"],
    });
  }

  async function setSwitch(
    origin: string,
    privateWindow: boolean,
    enabled: boolean,
  ) {
    const sites = await disabledSites();
    if (enabled) sites.delete(disabledKey(origin, privateWindow));
    else sites.add(disabledKey(origin, privateWindow));
    await api.storage.local.set({ [DISABLED_SITES_KEY]: [...sites] });
    if (!enabled) (await widgets).closeSites({ origin, privateWindow });
  }

  async function setGrant(
    origin: string,
    privateWindow: boolean,
    granted: boolean,
  ) {
    if (!grantable(origin))
      throw new Error("Only an HTTPS website can be enabled");
    if (
      granted &&
      !(await api.permissions.contains({ origins: [hostPattern(origin)] }))
    )
      throw new Error(
        "Firefox has not given the extension access to this website",
      );
    await api.storage.session.set({
      [grantKey(origin, privateWindow)]: granted,
    });
    if (!granted) {
      (await widgets).closeSites({ origin, privateWindow });
      await dropUnusedHostPermissions();
    }
    await syncContentScripts();
  }

  async function listOpenTabs(sender: ExtensionSender) {
    const privateWindow = senderTab(sender).incognito === true;
    const session = await api.storage.session.get(null);
    const disabled = await disabledSites();
    const sites = new Map<
      string,
      { origin: string; title: string; tabs: number }
    >();
    for (const tab of await api.tabs.query({})) {
      const origin = websiteOrigin(tab);
      if (
        origin === null ||
        (tab.incognito === true) !== privateWindow ||
        !(builtIn(origin) || grantable(origin))
      )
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
        enabled: enabled(session, disabled, site.origin, privateWindow),
        standard: builtIn(site.origin),
      }))
      .sort((a, b) => a.origin.localeCompare(b.origin));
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
    await updateAccess(async () => {
      siteChange({ origin, privateWindow });
      if (builtIn(origin)) return setSwitch(origin, privateWindow, enabled);
      try {
        await setGrant(origin, privateWindow, enabled);
      } catch (error) {
        await dropUnusedHostPermissions().catch((cleanup: unknown) => {
          throw new AggregateError(
            [error, cleanup],
            `${String(error)}. The host permission was not given back.`,
          );
        });
        throw error;
      }
    });
    if (enabled)
      attachOpenPages(siteIs(origin, privateWindow)).catch(console.error);
    return { ok: true };
  }

  const WIDGET_BTC_AMOUNT = /^\d{1,8}(?:\.\d{1,8})?$/;
  const MAX_WIDGET_BTC_AMOUNT = 21_000_000;

  function parseWidgetAmount(raw: unknown): string | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== "string")
      throw new Error("The swap tag's amount must be a BTC decimal string");
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (!WIDGET_BTC_AMOUNT.test(trimmed))
      throw new Error("The swap tag's amount is not a valid BTC amount");
    const value = Number(trimmed);
    if (!Number.isFinite(value) || value <= 0 || value > MAX_WIDGET_BTC_AMOUNT)
      throw new Error("The swap tag's amount is out of range");
    return trimmed;
  }

  const WIDGET_HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

  function parseWidgetBackground(raw: unknown): string | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== "string")
      throw new Error("The swap tag's background must be a hex colour string");
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (!WIDGET_HEX_COLOR.test(trimmed))
      throw new Error("The swap tag's background is not a hex colour");
    return trimmed;
  }

  function parseWidgetTheme(raw: unknown): WidgetTheme | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== "string")
      throw new Error("The swap tag's theme must be a string");
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const theme = WIDGET_THEMES.find((name) => name === trimmed);
    if (theme === undefined)
      throw new Error("The swap tag's theme is not light or dark");
    return theme;
  }

  async function registerWidget(
    message: Record<string, unknown>,
    sender: ExtensionSender,
  ) {
    const origin = siteOrigin(sender, api.runtime.id);
    if (message.network !== network)
      throw new Error("This swap tag is for another network");
    const tab = senderTab(sender);
    const privateWindow = tab.incognito === true;
    const page = new URL(sender.url!);
    const access = await hasAccess(origin, privateWindow);
    if (!access && !builtIn(origin))
      throw new Error(
        "Website access is not enabled. Enable it in the extension Settings.",
      );
    await api.storage.session.set({
      [seenKey(origin, privateWindow)]: { origin, privateWindow },
    });
    if (!access)
      throw new Error(
        "Website access is disabled. Enable it in the extension Settings.",
      );
    const amount = parseWidgetAmount(message.amount);
    const background = parseWidgetBackground(message.background);
    const theme = parseWidgetTheme(message.theme);
    const registered = registry.register({
      origin,
      privateWindow,
      tabId: tab.id,
      network,
      maker: parseWidgetMaker(message.maker, development),
      ...(amount !== undefined ? { amount } : {}),
      ...(background !== undefined ? { background } : {}),
      ...(theme !== undefined ? { theme } : {}),
      captchaUrl: new URL("captcha.html", origin + page.pathname).href,
    });
    return { session: backgroundSession, ...registered };
  }

  async function admitWidget(
    port: ExtensionPort,
    hello: ExtensionPortMessage,
    disconnected: () => boolean,
  ) {
    const tabId = widgetFrameTab(port.sender, api);
    const nonce = hello.type === "hello" ? hello.nonce : undefined;
    try {
      await serveWidget(port, tabId, nonce, disconnected);
    } catch (error) {
      if (error instanceof WidgetRefused && typeof nonce === "string")
        void api.tabs
          .sendMessage(
            tabId,
            { type: WIDGET_REFUSED, widget: nonce, retry: error.retry },
            { frameId: 0 },
          )
          .catch((notice: unknown) =>
            console.warn(
              "Could not tell the page that its swap widget was refused",
              notice,
            ),
          );
      throw error;
    }
  }

  async function serveWidget(
    port: ExtensionPort,
    tabId: number,
    nonce: unknown,
    disconnected: () => boolean,
  ) {
    const registration = registry.claim(nonce, tabId);
    if (
      port.sender?.tab?.url !== undefined &&
      new URL(port.sender.tab.url).origin !== registration.origin
    )
      throw new WidgetRefused(
        "The widget's tab navigated to another website",
        false,
      );
    const host = await widgets;
    await updateAccess(async () => {
      if (!(await hasAccess(registration.origin, registration.privateWindow)))
        throw new WidgetRefused("Website access is disabled", false);
      if (disconnected()) return;
      host.serve(port, registration);
      tabChange(tabId);
    });
  }

  function watchSites(port: ExtensionPort) {
    if (!fromWalletUi(port.sender, api)) {
      port.disconnect();
      return;
    }
    settingsPorts.add(port);
    port.onDisconnect.addListener(() => settingsPorts.delete(port));
    port.postMessage({ type: "moksha-sites-changed" });
  }

  api.runtime.onConnect.addListener((port) => {
    if (port.name === SITES_PORT) return watchSites(port);
    if (port.name !== WIDGET_PORT) return;
    let disconnected = false;
    port.onDisconnect.addListener(() => {
      disconnected = true;
    });
    let greeted = false;
    port.onMessage.addListener((message) => {
      if (greeted) return;
      greeted = true;
      admitWidget(port, message, () => disconnected).catch((error: unknown) => {
        console.warn("Refused a swap widget", error);
        port.disconnect();
      });
    });
  });

  api.tabs.onUpdated.addListener((tabId, change) => {
    if (change.status === "loading") tabChange(tabId);
  });
  api.tabs.onRemoved.addListener(tabChange);

  api.permissions.onRemoved.addListener(() => {
    void updateAccess(async () => {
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
      const host = await widgets;
      for (const site of revoked) host.closeSites(site);
      await syncContentScripts();
    }).catch(console.error);
  });

  void updateAccess(async () => {
    await dropUnusedHostPermissions();
    await syncContentScripts();
  })
    .catch(console.error)
    .then(async () => {
      const session = await api.storage.session.get(null);
      const disabled = await disabledSites();
      await attachOpenPages((origin, privateWindow) =>
        enabled(session, disabled, origin, privateWindow),
      );
    })
    .catch(console.error);

  api.runtime.onMessage.addListener((message: SiteMessage, sender) => {
    if (message?.type === WIDGET_REGISTER)
      return registerWidget(message, sender);
    if (message?.type === "moksha-open-site") {
      if (!fromWallet(sender))
        return Promise.reject(
          new Error("Only the extension's wallet can open a website"),
        );
      return openSite(message.origin, message.privateWindow, sender);
    }
    if (message?.type === "moksha-list-sites" && fromWallet(sender))
      return listSites();
    if (message?.type === "moksha-list-open-tabs" && fromWallet(sender))
      return listOpenTabs(sender);
    if (message?.type === "moksha-set-site" && fromWallet(sender))
      return setSite(message);
    return undefined;
  });
}

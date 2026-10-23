const OWNER_KEY = "moksha-wallet-owner";
export const OPENING_KEY = "moksha-wallet-opening";

export async function findWalletTab(api = browser) {
  const [tabs, session] = await Promise.all([
    api.tabs.query({ url: api.runtime.getURL("index.html") }),
    api.storage.session.get([OWNER_KEY, OPENING_KEY]),
  ]);
  const owner = session[OWNER_KEY];
  const owned = tabs.find((tab) => tab.id === owner?.tabId);
  if (owned) return owned;
  const opening = tabs.find((tab) => tab.id === session[OPENING_KEY]);
  if (opening) return opening;
  return owner ? undefined : tabs[0];
}

export function installStorageHost(api = browser) {
  let queue = Promise.resolve();
  const page = api.runtime.getURL("index.html");
  api.runtime.onMessage.addListener((message, sender) => {
    if (message?.type !== "moksha-storage") return undefined;
    const run = queue.then(async () => {
      if (
        sender.id !== api.runtime.id ||
        sender.url?.split("#")[0] !== page ||
        sender.tab?.id === undefined
      ) {
        throw new Error("Storage requests must come from the wallet tab");
      }
      const { session, operation, key, value } = message;
      if (typeof session !== "string" || session.length === 0)
        throw new Error("Missing wallet session");
      const owner = (await api.storage.session.get(OWNER_KEY))[OWNER_KEY];
      if (operation === "claim") {
        if (owner && owner.tabId !== sender.tab.id) {
          const tabs = await api.tabs.query({ url: page });
          if (tabs.some((tab) => tab.id === owner.tabId))
            throw Object.assign(
              new Error("This wallet is already open in another tab"),
              { code: "wallet_already_open" },
            );
        }
        await api.storage.session.set({
          [OWNER_KEY]: { tabId: sender.tab.id, session },
        });
        await api.storage.session.remove(OPENING_KEY);
        return null;
      }
      if (owner?.tabId !== sender.tab.id || owner.session !== session)
        throw new Error("This wallet no longer owns extension storage");
      if (typeof key !== "string" || !/^(file|cache):.+/.test(key))
        throw new Error("Invalid wallet storage key");
      const name = `moksha:${key}`;
      if (operation === "get") {
        const values = await api.storage.local.get(name);
        return Object.hasOwn(values, name) ? values[name] : null;
      }
      if (operation === "set") {
        await api.storage.local.set({ [name]: value });
        return null;
      }
      if (operation === "remove") {
        await api.storage.local.remove(name);
        return null;
      }
      throw new Error("Unknown wallet storage operation");
    });
    const response = run.then(
      (value) => ({ ok: true, value }),
      (error) => ({
        ok: false,
        error: String(error),
        ...(error.code ? { code: error.code } : {}),
      }),
    );
    queue = response.then(() => undefined);
    return response;
  });
}

export const usesExtension = import.meta.env.VITE_FIREFOX_EXTENSION !== true;
export const EXTENSION_NETWORK =
  import.meta.env.VITE_NETWORK === "mainnet" ? "mainnet" : "testnet";
let session = crypto.randomUUID();

export function extensionSession(): string {
  return session;
}

export function renewExtensionSession(): void {
  session = crypto.randomUUID();
}

export function postToExtension(message: object) {
  window.postMessage(
    {
      channel: "moksha-page",
      network: EXTENSION_NETWORK,
      session,
      buildCommit: import.meta.env.VITE_GIT_COMMIT,
      ...message,
    },
    location.origin,
  );
}

export function openExtensionWallet(): void {
  postToExtension({ type: "open" });
}

const openFailureListeners = new Set<() => void>();
export function subscribeExtensionOpenFailure(listener: () => void) {
  openFailureListeners.add(listener);
  return () => {
    openFailureListeners.delete(listener);
  };
}

export function extensionOpenFailed(): void {
  for (const listener of openFailureListeners) listener();
}

export function reconnectExtension(): void {
  postToExtension({ type: "connect" });
}

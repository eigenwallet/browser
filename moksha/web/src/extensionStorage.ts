interface StorageResponse {
  ok: boolean;
  value?: unknown;
  error?: string;
  code?: string;
}
interface ExtensionBrowser {
  runtime: { sendMessage(message: unknown): Promise<StorageResponse> };
}

export class WalletAlreadyOpen extends Error {}

export async function extensionStorageBridge(): Promise<
  (worker: Worker) => void
> {
  const api = (globalThis as unknown as { browser: ExtensionBrowser }).browser;
  const session = crypto.randomUUID();
  const send = (request: object) =>
    api.runtime.sendMessage({ type: "moksha-storage", session, ...request });
  const claim = await send({ operation: "claim" });
  if (claim.ok !== true) {
    if (claim.code === "wallet_already_open")
      throw new WalletAlreadyOpen(claim.error);
    throw new Error(claim.error);
  }
  return (worker) => {
    worker.addEventListener("message", (event) => {
      const request = event.data?.storageRequest;
      if (!request) return;
      event.stopImmediatePropagation();
      void send(request)
        .catch((error: unknown) => ({ ok: false, error: String(error) }))
        .then((response) => {
          worker.postMessage({ storageResponse: { id: request.id, response } });
        });
    });
  };
}

import type { ExtensionPort } from "./extensionApi";

export function fromWalletTab(
  sender: ExtensionPort["sender"],
  api: { runtime: { id: string; getURL(path: string): string } },
) {
  return (
    sender?.id === api.runtime.id &&
    sender.url?.split("#")[0] === api.runtime.getURL("index.html") &&
    sender.tab?.id !== undefined &&
    sender.frameId === 0
  );
}

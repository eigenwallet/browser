export type ExtensionRole = "owner" | "ui" | "rejected" | null;

export function isBackgroundView(
  api: { extension?: { getBackgroundPage?: () => unknown } } | undefined,
  view: unknown,
): boolean {
  return api?.extension?.getBackgroundPage?.() === view;
}

function role(): ExtensionRole {
  if (import.meta.env.VITE_FIREFOX_EXTENSION !== true) return null;
  if (location.pathname !== "/background.html") return "ui";
  const api = (
    globalThis as { browser?: Parameters<typeof isBackgroundView>[0] }
  ).browser;
  return isBackgroundView(api, window) ? "owner" : "rejected";
}

export const extensionRole: ExtensionRole = role();

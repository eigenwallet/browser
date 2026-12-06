export type ExtensionRole = "owner" | "ui" | "widget" | "rejected" | null;

export function isBackgroundView(
  api: { extension?: { getBackgroundPage?: () => unknown } } | undefined,
  view: unknown,
): boolean {
  return api?.extension?.getBackgroundPage?.() === view;
}

export function documentRole(
  pathname: string,
  framed: boolean,
  backgroundView: boolean,
): Exclude<ExtensionRole, null> {
  if (pathname === "/widget.html") return framed ? "widget" : "rejected";
  if (framed) return "rejected";
  if (pathname !== "/background.html") return "ui";
  return backgroundView ? "owner" : "rejected";
}

function role(): ExtensionRole {
  if (import.meta.env.VITE_FIREFOX_EXTENSION !== true) return null;
  const api = (
    globalThis as { browser?: Parameters<typeof isBackgroundView>[0] }
  ).browser;
  return documentRole(
    location.pathname,
    window.top !== window,
    isBackgroundView(api, window),
  );
}

export const extensionRole: ExtensionRole = role();

export const isWidget = extensionRole === "widget";

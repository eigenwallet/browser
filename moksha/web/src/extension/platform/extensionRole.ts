export type ExtensionRole = "owner" | "ui" | "widget" | "rejected" | null;

const OWNER_PATHS = ["/background.html", "/offscreen.html"];

const OFFSCREEN_CONFIRMED = "__mokshaOffscreenDocument";

export function isOffscreenDocument(): boolean {
  return (
    (globalThis as unknown as Record<string, unknown>)[
      OFFSCREEN_CONFIRMED
    ] === true
  );
}

export function isBackgroundPage(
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
  if (!OWNER_PATHS.includes(pathname)) return "ui";
  return backgroundView ? "owner" : "rejected";
}

function role(): ExtensionRole {
  const target = import.meta.env.VITE_EXTENSION_BROWSER;
  if (target !== "firefox" && target !== "chrome") return null;
  const api = (
    globalThis as { browser?: Parameters<typeof isBackgroundPage>[0] }
  ).browser;
  return documentRole(
    location.pathname,
    window.top !== window,
    target === "chrome"
      ? isOffscreenDocument()
      : isBackgroundPage(api, window),
  );
}

export const extensionRole: ExtensionRole = role();

export const isWidget = extensionRole === "widget";

export const localhostNames = ["localhost", "127.0.0.1", "[::1]"];

export function siteAllowed(
  origin: string,
  origins: readonly string[],
  development: boolean,
): boolean {
  const url = new URL(origin);
  if (url.origin !== origin) return false;
  if (origins.includes(origin)) return true;
  return (
    development === true &&
    ["http:", "https:"].includes(url.protocol) &&
    localhostNames.includes(url.hostname)
  );
}

export function siteGrantable(origin: string, grantLoopback: boolean): boolean {
  const url = new URL(origin);
  if (url.origin !== origin) return false;
  if (url.protocol === "https:") return true;
  return (
    grantLoopback &&
    url.protocol === "http:" &&
    localhostNames.includes(url.hostname)
  );
}

export function hostPattern(origin: string): string {
  const { protocol, hostname } = new URL(origin);
  return `${protocol}//${hostname}/*`;
}

export const DISABLED_SITES_KEY = "moksha-disabled-sites";

export const SITES_PORT = "moksha-sites";

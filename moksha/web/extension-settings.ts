import release from "./firefox/release-settings.json";

export function extensionSettings() {
  const endToEnd = process.env.MOKSHA_E2E === "1";
  const settings = endToEnd ? endToEndSettings() : release;
  if (!settings.syncServerUrls.length)
    throw new Error("The extension release must specify at least one sync server");
  for (const value of [settings.siteUrl, ...settings.syncServerUrls]) {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash)
      throw new Error("Extension URLs must not have credentials, a query or a fragment");
    if (!endToEnd && url.protocol !== "https:")
      throw new Error("Extension release URLs must use HTTPS");
    if (endToEnd && (url.protocol !== "http:" || url.hostname !== "127.0.0.1"))
      throw new Error("End-to-end extension URLs must be http://127.0.0.1");
  }
  return settings;
}

function endToEndSettings() {
  const siteUrl = process.env.VITE_SITE_URL;
  const syncServerUrls = (process.env.VITE_TESTNET_SYNC_SERVER_URLS ?? "")
    .split("\n")
    .map((url) => url.trim())
    .filter((url) => url !== "");
  if (!siteUrl) throw new Error("MOKSHA_E2E=1 needs VITE_SITE_URL");
  return { siteUrl, syncServerUrls };
}

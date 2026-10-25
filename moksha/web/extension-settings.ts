import settings from "./firefox/release-settings.json";

export function extensionSettings() {
  if (!settings.syncServerUrls.length)
    throw new Error("The extension release must specify at least one sync server");
  for (const value of [settings.siteUrl, ...settings.syncServerUrls]) {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
      throw new Error("Extension release URLs must use HTTPS without credentials, query or fragment");
  }
  return settings;
}

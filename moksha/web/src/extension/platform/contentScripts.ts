export const CONTENT_SCRIPT_FILES: readonly string[] =
  import.meta.env.VITE_EXTENSION_BROWSER === "chrome"
    ? ["chrome-shim.js", "content.js"]
    : ["content.js"];

import { sourceCommit } from "./build-commit";
import react from "@vitejs/plugin-react";
import fs from "fs";
import path from "path";
import { defineConfig, Plugin } from "vite";
import topLevelAwait from "vite-plugin-top-level-await";
import tsconfigPaths from "vite-tsconfig-paths";
import { firefoxExtension } from "./firefox-extension";

const ENGINE_DIR = path.resolve(
  __dirname,
  process.env.VITE_NETWORK === "mainnet"
    ? "../engine/www-mainnet"
    : "../engine/www",
);
const BUILD_COMMIT = sourceCommit();
const isFirefox = process.env.MOKSHA_BUILD_TARGET === "firefox";
const OUT_DIR = isFirefox
  ? path.resolve(
      __dirname,
      `../../target/moksha-firefox${process.env.VITE_NETWORK === "mainnet" ? "-mainnet" : ""}`,
    )
  : path.resolve(
      __dirname,
      `../../target/moksha-site${process.env.VITE_NETWORK === "mainnet" ? "-mainnet" : ""}`,
    );
const ASSETS_DIR = "assets";

const MOKSHA_VERSION: string = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "package.json"), "utf8"),
).version;

function requireSyncServerUrls(): Plugin {
  return {
    name: "require-sync-server-urls",
    apply: "build",
    buildStart() {
      const name =
        process.env.VITE_NETWORK === "mainnet"
          ? "VITE_MAINNET_SYNC_SERVER_URLS"
          : "VITE_TESTNET_SYNC_SERVER_URLS";
      if ((process.env[name] ?? "").trim() === "") {
        throw new Error(
          `${name} is not set. The page bakes its sync-server URLs in at build time; set it to the newline-separated https:// URLs of the sync servers.`,
        );
      }
    },
  };
}

function pruneExpiredAssets(): Plugin {
  const retentionMs = 24 * 60 * 60 * 1_000;

  return {
    name: "prune-expired-assets",
    apply: "build",
    buildStart() {
      const assets = path.join(OUT_DIR, ASSETS_DIR);
      if (!fs.existsSync(assets)) return;

      const cutoff = Date.now() - retentionMs;
      for (const entry of fs.readdirSync(assets, { withFileTypes: true })) {
        if (!entry.isFile()) continue;

        const file = path.join(assets, entry.name);
        if (fs.statSync(file).mtimeMs < cutoff) {
          fs.rmSync(file, { force: true });
        }
      }
    },
  };
}

export default defineConfig({
  root: __dirname,
  base: isFirefox ? "./" : (process.env.VITE_BASE ?? "./"),
  define: {
    "import.meta.env.VITE_GIT_COMMIT": JSON.stringify(BUILD_COMMIT),
    "import.meta.env.VITE_FIREFOX_EXTENSION": JSON.stringify(isFirefox),
    "import.meta.env.VITE_EXTENSION_DEVELOPMENT": JSON.stringify(
      process.env.MOKSHA_EXTENSION_DEV === "1",
    ),
    "import.meta.env.VITE_MOKSHA_VERSION": JSON.stringify(MOKSHA_VERSION),
  },
  plugins: [
    {
      name: "canonical-directory-url",
      transformIndexHtml: {
        order: "pre",
        handler(html) {
          const script = '<script src="./canonical-url.js"></script>';
          if (isFirefox) return html.replace(script, "");
          return html.replace(
            script,
            `<script>${fs.readFileSync(path.resolve(__dirname, "public/canonical-url.js"), "utf8")}</script>`,
          );
        },
      },
    },
    {
      name: "source-build-info",
      apply: "build",
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "build-info.json",
          source: JSON.stringify({
            commit: BUILD_COMMIT,
            version: MOKSHA_VERSION,
          }),
        });
      },
    },
    react({
      babel: {
        plugins: ["babel-plugin-react-compiler"],
      },
    }),
    tsconfigPaths({ root: __dirname }),
    topLevelAwait(),
    requireSyncServerUrls(),
    ...(isFirefox ? [firefoxExtension(ENGINE_DIR)] : [pruneExpiredAssets()]),
  ],
  server: {
    port: 1423,
    strictPort: true,
    allowedHosts: (process.env.VITE_ALLOWED_HOSTS ?? "")
      .split(",")
      .map((host) => host.trim())
      .filter(Boolean),
  },
  build: {
    rollupOptions: {
      input: isFirefox
        ? {
            index: path.resolve(__dirname, "index.html"),
            background: path.resolve(__dirname, "background.html"),
          }
        : path.resolve(__dirname, "index.html"),
    },
    outDir: OUT_DIR,
    emptyOutDir: isFirefox,
    assetsDir: ASSETS_DIR,
  },
});

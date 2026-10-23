import react from "@vitejs/plugin-react";
import fs from "fs";
import path from "path";
import { defineConfig, Plugin } from "vite";
import topLevelAwait from "vite-plugin-top-level-await";
import tsconfigPaths from "vite-tsconfig-paths";

const OUT_DIR = path.resolve(
  __dirname,
  process.env.VITE_NETWORK === "mainnet"
    ? "../engine/www-mainnet"
    : "../engine/www",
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

function serveEngineArtifacts(): Plugin {
  const MIME_TYPES: Record<string, string> = {
    "/worker.js": "text/javascript",
    "/moksha_engine.js": "text/javascript",
    "/moksha_engine_bg.wasm": "application/wasm",
  };

  const base = process.env.VITE_BASE ?? "/";
  const hasBasePrefix = base.startsWith("/") && base !== "/";

  return {
    name: "serve-engine-artifacts",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const { pathname } = new URL(req.url ?? "/", "http://localhost");
        const relative =
          hasBasePrefix && pathname.startsWith(base)
            ? `/${pathname.slice(base.length)}`
            : pathname;
        const mimeType = /^\/moksha_engine_bg\.[a-f0-9]{16}\.debug\.wasm$/.test(
          relative,
        )
          ? "application/wasm"
          : MIME_TYPES[relative];
        if (mimeType === undefined) return next();

        const file = path.join(OUT_DIR, relative);
        if (!fs.existsSync(file)) {
          res.statusCode = 503;
          res.end(`${file} is missing — run \`just moksha-engine\` first.`);
          return;
        }

        res.setHeader("Content-Type", mimeType);
        res.setHeader("Cache-Control", "no-store");
        fs.createReadStream(file).pipe(res);
      });
    },
  };
}

export default defineConfig({
  root: __dirname,
  base: process.env.VITE_BASE ?? "./",
  define: {
    "import.meta.env.VITE_MOKSHA_VERSION": JSON.stringify(MOKSHA_VERSION),
  },
  plugins: [
    react({
      babel: {
        plugins: ["babel-plugin-react-compiler"],
      },
    }),
    tsconfigPaths({ root: __dirname }),
    topLevelAwait(),
    requireSyncServerUrls(),
    pruneExpiredAssets(),
    serveEngineArtifacts(),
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
    outDir: OUT_DIR,
    emptyOutDir: false,
    assetsDir: ASSETS_DIR,
  },
});

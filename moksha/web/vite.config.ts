import { extensionSettings } from "./extension-settings";
import { sourceCommit } from "./build-commit";
import react from "@vitejs/plugin-react";
import fs from "fs";
import path from "path";
import { defineConfig, Plugin } from "vite";
import { configDefaults } from "vitest/config";
import topLevelAwait from "vite-plugin-top-level-await";
import tsconfigPaths from "vite-tsconfig-paths";
import { firefoxExtension } from "./firefox-extension";
import { configuredMaker } from "./src/makerConfig";

const BUILD_SUFFIX =
  process.env.VITE_NETWORK === "mainnet"
    ? "-mainnet"
    : process.env.MOKSHA_E2E === "1"
      ? "-e2e"
      : "";
const ENGINE_DIR = path.resolve(__dirname, `../engine/www${BUILD_SUFFIX}`);
const BUILD_COMMIT = sourceCommit();
const unsignedSetting = process.env.MOKSHA_ALLOW_UNSIGNED_EXTENSION;
if (
  unsignedSetting !== undefined &&
  unsignedSetting !== "0" &&
  unsignedSetting !== "1"
)
  throw new Error("MOKSHA_ALLOW_UNSIGNED_EXTENSION must be 0 or 1");
const isFirefox = process.env.MOKSHA_BUILD_TARGET === "firefox";
const walletSettings = extensionSettings();
const walletDefines = {
  "import.meta.env.VITE_SITE_URL": JSON.stringify(walletSettings.siteUrl),
  "import.meta.env.VITE_MAINNET_SYNC_SERVER_URLS": JSON.stringify(
    walletSettings.syncServerUrls.join("\n"),
  ),
  "import.meta.env.VITE_TESTNET_SYNC_SERVER_URLS": JSON.stringify(
    walletSettings.syncServerUrls.join("\n"),
  ),
  "import.meta.env.VITE_MAKER_ADDRESS": "undefined",
  "import.meta.env.VITE_SITE_MAKER": "undefined",
};
const OUT_ROOT =
  BUILD_SUFFIX === "-e2e"
    ? e2eBuildDir()
    : path.resolve(__dirname, "../../target");
const OUT_DIR = path.join(
  OUT_ROOT,
  `moksha-${isFirefox ? "firefox" : "site"}${BUILD_SUFFIX}`,
);

function e2eBuildDir(): string {
  const directory = process.env.MOKSHA_E2E_BUILD_DIR;
  if (!directory) throw new Error("MOKSHA_E2E=1 needs MOKSHA_E2E_BUILD_DIR");
  return path.resolve(directory);
}
const ASSETS_DIR = "assets";
const SITE_ROOT = path.resolve(__dirname, "site");
const ROOT = isFirefox || process.env.VITEST ? __dirname : SITE_ROOT;

const MOKSHA_VERSION: string = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "package.json"), "utf8"),
).version;

function coreVersion(): string {
  const manifest = fs.readFileSync(
    path.resolve(__dirname, "../../swap/Cargo.toml"),
    "utf8",
  );
  const version = manifest.match(/^version = "([^"]+)"$/m)?.[1];
  if (version === undefined) throw new Error("swap/Cargo.toml has no version");
  return version;
}

const escapeAttribute = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

function swapSitePage(): Plugin {
  const network = process.env.VITE_NETWORK === "mainnet" ? "mainnet" : "testnet";
  const unsigned = unsignedSetting === "1";
  const values: Record<string, string> = {
    MOKSHA_NETWORK: network,
    MOKSHA_XPI: unsigned
      ? `moksha-${network}-${MOKSHA_VERSION}-unsigned.xpi`
      : `eigenwallet-${network}-${MOKSHA_VERSION}.xpi`,
    MOKSHA_XPI_DOWNLOAD: unsigned ? "download" : "",
    MOKSHA_INSTALL_LABEL: unsigned ? "Download extension" : "Install extension",
    MOKSHA_INSTALL_STEPS: unsigned
      ? "<li>Use Firefox Developer Edition. Open <code>about:config</code> and set <code>xpinstall.signatures.required</code> to <code>false</code>.</li>" +
        "<li>Open <code>about:addons</code>. In the gear menu, select <strong>Install Add-on From File…</strong> and choose the downloaded file.</li>"
      : "<li>In Firefox’s installation prompt, select <strong>Continue to Installation</strong>.</li>" +
        "<li>Check the permissions, then select <strong>Add</strong>.</li>",
  };
  return {
    name: "swap-site-page",
    configureServer(server) {
      const assetsRoot = path.resolve(__dirname, "src/assets");
      server.middlewares.use("/src/assets", (req, res, next) => {
        const name = path.basename((req.url ?? "").split("?")[0]);
        const file = path.join(assetsRoot, name);
        if (!name || !fs.existsSync(file)) return next();
        res.setHeader(
          "Content-Type",
          name.endsWith(".svg") ? "image/svg+xml" : "image/png",
        );
        fs.createReadStream(file).pipe(res);
      });
      const devXpi = path.resolve(
        __dirname,
        `../../target/moksha-firefox-dev/${network}/moksha-${network}-${MOKSHA_VERSION}-unsigned.xpi`,
      );
      server.middlewares.use(`/${values.MOKSHA_XPI}`, (_req, res, next) => {
        if (!fs.existsSync(devXpi)) return next();
        res.setHeader("Content-Type", "application/x-xpinstall");
        fs.createReadStream(devXpi).pipe(res);
      });
    },
    transformIndexHtml: {
      order: "pre",
      handler(html, { filename }) {
        if (path.basename(filename) !== "index.html") return html;
        const maker = JSON.stringify(
          configuredMaker(
            network,
            process.env.VITE_SITE_MAKER,
            process.env.VITE_MAKER_ADDRESS,
          ),
        );
        return html.replace(/%(MOKSHA_[A-Z_]+)%/g, (_, name: string) => {
          if (name === "MOKSHA_MAKER") return escapeAttribute(maker);
          if (!Object.hasOwn(values, name))
            throw new Error(`The swap site page names an unknown value ${name}`);
          return values[name];
        });
      },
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
  appType: isFirefox ? "spa" : "mpa",
  root: ROOT,
  publicDir: path.resolve(__dirname, "public"),
  base: isFirefox ? "./" : (process.env.VITE_BASE ?? "./"),
  define: {
    ...(isFirefox ? walletDefines : {}),
    "import.meta.env.VITE_ALLOW_UNSIGNED_EXTENSION": JSON.stringify(
      !isFirefox && unsignedSetting === "1" ? "1" : "0",
    ),
    "import.meta.env.VITE_GIT_COMMIT": JSON.stringify(BUILD_COMMIT),
    "import.meta.env.VITE_FIREFOX_EXTENSION": JSON.stringify(isFirefox),
    "import.meta.env.VITE_EXTENSION_DEVELOPMENT": JSON.stringify(
      process.env.MOKSHA_EXTENSION_DEV === "1",
    ),
    "import.meta.env.VITE_MOKSHA_VERSION": JSON.stringify(MOKSHA_VERSION),
    "import.meta.env.VITE_CORE_VERSION": JSON.stringify(coreVersion()),
  },
  plugins: [
    {
      name: "canonical-directory-url",
      transformIndexHtml: {
        order: "pre",
        handler(html) {
          const script = '<script src="./canonical-url.js"></script>';
          if (isFirefox)
            return html
              .replace(script, "")
              .replace(
                'type="image/png"\n      href="./src/assets/orangefren-face.png"',
                'type="image/svg+xml"\n      href="./src/assets/eigenwallet-favicon.svg"',
              );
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
    ...(isFirefox
      ? [firefoxExtension(ENGINE_DIR)]
      : [swapSitePage(), pruneExpiredAssets()]),
  ],
  test: {
    exclude: [...configDefaults.exclude, "**/.*"],
    poolOptions: { forks: { execArgv: ["--no-experimental-webstorage"] } },
  },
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
            widget: path.resolve(__dirname, "widget.html"),
          }
        : {
            index: path.resolve(SITE_ROOT, "index.html"),
            captcha: path.resolve(SITE_ROOT, "captcha.html"),
          },
    },
    outDir: OUT_DIR,
    emptyOutDir: isFirefox,
    assetsDir: ASSETS_DIR,
  },
});

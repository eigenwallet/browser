import {
  captchaFrameSources,
  checkStandardOrigins,
  extensionCsp,
  extensionScript,
  extensionTargets,
  siteConfigOf,
  type ExtensionTargets,
} from "./firefox-extension";
import { build } from "esbuild";
import { copyFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import packageJson from "./package.json";
import { localhostNames } from "./firefox/site-policy";
import { SERVICE_WORKER_SCRIPT } from "./chrome/protocol";
import {
  ENGINE_FRAME_PAGE,
  ENGINE_FRAME_SCRIPT,
} from "./chrome/engineFrameProtocol";

const SITE_CONFIG = "virtual:moksha-site-config";
const webRoot = path.dirname(fileURLToPath(import.meta.url));

const MINIMUM_CHROME = "130";

async function chromeScript(
  entry: string,
  format: "esm" | "iife",
  define?: Record<string, string>,
): Promise<string> {
  const result = await build({
    entryPoints: [path.resolve(webRoot, entry)],
    bundle: true,
    write: false,
    format,
    target: "es2022",
    define,
  });
  return result.outputFiles[0].text;
}

function chromeFrameSources(development: boolean): string[] {
  return captchaFrameSources(development).filter(
    (source) => !source.includes("["),
  );
}

function widgetMatches(development: boolean): string[] {
  if (!development) return ["https://*/*"];
  return [
    "https://*/*",
    ...localhostNames.map((host) => `http://${host}/*`),
  ];
}

export function chromeExtension(engineDirectory: string): Plugin {
  let outputDirectory: string;
  let targets: ExtensionTargets;
  return {
    name: "chrome-extension",
    apply: "build",
    resolveId(id) {
      return id === SITE_CONFIG ? `\0${SITE_CONFIG}` : null;
    },
    load(id) {
      if (id !== `\0${SITE_CONFIG}`) return null;
      return `export default ${JSON.stringify(siteConfigOf(targets))};`;
    },
    configResolved(config) {
      targets = extensionTargets(config.env.VITE_SITE_URL);
      outputDirectory = path.resolve(config.root, config.build.outDir);
    },
    transformIndexHtml: {
      order: "post",
      handler(html, { filename }) {
        if (path.basename(filename) === "offscreen.html") return html;
        return html.replace(
          "</head>",
          '  <script src="./chrome-shim.js"></script>\n  </head>',
        );
      },
    },
    async generateBundle() {
      const mainnet = process.env.VITE_NETWORK === "mainnet";
      const { development, grantLoopback, siteMatches, installMatches, nodeMatches } =
        targets;
      checkStandardOrigins();
      const fill = (script: string) =>
        script
          .replace("__MOKSHA_NETWORK__", mainnet ? "mainnet" : "testnet")
          .replace("__MOKSHA_VERSION__", packageJson.version);
      this.emitFile({
        type: "asset",
        fileName: "content.js",
        source: fill(await extensionScript("firefox/content.ts")),
      });
      this.emitFile({
        type: "asset",
        fileName: "install-page.js",
        source: fill(await extensionScript("firefox/install-page.ts")),
      });
      this.emitFile({
        type: "asset",
        fileName: "chrome-shim.js",
        source: await chromeScript("chrome/pageShim.ts", "iife"),
      });
      this.emitFile({
        type: "asset",
        fileName: SERVICE_WORKER_SCRIPT,
        source: await chromeScript("chrome/serviceWorker.ts", "esm"),
      });
      this.emitFile({
        type: "asset",
        fileName: "manifest.json",
        source: JSON.stringify(
          {
            manifest_version: 3,
            name: `Eigenwallet${mainnet ? "" : " Testnet"}`,
            version: packageJson.version,
            description: "Eigenwallet's Bitcoin–Monero atomic swap wallet.",
            minimum_chrome_version: MINIMUM_CHROME,
            action: {
              default_title: "Open Eigenwallet",
              default_icon: "icon.png",
            },
            icons: { "48": "icon.png", "96": "icon.png" },
            background: {
              service_worker: SERVICE_WORKER_SCRIPT,
              type: "module",
            },
            incognito: "spanning",
            sandbox: { pages: [ENGINE_FRAME_PAGE] },
            permissions: [
              "storage",
              "unlimitedStorage",
              "scripting",
              "offscreen",
              "alarms",
              "tabs",
            ],
            host_permissions: [
              ...siteMatches,
              ...installMatches.filter((match) => !siteMatches.includes(match)),
              ...nodeMatches,
            ],
            optional_host_permissions: [
              "https://*/*",
              ...(grantLoopback
                ? localhostNames.map((host) => `http://${host}/*`)
                : []),
            ],
            content_scripts: [
              {
                matches: siteMatches,
                js: ["chrome-shim.js", "content.js"],
                run_at: "document_start",
                all_frames: false,
              },
              {
                matches: installMatches,
                js: ["chrome-shim.js", "install-page.js"],
                run_at: "document_start",
                all_frames: false,
              },
            ],
            web_accessible_resources: [
              {
                resources: ["widget.html"],
                matches: widgetMatches(development),
                use_dynamic_url: true,
              },
            ],
            content_security_policy: {
              extension_pages: extensionCsp([
                "'self'",
                ...chromeFrameSources(development),
              ]),
              sandbox:
                "sandbox allow-scripts; default-src 'none'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src blob:; connect-src wss: ws:",
            },
          },
          null,
          2,
        ),
      });
      for (const [fileName, source] of [
        ["extension-worker.js", "firefox/extension-worker.ts"],
        ["verify-widget.js", "firefox/verify-widget.ts"],
      ]) {
        this.emitFile({
          type: "asset",
          fileName,
          source: await extensionScript(source),
        });
      }
      this.emitFile({
        type: "asset",
        fileName: ENGINE_FRAME_PAGE,
        source: readFileSync(
          path.resolve(webRoot, "chrome/engine-frame.html"),
          "utf8",
        ),
      });
      this.emitFile({
        type: "asset",
        fileName: ENGINE_FRAME_SCRIPT,
        source: await chromeScript("chrome/engineFrame.ts", "iife", {
          __ENGINE_WORKER_SOURCE__: JSON.stringify(
            await chromeScript("chrome/engineFrameWorker.ts", "iife"),
          ),
        }),
      });
      this.emitFile({
        type: "asset",
        fileName: "verify-widget.html",
        source: readFileSync(
          path.resolve(webRoot, "firefox/verify-widget.html"),
          "utf8",
        ).replace(
          '<script src="./verify-widget.js"></script>',
          '<script src="./chrome-shim.js"></script>\n    <script src="./verify-widget.js"></script>',
        ),
      });
      this.emitFile({
        type: "asset",
        fileName: "icon.png",
        source: readFileSync(
          path.resolve(webRoot, "src/assets/eigenwallet-icon.png"),
        ),
      });
    },
    closeBundle() {
      for (const name of ["moksha_engine.js", "moksha_engine_bg.wasm"]) {
        copyFileSync(
          path.join(engineDirectory, name),
          path.join(outputDirectory, name),
        );
      }
      copyFileSync(
        path.resolve(webRoot, "../engine/www/worker.js"),
        path.join(outputDirectory, "worker.js"),
      );
    },
  };
}

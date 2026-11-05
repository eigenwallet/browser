import { createRequire } from "node:module";
import { extensionSettings } from "./extension-settings";
import { sourceCommit } from "./build-commit";
import { copyFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transformWithEsbuild, type Plugin } from "vite";
import packageJson from "./package.json";
import standardOrigins from "./firefox/default-origins.json";
import defaultEsploraUrls from "../default-esplora-urls.json";
import defaultMoneroNodes from "../default-monero-nodes.json";
import { localhostNames, siteAllowed } from "./firefox/site-policy";

const SITE_CONFIG = "virtual:moksha-site-config";
const webRoot = path.dirname(fileURLToPath(import.meta.url));

export async function extensionScript(file: string): Promise<string> {
  const source = readFileSync(path.resolve(webRoot, file), "utf8");
  const { code } = await transformWithEsbuild(source, file, {
    loader: "ts",
    target: "es2022",
  });
  return code;
}

function developmentSiteOrigins(
  development: boolean,
  siteUrl: string | undefined,
): string[] {
  if (!development || siteUrl === undefined) return [];
  const { origin, hostname } = new URL(siteUrl);
  return localhostNames.includes(hostname) && !standardOrigins.includes(origin)
    ? [origin]
    : [];
}

export function firefoxExtension(engineDirectory: string): Plugin {
  let outputDirectory: string;
  let siteUrl: URL;
  let development: boolean;
  let siteMatches: string[];
  let siteOrigins: string[];
  let nodeMatches: string[];
  const siteConfig = () => ({
    network: process.env.VITE_NETWORK === "mainnet" ? "mainnet" : "testnet",
    development,
    siteMatches,
    standardOrigins: siteOrigins,
    defaultSites: [{ origin: siteUrl.origin, url: siteUrl.href }],
  });
  return {
    name: "firefox-extension",
    apply: "build",
    resolveId(id) {
      return id === SITE_CONFIG ? `\0${SITE_CONFIG}` : null;
    },
    load(id) {
      if (id !== `\0${SITE_CONFIG}`) return null;
      return `export default ${JSON.stringify(siteConfig())};`;
    },
    configResolved(config) {
      const release = extensionSettings();
      const developmentFlag = process.env.MOKSHA_EXTENSION_DEV;
      if (developmentFlag !== undefined && developmentFlag !== "1")
        throw new Error("MOKSHA_EXTENSION_DEV must be unset or 1");
      development = developmentFlag === "1";
      siteMatches = standardOrigins.map((origin) => `${origin}/*`);
      if (development)
        siteMatches.push(
          ...localhostNames.flatMap((host: string) => [
            `http://${host}/*`,
            `https://${host}/*`,
          ]),
        );
      siteOrigins = [
        ...standardOrigins,
        ...developmentSiteOrigins(development, config.env.VITE_SITE_URL),
      ];
      const syncServers = release.syncServerUrls;
      nodeMatches = [
        ...new Set(
          [
            ...defaultEsploraUrls.mainnet,
            ...defaultEsploraUrls.testnet,
            ...defaultMoneroNodes.mainnet,
            ...defaultMoneroNodes.stagenet,
            ...syncServers,
          ].map((url) => {
            const { protocol, hostname } = new URL(url);
            return `${protocol}//${hostname}/*`;
          }),
        ),
      ].filter((match) => !siteMatches.includes(match));
      outputDirectory = path.resolve(config.root, config.build.outDir);
      siteUrl = new URL(release.siteUrl);
      if (!siteAllowed(siteUrl.origin, standardOrigins, development))
        throw new Error(
          "The extension release site URL is outside its allowed sites",
        );
    },
    async generateBundle() {
      const mainnet = process.env.VITE_NETWORK === "mainnet";
      for (const origin of standardOrigins as string[]) {
        const url = new URL(origin);
        if (
          url.origin !== origin ||
          !["https:", "http:"].includes(url.protocol)
        ) {
          throw new Error(
            `Standard sites must be exact HTTP(S) origins: ${origin}`,
          );
        }
      }
      this.emitFile({
        type: "asset",
        fileName: "content.js",
        source: (await extensionScript("firefox/content.ts"))
          .replace("__MOKSHA_NETWORK__", mainnet ? "mainnet" : "testnet")
          .replace("__MOKSHA_COMMIT__", sourceCommit())
          .replace("__MOKSHA_VERSION__", packageJson.version),
      });
      this.emitFile({
        type: "asset",
        fileName: "manifest.json",
        source: JSON.stringify(
          {
            manifest_version: 2,
            name: `Eigenwallet${mainnet ? "" : " Testnet"}`,
            version: packageJson.version,
            description: "Eigenwallet's Bitcoin–Monero atomic swap wallet.",
            browser_specific_settings: {
              gecko: {
                id: `moksha${mainnet ? "" : "-testnet"}@eigenwallet.org`,
                strict_min_version: "140.0",
                data_collection_permissions: {
                  required: ["financialAndPaymentInfo"],
                },
              },
            },
            browser_action: {
              default_title: "Open Eigenwallet",
              default_icon: "icon.png",
            },
            icons: { "48": "icon.png", "96": "icon.png" },
            background: { page: "background.html", persistent: true },
            incognito: "spanning",
            permissions: [
              "storage",
              "unlimitedStorage",
              "scripting",
              ...siteMatches,
              ...nodeMatches,
            ],
            content_scripts: [
              {
                matches: siteMatches,
                js: ["content.js"],
                run_at: "document_start",
                all_frames: false,
              },
            ],
            content_security_policy: `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self' https: http: wss: ws:; object-src 'none'; base-uri 'self'`,
          },
          null,
          2,
        ),
      });
      const require = createRequire(import.meta.url);
      for (const [fileName, weight] of [
        ["permission-regular.woff2", 400],
        ["permission-bold.woff2", 700],
      ] as const) {
        this.emitFile({
          type: "asset",
          fileName,
          source: readFileSync(
            require.resolve(
              `@fontsource/roboto/files/roboto-latin-${weight}-normal.woff2`,
            ),
          ),
        });
      }
      for (const [fileName, source] of [
        ["site-permission.js", "firefox/site-permission.ts"],
        ["extension-worker.js", "firefox/extension-worker.ts"],
      ]) {
        this.emitFile({
          type: "asset",
          fileName,
          source: await extensionScript(source),
        });
      }
      for (const [fileName, source] of [
        ["site-permission.html", "firefox/site-permission.html"],
        ["site-permission.css", "firefox/site-permission.css"],
        ["icon.png", "src/assets/eigenwallet-icon.png"],
      ]) {
        this.emitFile({
          type: "asset",
          fileName,
          source: readFileSync(path.resolve(webRoot, source)),
        });
      }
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

import { extensionSettings } from "./extension-settings";
import { copyFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transformWithEsbuild, type Plugin } from "vite";
import packageJson from "./package.json";
import standardOrigins from "./firefox/default-origins.json";
import installOrigins from "./firefox/install-origins.json";
import defaultEsploraUrls from "../default-esplora-urls.json";
import defaultMoneroNodes from "../default-monero-nodes.json";
import { localhostNames, siteAllowed } from "./firefox/site-policy";
import { WORKER_STORAGE_TIMEOUT_MS } from "./src/background/storageTimeouts";

const SITE_CONFIG = "virtual:moksha-site-config";
const webRoot = path.dirname(fileURLToPath(import.meta.url));

export async function extensionScript(file: string): Promise<string> {
  const source = readFileSync(path.resolve(webRoot, file), "utf8");
  const { code } = await transformWithEsbuild(source, file, {
    loader: "ts",
    target: "es2022",
    define: {
      __MOKSHA_WORKER_STORAGE_TIMEOUT_MS__: String(WORKER_STORAGE_TIMEOUT_MS),
    },
  });
  return code;
}

function developmentSiteOrigins(
  development: boolean,
  grantLoopback: boolean,
  siteUrl: string | undefined,
): string[] {
  if (!development || grantLoopback || siteUrl === undefined) return [];
  const { origin, hostname } = new URL(siteUrl);
  return localhostNames.includes(hostname) && !standardOrigins.includes(origin)
    ? [origin]
    : [];
}

export function captchaFrameSources(development: boolean): string[] {
  if (!development) return ["https:"];
  return [
    "https:",
    ...localhostNames.flatMap((host) => [
      `http://${host}:*`,
      `https://${host}:*`,
    ]),
  ];
}

export function extensionCsp(frameSources: readonly string[]): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' data: blob:",
    "connect-src 'self' blob: https: http: wss: ws:",
    `frame-src ${frameSources.join(" ")}`,
    "object-src 'none'",
    "base-uri 'self'",
  ].join("; ");
}

export interface ExtensionTargets {
  development: boolean;
  grantLoopback: boolean;
  siteMatches: string[];
  siteOrigins: string[];
  installMatches: string[];
  nodeMatches: string[];
  siteUrl: URL;
}

export function extensionTargets(
  siteUrlFromEnv: string | undefined,
): ExtensionTargets {
  const release = extensionSettings();
  const developmentFlag = process.env.MOKSHA_EXTENSION_DEV;
  if (developmentFlag !== undefined && developmentFlag !== "1")
    throw new Error("MOKSHA_EXTENSION_DEV must be unset or 1");
  const development = developmentFlag === "1";
  const grantFlag = process.env.MOKSHA_EXTENSION_DEV_GRANT_SITE;
  if (grantFlag !== undefined && grantFlag !== "1")
    throw new Error("MOKSHA_EXTENSION_DEV_GRANT_SITE must be unset or 1");
  const grantLoopback = grantFlag === "1";
  if (grantLoopback && !development)
    throw new Error(
      "MOKSHA_EXTENSION_DEV_GRANT_SITE needs MOKSHA_EXTENSION_DEV=1",
    );
  const siteMatches = standardOrigins.map((origin) => `${origin}/*`);
  const installMatches = installOrigins.map((origin) => `${origin}/*`);
  if (development && !grantLoopback) {
    const loopback = localhostNames.flatMap((host: string) => [
      `http://${host}/*`,
      `https://${host}/*`,
    ]);
    siteMatches.push(...loopback);
    installMatches.push(...loopback);
  }
  const siteOrigins = [
    ...standardOrigins,
    ...developmentSiteOrigins(development, grantLoopback, siteUrlFromEnv),
  ];
  const nodeMatches = [
    ...new Set(
      [
        ...defaultEsploraUrls.mainnet,
        ...defaultEsploraUrls.testnet,
        ...defaultMoneroNodes.mainnet,
        ...defaultMoneroNodes.stagenet,
        ...release.syncServerUrls,
      ].map((url) => {
        const { protocol, hostname } = new URL(url);
        return `${protocol}//${hostname}/*`;
      }),
    ),
  ].filter(
    (match) =>
      !siteMatches.includes(match) && !installMatches.includes(match),
  );
  const siteUrl = new URL(release.siteUrl);
  if (!siteAllowed(siteUrl.origin, standardOrigins, development))
    throw new Error(
      "The extension release site URL is outside its allowed sites",
    );
  return {
    development,
    grantLoopback,
    siteMatches,
    siteOrigins,
    installMatches,
    nodeMatches,
    siteUrl,
  };
}

export function siteConfigOf(targets: ExtensionTargets) {
  return {
    network: process.env.VITE_NETWORK === "mainnet" ? "mainnet" : "testnet",
    development: targets.development,
    grantLoopback: targets.grantLoopback,
    standardOrigins: targets.siteOrigins,
    defaultOrigins: [targets.siteUrl.origin],
    installOrigins,
  };
}

export function checkStandardOrigins(): void {
  for (const origin of standardOrigins as string[]) {
    const url = new URL(origin);
    if (url.origin !== origin || !["https:", "http:"].includes(url.protocol)) {
      throw new Error(
        `Standard sites must be exact HTTP(S) origins: ${origin}`,
      );
    }
  }
  for (const origin of installOrigins) {
    const url = new URL(origin);
    if (url.origin !== origin || url.protocol !== "https:")
      throw new Error(
        `An install site must be an exact HTTPS origin: ${origin}`,
      );
  }
}

export function firefoxExtension(engineDirectory: string): Plugin {
  let outputDirectory: string;
  let targets: ExtensionTargets;
  const siteConfig = () => siteConfigOf(targets);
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
      targets = extensionTargets(config.env.VITE_SITE_URL);
      outputDirectory = path.resolve(config.root, config.build.outDir);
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
              "tabs",
              ...siteMatches,
              ...installMatches.filter(
                (match) => !siteMatches.includes(match),
              ),
              ...nodeMatches,
            ],
            optional_permissions: [
              "https://*/*",
              ...(grantLoopback
                ? localhostNames.map((host) => `http://${host}/*`)
                : []),
            ],
            content_scripts: [
              {
                matches: siteMatches,
                js: ["content.js"],
                run_at: "document_start",
                all_frames: false,
              },
              {
                matches: installMatches,
                js: ["install-page.js"],
                run_at: "document_start",
                all_frames: false,
              },
            ],
            web_accessible_resources: ["widget.html"],
            content_security_policy: extensionCsp(
              captchaFrameSources(development),
            ),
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
      for (const [fileName, source] of [
        ["verify-widget.html", "firefox/verify-widget.html"],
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

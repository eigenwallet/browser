import { sourceCommit } from "./build-commit";
import { copyFileSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";
import packageJson from "./package.json";
import standardOrigins from "./firefox/default-origins.json";
import defaultEsploraUrls from "../default-esplora-urls.json";
import defaultMoneroNodes from "../default-monero-nodes.json";
// @ts-expect-error Shared with the scripts packaged directly by Firefox.
import { localhostNames, siteAllowed } from "./firefox/site-policy.js";

export function firefoxExtension(engineDirectory: string): Plugin {
  let outputDirectory: string;
  let siteUrl: URL;
  let development: boolean;
  let siteMatches: string[];
  let nodeMatches: string[];
  return {
    name: "firefox-extension",
    apply: "build",
    configResolved(config) {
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
      const network =
        process.env.VITE_NETWORK === "mainnet" ? "mainnet" : "testnet";
      const syncServers =
        (network === "mainnet"
          ? config.env.VITE_MAINNET_SYNC_SERVER_URLS
          : config.env.VITE_TESTNET_SYNC_SERVER_URLS
        )
          ?.split("\n")
          .map((url: string) => url.trim())
          .filter((url: string) => url !== "") ?? [];
      nodeMatches = [
        ...new Set(
          [
            ...defaultEsploraUrls.mainnet,
            ...defaultEsploraUrls.testnet,
            ...defaultMoneroNodes,
            ...syncServers,
          ].map((url) => {
            const { protocol, hostname } = new URL(url);
            return `${protocol}//${hostname}/*`;
          }),
        ),
      ].filter((match) => !siteMatches.includes(match));
      outputDirectory = path.resolve(config.root, config.build.outDir);
      if (!config.env.VITE_SITE_URL)
        throw new Error(
          "VITE_SITE_URL is required to link the extension to its swap site",
        );
      siteUrl = new URL(config.env.VITE_SITE_URL);
      if (
        !["http:", "https:"].includes(siteUrl.protocol) ||
        siteUrl.username ||
        siteUrl.password ||
        siteUrl.search ||
        siteUrl.hash
      )
        throw new Error(
          "VITE_SITE_URL must be an HTTP(S) page URL without credentials, query or fragment",
        );
      if (!siteAllowed(siteUrl.origin, standardOrigins, development))
        throw new Error(
          "VITE_SITE_URL is outside this extension's allowed sites",
        );
    },
    generateBundle() {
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
        fileName: "site-config.js",
        source: `export const network = ${JSON.stringify(mainnet ? "mainnet" : "testnet")};\nexport const development = ${JSON.stringify(development)};\nexport const siteMatches = ${JSON.stringify(siteMatches)};\nexport const standardOrigins = ${JSON.stringify(standardOrigins)};\nexport const defaultSites = ${JSON.stringify([{ origin: siteUrl.origin, url: siteUrl.href }])};\n`,
      });
      this.emitFile({
        type: "asset",
        fileName: "content.js",
        source: readFileSync(
          path.resolve(__dirname, "firefox/content.js"),
          "utf8",
        )
          .replace("__MOKSHA_NETWORK__", mainnet ? "mainnet" : "testnet")
          .replace("__MOKSHA_COMMIT__", sourceCommit()),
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
            browser_specific_settings: {
              gecko: {
                id: `moksha${mainnet ? "" : "-testnet"}@eigenwallet.org`,
                strict_min_version: "140.0",
                data_collection_permissions: {
                  required: ["financialAndPaymentInfo"],
                },
              },
            },
            action: {
              default_title: "Open Eigenwallet",
              default_icon: "icon.svg",
            },
            icons: { "48": "icon.svg", "96": "icon.svg" },
            background: { scripts: ["background.js"], type: "module" },
            permissions: ["storage", "unlimitedStorage", "scripting"],
            host_permissions: [...siteMatches, ...nodeMatches],
            content_scripts: [
              {
                matches: siteMatches,
                js: ["content.js"],
                run_at: "document_start",
                all_frames: false,
              },
            ],
            content_security_policy: {
              extension_pages: `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self' https: http: wss: ws:; object-src 'none'; base-uri 'self'`,
            },
          },
          null,
          2,
        ),
      });
      for (const [fileName, source] of [
        ["background.js", "firefox/background.js"],
        ["storage.js", "firefox/storage.js"],
        ["site-access.js", "firefox/site-access.js"],
        ["site-policy.js", "firefox/site-policy.js"],
        ["site-permission.html", "firefox/site-permission.html"],
        ["site-permission.js", "firefox/site-permission.js"],
        ["site-permission.css", "firefox/site-permission.css"],
        ["extension-worker.js", "firefox/extension-worker.js"],
        ["icon.svg", "src/assets/eigen-orangefren-hug-rounded.svg"],
      ]) {
        this.emitFile({
          type: "asset",
          fileName,
          source: readFileSync(path.resolve(__dirname, source)),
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
        path.resolve(__dirname, "../engine/www/worker.js"),
        path.join(outputDirectory, "worker.js"),
      );
    },
  };
}

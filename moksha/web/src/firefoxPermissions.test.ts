import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResolvedConfig } from "vite";
import { firefoxExtension } from "../firefox-extension";
import releaseSettings from "../firefox/release-settings.json";
import origins from "../firefox/default-origins.json";
// @ts-expect-error Packaged directly by Firefox.
import { siteAllowed } from "../firefox/site-policy.js";

afterEach(() => vi.unstubAllEnvs());

const nodeMatches = [
  "https://blockstream.info/*",
  "https://mempool.space/*",
  "https://mempool.ninja/*",
  "https://mempool.va1.mempool.space/*",
  "https://mempool.tk7.mempool.space/*",
  "https://xmr-node.cakewallet.com/*",
  "https://monero.stackwallet.com/*",
  "https://xmr-bhs.tari.com/*",
  "https://xmr-gra.tari.com/*",
  "https://node.monerodevs.org/*",
  "https://node2.monerodevs.org/*",
  "https://node.sethforprivacy.com/*",
  "https://ravfx.its-a-node.org/*",
  "https://stagenet.xmr.kernal.eu/*",
  "http://node.monerodevs.org/*",
  "http://stagenet.xmr-tw.org/*",
];

function build(site = origins[0], env: Record<string, string> = {}) {
  const plugin = firefoxExtension("/unused-engine");
  (plugin.configResolved as (config: ResolvedConfig) => void)({
    root: "/tmp/moksha-permissions-test",
    build: { outDir: "extension" },
    env: { VITE_SITE_URL: site, ...env },
  } as unknown as ResolvedConfig);
  const files = new Map<string, string>();
  (
    plugin.generateBundle as unknown as (this: {
      emitFile: (file: { fileName: string; source: string }) => void;
    }) => void
  ).call({
    emitFile: ({ fileName, source }: { fileName: string; source: string }) =>
      files.set(fileName, source),
  });
  const manifest = JSON.parse(files.get("manifest.json")!);
  const config = (plugin.load as (id: string) => string)(
    "\0virtual:moksha-site-config",
  );
  return {
    manifest,
    files,
    config: JSON.parse(config.replace(/^export default |;$/g, "")),
    hosts: (manifest.permissions as string[]).filter((entry) =>
      entry.includes("://"),
    ),
  };
}

it("runs the content script only on the two HTTPS sites, even for a test-network release", () => {
  vi.stubEnv("MOKSHA_EXTENSION_DEV", undefined);
  vi.stubEnv("VITE_NETWORK", "testnet");
  const { manifest, files, config, hosts } = build();
  const matches = [
    "https://demo-mainnet.eigenwallet.org/*",
    "https://atomic.orangefren.com/*",
  ];
  expect(hosts).toEqual([...matches, ...nodeMatches]);
  expect(manifest.permissions).toEqual([
    "storage",
    "unlimitedStorage",
    "scripting",
    ...hosts,
  ]);
  expect(manifest.content_scripts[0].matches).toEqual(matches);
  expect(config).toMatchObject({ development: false, network: "testnet" });
  expect(JSON.stringify(config)).not.toContain("localhost");
  expect(files.has("site-config.js")).toBe(false);
  expect(files.has("background.js")).toBe(false);
  expect(manifest.content_security_policy).not.toContain("frame-src");
});

it("runs the wallet in one persistent background page shared by private windows", () => {
  vi.stubEnv("MOKSHA_EXTENSION_DEV", undefined);
  const { manifest, config } = build();
  expect(manifest.manifest_version).toBe(2);
  expect(manifest.background).toEqual({
    page: "background.html",
    persistent: true,
  });
  expect(manifest.incognito).toBe("spanning");
  expect(manifest.browser_action.default_title).toBe("Open Eigenwallet");
  expect(manifest.browser_specific_settings.gecko.id).toMatch(
    /^moksha(-testnet)?@eigenwallet\.org$/,
  );
  expect(config.standardOrigins).toEqual(origins);
  expect(config.defaultSites).toEqual([
    { origin: new URL(releaseSettings.siteUrl).origin, url: releaseSettings.siteUrl },
  ]);
});

it.each([
  "http://localhost:5173",
  "https://other.example",
  "https://demo-mainnet.eigenwallet.org:8443",
])("does not expand release permissions from the deployment URL %s", (site) => {
  vi.stubEnv("MOKSHA_EXTENSION_DEV", undefined);
  expect(build(site).config).toEqual(build().config);
});

it("explicit development builds include loopback hosts without opening arbitrary sites", () => {
  vi.stubEnv("MOKSHA_EXTENSION_DEV", "1");
  const { hosts } = build("http://localhost:5173");
  expect(hosts).toEqual([
    ...origins.map((origin) => `${origin}/*`),
    "http://localhost/*",
    "https://localhost/*",
    "http://127.0.0.1/*",
    "https://127.0.0.1/*",
    "http://[::1]/*",
    "https://[::1]/*",
    ...nodeMatches,
  ]);
  expect(build("https://other.example").config).toEqual(build().config);
});

it("ignores website sync-server settings in the shared extension", () => {
  vi.stubEnv("MOKSHA_EXTENSION_DEV", undefined);
  vi.stubEnv("VITE_NETWORK", "mainnet");
  const { manifest, hosts } = build(origins[0], {
    VITE_MAINNET_SYNC_SERVER_URLS:
      "https://sync.example.net:8443/sync\nhttps://demo-mainnet.eigenwallet.org/sync",
  });
  expect(hosts).toEqual([
    ...origins.map((origin) => `${origin}/*`),
    ...nodeMatches,
  ]);
  expect(manifest.content_scripts[0].matches).toEqual(
    origins.map((origin) => `${origin}/*`),
  );
});

it("rejects an ambiguous development flag", () => {
  vi.stubEnv("MOKSHA_EXTENSION_DEV", "true");
  expect(() => build()).toThrow("MOKSHA_EXTENSION_DEV");
});

describe.each([false, true])(
  "runtime origin checks (development=%s)",
  (development) => {
    it.each(origins)("accepts %s", (origin) => {
      expect(siteAllowed(origin, origins, development)).toBe(true);
    });
    it.each([
      "http://demo-mainnet.eigenwallet.org",
      "https://demo-mainnet.eigenwallet.org.attacker.example",
      "https://sub.atomic.orangefren.com",
      "https://atomic.orangefren.com:8443",
      "https://localhost.attacker.example",
      "http://192.168.1.1",
      "http://127.0.0.2",
      "https://atomic.orangefren.com@attacker.example",
    ])("rejects %s", (origin) => {
      expect(siteAllowed(origin, origins, development)).toBe(false);
    });
    it.each([
      "http://localhost:5173",
      "https://127.0.0.1:64745",
      "http://[::1]:8000",
    ])("only allows %s in development", (origin) =>
      expect(siteAllowed(origin, origins, development)).toBe(development),
    );
  },
);

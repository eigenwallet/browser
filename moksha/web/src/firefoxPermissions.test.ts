import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResolvedConfig } from "vite";
import { firefoxExtension } from "../firefox-extension";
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
  "https://ravfx.its-a-node.org/*",
  "https://ravfx2.its-a-node.org/*",
  "https://xmr.cryptostorm.is/*",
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
  return { manifest: JSON.parse(files.get("manifest.json")!), files };
}

it("runs the content script only on the two HTTPS sites, even for a test-network release", () => {
  vi.stubEnv("MOKSHA_EXTENSION_DEV", undefined);
  vi.stubEnv("VITE_NETWORK", "testnet");
  const { manifest, files } = build();
  const matches = [
    "https://demo-mainnet.eigenwallet.org/*",
    "https://atomic.orangefren.com/*",
  ];
  expect(manifest.host_permissions).toEqual([...matches, ...nodeMatches]);
  expect(manifest.content_scripts[0].matches).toEqual(matches);
  expect(files.get("site-config.js")).toContain(
    "export const development = false;",
  );
  expect(files.get("site-config.js")).not.toContain("localhost");
  expect(files.has("site-policy.js")).toBe(true);
  expect(manifest.content_security_policy.extension_pages).not.toContain(
    "frame-src",
  );
});

it.each([
  "http://localhost:5173",
  "https://other.example",
  "https://demo-mainnet.eigenwallet.org:8443",
])("does not expand release permissions from the deployment URL %s", (site) => {
  vi.stubEnv("MOKSHA_EXTENSION_DEV", undefined);
  expect(() => build(site)).toThrow("VITE_SITE_URL is outside");
});

it("explicit development builds include loopback hosts without opening arbitrary sites", () => {
  vi.stubEnv("MOKSHA_EXTENSION_DEV", "1");
  const { manifest } = build("http://localhost:5173");
  expect(manifest.host_permissions).toEqual([
    ...origins.map((origin) => `${origin}/*`),
    "http://localhost/*",
    "https://localhost/*",
    "http://127.0.0.1/*",
    "https://127.0.0.1/*",
    "http://[::1]/*",
    "https://[::1]/*",
    ...nodeMatches,
  ]);
  expect(() => build("https://other.example")).toThrow("outside");
});

it("grants host access to this build's sync servers on any port, once", () => {
  vi.stubEnv("MOKSHA_EXTENSION_DEV", undefined);
  vi.stubEnv("VITE_NETWORK", "mainnet");
  const { manifest } = build(origins[0], {
    VITE_MAINNET_SYNC_SERVER_URLS:
      "https://sync.example.net:8443/sync\nhttps://demo-mainnet.eigenwallet.org/sync",
  });
  expect(manifest.host_permissions).toEqual([
    ...origins.map((origin) => `${origin}/*`),
    ...nodeMatches,
    "https://sync.example.net/*",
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

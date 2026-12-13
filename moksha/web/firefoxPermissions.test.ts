import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResolvedConfig } from "vite";
import { firefoxExtension } from "./firefox-extension";
import releaseSettings from "./firefox/release-settings.json";
import origins from "./firefox/default-origins.json";
import installOrigins from "./firefox/install-origins.json";
import {
  hostPattern,
  siteAllowed,
  siteGrantable,
} from "./firefox/site-policy";

afterEach(() => vi.unstubAllEnvs());

const nodeMatches = [
  "https://blockstream.info/*",
  "https://mempool.space/*",
  "https://mempool.ninja/*",
  "https://mempool.va1.mempool.space/*",
  "https://mempool.tk7.mempool.space/*",
  "https://mempool.emzy.de/*",
  "https://mempool.bullbitcoin.com/*",
  "https://xmr-node.cakewallet.com/*",
  "https://monero.stackwallet.com/*",
  "https://ravfx.its-a-node.org/*",
  "https://ravfx2.its-a-node.org/*",
  "https://node3.monerodevs.org/*",
  "https://mainnet.xmr.kernal.eu/*",
  "https://xmr.nadeko.net/*",
  "https://node.sethforprivacy.com/*",
  "https://stagenet.xmr.kernal.eu/*",
  "http://node.monerodevs.org/*",
  "http://stagenet.xmr-tw.org/*",
  "https://sync.eigenwallet.org/*",
  "https://support.eigenwallet.org/*",
];

async function build(site = origins[0], env: Record<string, string> = {}) {
  const plugin = firefoxExtension("/unused-engine");
  (plugin.configResolved as (config: ResolvedConfig) => void)({
    root: "/tmp/moksha-permissions-test",
    build: { outDir: "extension" },
    env: { VITE_SITE_URL: site, ...env },
  } as unknown as ResolvedConfig);
  const files = new Map<string, string>();
  await (
    plugin.generateBundle as unknown as (this: {
      emitFile: (file: { fileName: string; source: string }) => void;
    }) => Promise<void>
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

const releaseMatches = origins.map((origin) => `${origin}/*`);
const loopbackMatches = [
  "http://localhost/*",
  "https://localhost/*",
  "http://127.0.0.1/*",
  "https://127.0.0.1/*",
  "http://[::1]/*",
  "https://[::1]/*",
];
const devMatches = [...releaseMatches, ...loopbackMatches];
const installMatches = installOrigins.map((origin) => `${origin}/*`);

function frameSources(manifest: { content_security_policy: string }) {
  const directive = manifest.content_security_policy
    .split("; ")
    .find((entry) => entry.startsWith("frame-src "));
  return directive?.split(" ").slice(1);
}

const devFrameSources = [
  "http://localhost:*",
  "https://localhost:*",
  "http://127.0.0.1:*",
  "https://127.0.0.1:*",
  "http://[::1]:*",
  "https://[::1]:*",
];

it.each([
  { dev: undefined, network: "testnet", site: origins[0] },
  {
    dev: undefined,
    network: "mainnet",
    site: origins[0],
    env: {
      VITE_MAINNET_SYNC_SERVER_URLS:
        "https://sync.example.net:8443/sync\nhttps://sync.example.org/sync",
    },
  },
  { dev: undefined, network: "testnet", site: "http://localhost:5173" },
  { dev: undefined, network: "testnet", site: "https://other.example" },
  {
    dev: undefined,
    network: "testnet",
    site: "https://atomic.orangefren.com:8443",
  },
  { dev: "1", network: "testnet", site: "https://other.example" },
  {
    dev: "1",
    network: "testnet",
    site: "http://localhost:5173",
    extraOrigins: ["http://localhost:5173"],
  },
])(
  "builds the manifest and site access (development: $dev, $network, $site)",
  async ({ dev, network, site, env = {}, extraOrigins = [] }) => {
    vi.stubEnv("MOKSHA_EXTENSION_DEV", dev);
    vi.stubEnv("VITE_NETWORK", network);
    const { manifest, files, config, hosts } = await build(site, env);
    const matches = dev === undefined ? releaseMatches : devMatches;
    expect(hosts).toEqual([...matches, ...installMatches, ...nodeMatches]);
    expect(manifest.permissions).toEqual([
      "storage",
      "unlimitedStorage",
      "scripting",
      "tabs",
      ...hosts,
    ]);
    expect(manifest.optional_permissions).toEqual(["https://*/*"]);
    expect(manifest.content_scripts).toEqual([
      {
        matches,
        js: ["content.js"],
        run_at: "document_start",
        all_frames: false,
      },
      {
        matches:
          dev === undefined
            ? installMatches
            : [...installMatches, ...loopbackMatches],
        js: ["install-page.js"],
        run_at: "document_start",
        all_frames: false,
      },
    ]);
    expect(config).toEqual({
      network,
      development: dev !== undefined,
      grantLoopback: false,
      standardOrigins: [...origins, ...extraOrigins],
      defaultOrigins: [new URL(releaseSettings.siteUrl).origin],
      installOrigins,
    });
    expect(manifest.manifest_version).toBe(2);
    expect(manifest.background).toEqual({
      page: "background.html",
      persistent: true,
    });
    expect(manifest.incognito).toBe("spanning");
    expect(files.has("site-config.js")).toBe(false);
    expect(files.has("background.js")).toBe(false);
    expect(manifest.browser_action.default_title).toBe("Open Eigenwallet");
    expect(manifest.browser_specific_settings.gecko.id).toMatch(
      /^moksha(-testnet)?@eigenwallet\.org$/,
    );
    expect(manifest.web_accessible_resources).toEqual(["widget.html"]);
    expect(frameSources(manifest)).toEqual(
      dev === undefined ? ["https:"] : ["https:", ...devFrameSources],
    );
    expect(manifest.content_security_policy).toContain("script-src 'self' ");
    expect([...files.keys()].sort()).toEqual([
      "content.js",
      "extension-worker.js",
      "icon.png",
      "install-page.js",
      "manifest.json",
      "verify-widget.html",
      "verify-widget.js",
    ]);
  },
);

it("packages a content script that names its network and fills every placeholder", async () => {
  vi.stubEnv("VITE_NETWORK", "mainnet");
  const { files } = await build();
  const script = String(files.get("content.js"));
  expect(script).toContain('"mainnet"');
  expect(script).not.toContain("__MOKSHA_");
  expect(script).not.toContain("postMessage");
  const installScript = String(files.get("install-page.js"));
  expect(installScript).toContain('"mainnet"');
  expect(installScript).not.toContain("__MOKSHA_");
  expect(installScript).not.toContain("postMessage");
});

it("builds no loopback site into a development extension that tests the grant", async () => {
  vi.stubEnv("MOKSHA_EXTENSION_DEV", "1");
  vi.stubEnv("MOKSHA_EXTENSION_DEV_GRANT_SITE", "1");
  vi.stubEnv("VITE_NETWORK", "mainnet");
  const { manifest, config, hosts } = await build("http://127.0.0.1:1423/");
  expect(hosts).toEqual([
    ...releaseMatches,
    ...installMatches,
    ...nodeMatches,
  ]);
  expect(manifest.content_scripts[0].matches).toEqual(releaseMatches);
  expect(manifest.content_scripts[1].matches).toEqual(installMatches);
  expect(config).toEqual({
    network: "mainnet",
    development: true,
    grantLoopback: true,
    standardOrigins: origins,
    defaultOrigins: [new URL(releaseSettings.siteUrl).origin],
    installOrigins,
  });
  expect(manifest.optional_permissions).toEqual([
    "https://*/*",
    "http://localhost/*",
    "http://127.0.0.1/*",
    "http://[::1]/*",
  ]);
  expect(frameSources(manifest)).toEqual(["https:", ...devFrameSources]);
});

it.each([
  ["an ambiguous value", { MOKSHA_EXTENSION_DEV: "1", GRANT: "true" }],
  ["a release build", { MOKSHA_EXTENSION_DEV: undefined, GRANT: "1" }],
])("rejects the grant-test flag with %s", async (_name, env) => {
  vi.stubEnv("MOKSHA_EXTENSION_DEV", env.MOKSHA_EXTENSION_DEV);
  vi.stubEnv("MOKSHA_EXTENSION_DEV_GRANT_SITE", env.GRANT);
  await expect(build()).rejects.toThrow("MOKSHA_EXTENSION_DEV_GRANT_SITE");
});

it("rejects an ambiguous development flag", async () => {
  vi.stubEnv("MOKSHA_EXTENSION_DEV", "true");
  await expect(build()).rejects.toThrow("MOKSHA_EXTENSION_DEV");
});

describe.each([false, true])(
  "runtime origin checks (development=%s)",
  (development) => {
    it.each(origins)("accepts %s", (origin) => {
      expect(siteAllowed(origin, origins, development)).toBe(true);
    });
    it.each([
      "http://atomic.orangefren.com",
      "https://atomic.orangefren.com.attacker.example",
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

it.each([
  ["https://swap.example", true],
  ["https://swap.example:8443", true],
  ["http://swap.example", false],
  ["http://localhost:5173", false],
  ["https://swap.example/", false],
  ["https://swap.example/page", false],
  ["https://user@swap.example", false],
  ["moz-extension://wallet", false],
])("lets the person enable %s outside the list: %s", (origin, grantable) => {
  expect(siteGrantable(origin, false)).toBe(grantable);
});

it.each([
  ["http://localhost:5173", true],
  ["http://127.0.0.1:1423", true],
  ["http://[::1]:8000", true],
  ["https://swap.example", true],
  ["http://swap.example", false],
  ["http://127.0.0.2", false],
  ["http://localhost.attacker.example", false],
  ["http://127.0.0.1:1423/", false],
])("lets a build that tests the grant enable %s: %s", (origin, grantable) => {
  expect(siteGrantable(origin, true)).toBe(grantable);
});

it("asks Firefox for the host of a site, on any port", () => {
  expect(hostPattern("https://swap.example:8443")).toBe(
    "https://swap.example/*",
  );
});

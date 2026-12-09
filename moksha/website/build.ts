#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { FINGERPRINT, verifyRelease } from "./src/signature.ts";
import { renderChangelog } from "./lib/changelog.ts";
import { fill as fillOrThrow } from "./lib/html.ts";
import { ENDPOINTS, readLiquidity } from "./lib/liquidity.ts";
import { downloadRows, formatSize, readRelease } from "./lib/release.ts";

const HERE = import.meta.dirname;
const SRC = join(HERE, "src");
const OPENPGP = join(HERE, "node_modules/openpgp/dist/openpgp.min.mjs");
const TSC = join(HERE, "node_modules/typescript/bin/tsc");
const NODE_CONFIG = join(HERE, "tsconfig.json");
const BROWSER_CONFIG = join(HERE, "tsconfig.browser.json");
const KEY = join(HERE, "../../utils/gpg_keys/binarybaron.asc");
const USAGE = "Usage: node build.ts --version <X.Y.Z> --release-dir <dir> --desktop-dir <dir> --liquidity-dir <dir> --out <dir> [--commit <sha>]";
const PAGES = [
  { path: "index.html", root: "", nav: "BROWSER" },
  { path: "desktop/index.html", root: "../", nav: "DESKTOP" },
  { path: "statistics/index.html", root: "../", nav: "STATISTICS" },
  { path: "download/index.html", root: "../", nav: "DOWNLOADS" },
  { path: "changelog/index.html", root: "../", nav: "CHANGELOG" },
] as const;
const LAYOUT = ["head", "icons", "header", "footer", "verify-terminal", "install-head", "install-dialog"] as const;

const { values: args } = parseArgs({
  options: {
    version: { type: "string" },
    "release-dir": { type: "string" },
    "desktop-dir": { type: "string" },
    "liquidity-dir": { type: "string" },
    out: { type: "string" },
    commit: { type: "string" },
  },
  strict: true,
});
const version = required("version");
const releaseDirArg = required("release-dir");
const outArg = required("out");
const desktopDirArg =
  args["desktop-dir"] ||
  fail(`--desktop-dir is missing: it is the folder that node fetch-desktop.ts <dir> writes, with the latest desktop release for the download page. ${USAGE}`);

const liquidityDirArg =
  args["liquidity-dir"] ||
  fail(`--liquidity-dir is missing: it is the folder that node fetch-liquidity.ts <dir> writes, with the data for the liquidity page. ${USAGE}`);

if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`--version must be X.Y.Z, for example 1.2.3, not "${version}"`);
const commit = args.commit ?? git("rev-parse", "HEAD");
if (!/^[0-9a-f]{40}$/.test(commit)) fail(`--commit must be a full 40 character commit hash, not "${commit}"`);

const xpiName = `eigenwallet-mainnet-${version}.xpi`;
const releaseDir = resolve(releaseDirArg);
const xpiPath = join(releaseDir, xpiName);
const ascPath = `${xpiPath}.asc`;
const desktopDir = resolve(desktopDirArg);
const liquidityDir = resolve(liquidityDirArg);
const out = resolve(outArg);

const xpi = await readRequired(xpiPath, "the extension package. Download it with node fetch-release.ts");
const asc = await readRequired(ascPath, "the signature of the extension package. Download it with node fetch-release.ts");
await readRequired(OPENPGP, "OpenPGP.js. Run `npm ci` in moksha/website first");
await readRequired(TSC, "TypeScript. Run `npm ci` in moksha/website first");
const openpgp = await import("openpgp");
try {
  await verifyRelease(openpgp, xpi, asc.toString("utf8"), (await readFile(KEY)).toString("utf8"));
} catch (error) {
  fail(`${ascPath} is not a good signature of ${xpiPath} by ${FINGERPRINT}: ${messageOf(error)}`);
}

const fetched = "the latest desktop release. Download it with node fetch-desktop.ts <dir>";
const releasePath = join(desktopDir, "release.json");
const desktopLogPath = join(desktopDir, "CHANGELOG.md");
const desktop = attempt(releasePath, async () => readRelease((await readRequired(releasePath, fetched)).toString("utf8")));
const desktopLog = attempt(desktopLogPath, async () => renderChangelog((await readRequired(desktopLogPath, fetched)).toString("utf8"), "desktop", desktopLogPath));
const [release, desktopChangelog] = await Promise.all([desktop, desktopLog]);
if (!desktopChangelog.versions.includes(release.version)) fail(`${desktopLogPath} has no section for the release ${release.version}`);

const liquidityFiles = await Promise.all(
  ENDPOINTS.map(async (name) => {
    const path = join(liquidityDir, `${name}.json`);
    return [name, (await readRequired(path, "the liquidity data. Download it with node fetch-liquidity.ts <dir>")).toString("utf8")] as const;
  }),
);
const liquidity = await attempt(liquidityDir, () => {
  const [daily, prices, list] = liquidityFiles.map(([, json]) => json);
  if (daily === undefined || prices === undefined || list === undefined) throw new Error("a file was not read");
  return readLiquidity({ "liquidity-daily": daily, "daily-price-stats": prices, list });
});

const checkErrors = tsc("--project", NODE_CONFIG);
if (checkErrors !== undefined) fail(`the build scripts do not type-check (tsc --project tsconfig.json):\n${checkErrors}`);
const scripts = await compileScripts();

await prepareOut(out);
await cp(SRC, out, { recursive: true, filter: (path) => isCopied(relativeToSrc(path)) });
const stamp = `?v=${commit.slice(0, 9)}`;
for (const file of await readdir(scripts, { recursive: true })) {
  if (!file.endsWith(".js")) continue;
  const path = join(scripts, file);
  await writeFile(path, (await readFile(path, "utf8")).replace(/(\bfrom\s*|\bimport\()"(\.{1,2}\/[^"?]+\.m?js)"/g, `$1"$2${stamp}"`));
}
await cp(scripts, out, { recursive: true });
await mkdir(join(out, "vendor"), { recursive: true });
await cp(OPENPGP, join(out, "vendor/openpgp.min.mjs"));
await cp(xpiPath, join(out, xpiName));
await cp(ascPath, join(out, `${xpiName}.asc`));

const values: Record<string, string> = {
  VERSION: version,
  COMMIT: commit,
  COMMIT_SHORT: commit.slice(0, 9),
  DESKTOP_VERSION: release.version,
  DESKTOP_TAG: release.tag,
  DESKTOP_DATE: release.date,
  DESKTOP_RELEASE_URL: release.url,
  DOWNLOAD_ROWS: downloadRows(release),
  DESKTOP_CHANGELOG: desktopChangelog.html,
  XPI_SIZE: formatSize(xpi.length),
  LIQUIDITY_CHART: liquidity.liquidityChart,
  PRICE_CHART: liquidity.priceChart,
  OFFER_ROWS: liquidity.offerRows,
  OFFER_COUNT: String(liquidity.offers),
};
const layout = new Map(await Promise.all(LAYOUT.map(async (name) => [name, await readFile(join(SRC, "layout", `${name}.html`), "utf8")] as const)));
const pages: string[] = [];
for (const page of PAGES) {
  const own: Record<string, string> = {
    ROOT: page.root,
    HOME: page.root || "./",
    ...Object.fromEntries(PAGES.map(({ nav }) => [`CURRENT_${nav}`, nav === page.nav ? ' aria-current="page"' : ""])),
    COMMIT: commit,
  };
  const parts: Record<string, string> = {};
  for (const name of LAYOUT) {
    const text = layout.get(name);
    if (text === undefined) fail(`src/layout/${name}.html was not read`);
    parts[name.toUpperCase().replace("-", "_")] = fill(text, { ...values, ...own, ...parts }, `layout/${name}.html`);
  }
  const filled = fill(await readFile(join(SRC, page.path), "utf8"), { ...values, ...own, ...parts }, page.path);
  const html = filled.replace(/\b(href|src)="(?![a-z]+:|#|\/\/)([^"?#]+\.(?:css|js|svg|png|webp))"/g, `$1="$2${stamp}"`);
  await mkdir(dirname(join(out, page.path)), { recursive: true });
  await writeFile(join(out, page.path), html);
  pages.push(html);
}
const styleHashes = [...new Set(pages.flatMap((html) => [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(([, css]) => css ?? fail("a <style> match has no content"))))]
  .map((css) => `'sha256-${createHash("sha256").update(css).digest("base64")}'`)
  .join(" ");
await writeFile(join(out, "_headers"), fill(await readFile(join(SRC, "_headers"), "utf8"), { STYLE_HASHES: styleHashes }, "_headers"));

const build = {
  version,
  commit,
  xpi: xpiName,
  xpiSha256: createHash("sha256").update(xpi).digest("hex"),
  desktop: { version: release.version, date: release.date, downloads: release.downloads.map((download) => download.name) },
};
await writeFile(join(out, "build.json"), `${JSON.stringify(build, null, 2)}\n`);
console.log(`Built ${out} (version ${version}, commit ${commit}, desktop ${release.version})`);

function required(name: "version" | "release-dir" | "out"): string {
  return args[name] || fail(`--${name} is missing. ${USAGE}`);
}

function fill(text: string, values: Readonly<Record<string, string>>, file: string): string {
  try {
    return fillOrThrow(text, values, file);
  } catch (error) {
    return fail(messageOf(error));
  }
}

async function attempt<T>(path: string, check: () => T | Promise<T>): Promise<T> {
  try {
    return await check();
  } catch (error) {
    return fail(`${path}: ${messageOf(error)}`);
  }
}

async function compileScripts(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "moksha-website-"));
  process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
  const errors = tsc("--project", BROWSER_CONFIG, "--noEmit", "false", "--outDir", dir);
  if (errors !== undefined) fail(`the modules in src/ do not compile (tsc --project tsconfig.browser.json):\n${errors}`);
  return dir;
}

function tsc(...tscArgs: string[]): string | undefined {
  try {
    execFileSync(process.execPath, [TSC, ...tscArgs], { cwd: HERE, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return undefined;
  } catch (error) {
    return outputOf(error);
  }
}

function isCopied(path: string): boolean {
  const template = path.endsWith(".html") || path === "_headers" || path === "layout" || path.startsWith(`layout${sep}`);
  return !template && !path.endsWith(".ts") && !path.endsWith(".mts");
}

async function prepareOut(dir: string): Promise<void> {
  const entries = await readdir(dir).catch((error: unknown): string[] => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  });
  if (entries.length > 0 && !entries.includes("build.json")) fail(`${dir} is not empty and has no build.json, so it is not an earlier build. Give an empty or new folder.`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
}

async function readRequired(path: string, what: string): Promise<Buffer> {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) fail(`${path} is missing: it must be ${what}`);
  return readFile(path);
}

function relativeToSrc(path: string): string {
  return path.slice(SRC.length + 1);
}

function git(...gitArgs: string[]): string {
  try {
    return execFileSync("git", gitArgs, { cwd: HERE, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (error) {
    return fail(`git ${gitArgs.join(" ")} failed${gitArgs[0] === "rev-parse" ? ", give --commit <sha>" : ""}: ${outputOf(error).trim() || messageOf(error)}`);
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function outputOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const output = [("stdout" in error ? error.stdout : ""), ("stderr" in error ? error.stderr : "")].filter((text) => typeof text === "string" && text.length > 0);
  return output.length > 0 ? output.join("\n") : error.message;
}

function fail(message: string): never {
  console.error(`build.ts: ${message}`);
  process.exit(1);
}

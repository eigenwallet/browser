import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync,
  rmSync, watch, writeFileSync, type FSWatcher,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { build } from "vite";
import { extensionScript } from "./firefox-extension";
// @ts-expect-error web-ext exposes its JavaScript API without declarations.
import webExt from "web-ext";

const webRoot = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(webRoot, "../..");

export function publishBuild(staging: string, installed: string): void {
  const next = installed + ".next";
  const previous = installed + ".previous";
  rmSync(next, { recursive: true, force: true });
  cpSync(staging, next, { recursive: true });
  const hadPrevious = existsSync(installed);
  if (hadPrevious) {
    rmSync(previous, { recursive: true, force: true });
    renameSync(installed, previous);
  }
  try {
    renameSync(next, installed);
  } catch (error) {
    if (hadPrevious) renameSync(previous, installed);
    throw error;
  }
  rmSync(previous, { recursive: true, force: true });
}

export function rebuildQueue(
  rebuild: (engine: boolean) => Promise<void>,
  report: (error: unknown) => void,
) {
  let active: Promise<void> | undefined;
  let pending = false;
  let enginePending = false;
  return (engine = false): Promise<void> => {
    pending = true;
    enginePending ||= engine;
    active ??= (async () => {
      while (pending) {
        const compileEngine = enginePending;
        pending = enginePending = false;
        try {
          await rebuild(compileEngine);
        } catch (error) {
          enginePending ||= compileEngine;
          report(error);
        }
      }
    })().finally(() => { active = undefined; });
    return active;
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      network: { type: "string", default: "testnet" },
      firefox: { type: "string" },
      port: { type: "string", default: "1423" },
      "firefox-arg": { type: "string", multiple: true, default: [] },
      "grant-site": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log("Usage: yarn workspace moksha-web dev:firefox [--network mainnet|testnet] [--firefox PATH] [--port 1423] [--firefox-arg ARG] [--grant-site]\n--grant-site builds an extension in which the development site is not built in: enable it in the extension Settings, as for a site outside the release list.\nFrontend edits reload automatically. Type r + Enter to rebuild Rust/Wasm. Ctrl+C stops this development browser.");
    return;
  }
  const network = values.network;
  if (network !== "mainnet" && network !== "testnet")
    throw new Error("--network must be mainnet or testnet");
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("--port must be between 1 and 65535");

  const directory = path.join(repoRoot, "target", "moksha-firefox-dev", network);
  const staging = path.join(directory, "build");
  const installed = path.join(directory, "extension");
  const profile = path.join(directory, "profile");
  const engineRoot = path.resolve(webRoot, "../engine");
  const engineDirectory = path.join(engineRoot, network === "mainnet" ? "www-mainnet" : "www");
  mkdirSync(profile, { recursive: true });

  process.env.VITE_NETWORK = network;
  process.env.VITE_SITE_URL = `http://127.0.0.1:${port}/`;
  process.env.MOKSHA_EXTENSION_DEV = "1";
  if (values["grant-site"]) process.env.MOKSHA_EXTENSION_DEV_GRANT_SITE = "1";
  process.env.VITE_GIT_COMMIT = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repoRoot, encoding: "utf8",
  }).trim();

  const children = new Set<ChildProcess>();
  const watchers: FSWatcher[] = [];
  let runner: {
    extensionRunners: { reloadAllExtensions(): Promise<{ reloadError?: Error }[]> }[];
    registerCleanup(callback: () => void): void;
    exit(): Promise<void>;
  } | undefined;
  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const input = createInterface({ input: process.stdin });
  const stop = async (code: number) => {
    if (stopping) return;
    stopping = true;
    process.exitCode = code;
    clearTimeout(timer);
    watchers.forEach((watcher) => watcher.close());
    input.close();
    children.forEach((child) => child.kill("SIGTERM"));
    if (runner) await runner.exit();
  };
  const stopWithError = (error: unknown) => {
    console.error(error);
    void stop(1).catch(console.error);
  };
  process.once("SIGINT", () => { void stop(0).catch(console.error); });
  process.once("SIGTERM", () => { void stop(0).catch(console.error); });
  const command = (name: string, args: string[], cwd: string, env = process.env) =>
    new Promise<void>((resolve, reject) => {
      const child = spawn(name, args, { cwd, env, stdio: "inherit" });
      children.add(child);
      child.once("error", (error) => {
        children.delete(child);
        reject(error);
      });
      child.once("exit", (code, signal) => {
        children.delete(child);
        if (code === 0) resolve();
        else reject(new Error(`${name} failed (${signal ?? code})`));
      });
    });

  const rebuild = rebuildQueue(async (engine) => {
    if (stopping) return;
    const started = performance.now();
    if (engine) {
      console.log("Compiling Rust/Wasm…");
      const env = { ...process.env };
      delete env.CC;
      delete env.CXX;
      if (process.platform === "darwin" && env.CC_wasm32_unknown_unknown === undefined && env["CC_wasm32-unknown-unknown"] === undefined) {
        const llvm = execFileSync("brew", ["--prefix", "llvm"], { encoding: "utf8" }).trim();
        env.CC_wasm32_unknown_unknown = path.join(llvm, "bin/clang");
        if (env.CXX_wasm32_unknown_unknown === undefined && env["CXX_wasm32-unknown-unknown"] === undefined)
          env.CXX_wasm32_unknown_unknown = path.join(llvm, "bin/clang++");
      }
      await command("cargo", ["build", "--locked", "--release", "--target", "wasm32-unknown-unknown"], engineRoot, env);
      const temporary = mkdtempSync(path.join(directory, "engine-"));
      const target = process.env.CARGO_TARGET_DIR === undefined
        ? path.join(repoRoot, "target")
        : path.resolve(engineRoot, process.env.CARGO_TARGET_DIR);
      try {
        await command("wasm-bindgen", ["--keep-debug", "--target", "web", "--no-typescript", "--out-dir", temporary,
          path.join(target, "wasm32-unknown-unknown/release/moksha_engine.wasm")], engineRoot);
        mkdirSync(engineDirectory, { recursive: true });
        for (const name of ["moksha_engine.js", "moksha_engine_bg.wasm"])
          cpSync(path.join(temporary, name), path.join(engineDirectory, name));
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
    }
    if (stopping) return;
    process.env.MOKSHA_BUILD_TARGET = "firefox";
    process.env.VITE_ENGINE_WASM_HASH = createHash("sha256")
      .update(readFileSync(path.join(engineDirectory, "moksha_engine_bg.wasm"))).digest("hex").slice(0, 16);
    await build({ configFile: path.join(webRoot, "vite.config.ts"), mode: "development", logLevel: "warn", clearScreen: false,
      build: { outDir: staging, minify: false, sourcemap: true } });
    if (stopping) return;
    writeFileSync(path.join(staging, "dev-reload.js"), await extensionScript("firefox/dev-reload.ts"));
    const background = path.join(staging, "background.html");
    writeFileSync(background, readFileSync(background, "utf8")
      .replace("</body>", '<script src="./dev-reload.js"></script></body>'));
    publishBuild(staging, installed);
    if (runner) {
      for (const browser of runner.extensionRunners)
        for (const result of await browser.reloadAllExtensions())
          if (result.reloadError) throw result.reloadError;
    } else {
      runner = await webExt.cmd.run({
        sourceDir: installed, firefox: values.firefox,
        firefoxProfile: profile, keepProfileChanges: true, noReload: true, noInput: true,
        startUrl: [process.env.VITE_SITE_URL], args: values["firefox-arg"],
        pref: {
          "browser.cache.disk.enable": false,
          "extensions.webextensions.keepStorageOnUninstall": true,
          "extensions.webextensions.keepUuidOnUninstall": true,
          "xpinstall.signatures.required": false,
          "xpinstall.whitelist.required": false,
        },
      }, { shouldExitProgram: false });
      if (stopping) {
        await runner!.exit();
        return;
      }
      runner!.registerCleanup(() => {
        runner = undefined;
        void stop(0).catch(console.error);
      });
    }
    console.log(`Extension ready in ${((performance.now() - started) / 1000).toFixed(1)}s. Firefox stays open. Type r + Enter to rebuild Rust/Wasm.`);
  }, (error) => {
    console.error("Build/reload failed; fix the error and save again, or type r to retry.");
    console.error(error);
  });

  const edited = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { void rebuild(); }, 250);
  };
  try {
    for (const directory of ["src", "firefox", "site", "public", "../../src-gui-shared/src"])
      watchers.push(watch(path.resolve(webRoot, directory), { recursive: true }, edited));
    for (const [directory, files] of [
      [".", ["index.html", "background.html", "widget.html", "vite.config.ts", "firefox-extension.ts", "build-commit.ts", "package.json"]],
      ["../engine/www", ["worker.js"]],
      ["..", ["default-esplora-urls.json", "default-monero-nodes.json"]],
    ] as const)
      watchers.push(watch(path.resolve(webRoot, directory), (_event, file) => {
        if (file === null || (files as readonly string[]).includes(String(file))) edited();
      }));
    watchers.forEach((watcher) => watcher.on("error", stopWithError));
    input.on("line", (line) => {
      if (line.trim() === "r") void rebuild(true);
    });

    const require = createRequire(import.meta.url);
    const viteCli = path.join(path.dirname(require.resolve("vite/package.json")), "bin/vite.js");
    const website = spawn(process.execPath, [viteCli, "--host", "127.0.0.1", "--port", String(port), "--strictPort", "--clearScreen", "false"], {
      cwd: webRoot, stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, MOKSHA_BUILD_TARGET: "website" },
    });
    children.add(website);
    website.once("error", stopWithError);
    website.once("exit", (code) => {
      children.delete(website);
      if (!stopping) stopWithError(new Error(`The website dev server stopped (${code})`));
    });
    console.log(`Development profile: ${profile}\nReloading restarts this development wallet's engine; Firefox and its other tabs stay open.`);
    await rebuild(true);
  } catch (error) {
    await stop(1);
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  main().catch((error) => { console.error(error); process.exitCode = 1; });

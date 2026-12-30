import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { errorText } from "./protocol";
import { connect, session, sleep, type Session, type Target } from "./dev-cdp";

const webRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repoRoot = path.resolve(webRoot, "../..");
const EXT =
  process.env.MOKSHA_CHROME_PACKAGE ??
  path.join(repoRoot, "target", "moksha-chrome");
const CHROME =
  process.env.MOKSHA_CHROME_BINARY ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = 9337;
const profile = mkdtempSync(path.join(tmpdir(), "moksha-chrome-"));
const chrome = spawn(CHROME, [
  `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`,
  "--enable-unsafe-extension-debugging", "--no-first-run",
  "--no-default-browser-check", "--headless=new", "about:blank",
], { stdio: ["ignore", "pipe", "pipe"] });
let stderr = ""; chrome.stderr.on("data", (d) => { stderr += d.toString(); });
async function ws(): Promise<string> {
  for (let i = 0; i < 60; i++) {
    try { return (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl; } catch { await sleep(500); }
  }
  throw new Error("no devtools:\n" + stderr.slice(0, 1500));
}
const RUN_DEADLINE_MS = 8 * 60 * 1000;
const watchdog = setTimeout(() => {
  console.log(`\nThe smoke test did not finish within ${RUN_DEADLINE_MS / 1000}s.`);
  process.exitCode = 1;
  process.exit(1);
}, RUN_DEADLINE_MS);
watchdog.unref();

const pass: string[] = [], fail: string[] = [];
const check = (ok: boolean, label: string, detail: unknown = "") => {
  (ok ? pass : fail).push(label + (detail ? ` — ${detail}` : ""));
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${String(detail).slice(0, 220)}` : ""}`);
};

try {
  const client = await connect(await ws());
  await client.send("Target.setDiscoverTargets", { discover: true });
  const { id } = await client.send("Extensions.loadUnpacked", { path: EXT });
  const find = async (suffix: string) => {
    for (let i = 0; i < 80; i++) {
      const { targetInfos } = await client.send("Target.getTargets");
      const t = targetInfos.find((t) => t.url.includes(id) && t.url.endsWith(suffix));
      if (t) return t;
      await sleep(250);
    }
    return null;
  };

  console.log("== manifest loads and both contexts start ==");
  const swTarget = await find("service-worker.js");
  check(!!swTarget, "service worker runs");
  const offTarget = await find("offscreen.html");
  check(!!offTarget, "service worker created the offscreen document");
  if (!offTarget) throw new Error("no offscreen document");
  const off = await session(client, offTarget.targetId);

  const ownerReady = (line: string) => line.includes("Extension engine owner ready");
  const workerStarted = (line: string) => line.includes("Engine worker started");
  const startedEngine = async (
    previous?: string,
  ): Promise<{ target: Target; frame: Session } | null> => {
    for (let i = 0; i < 120; i++) {
      const target = await find("engine-frame.html");
      if (target && target.targetId !== previous) {
        const frame = await session(client, target.targetId);
        for (; i < 120; i++) {
          if (frame.logs().some(workerStarted)) return { target, frame };
          await sleep(500);
        }
      }
      await sleep(500);
    }
    return null;
  };
  const engine = await startedEngine();
  for (let i = 0; i < 60 && !off.logs().some(ownerReady); i++) await sleep(1000);

  console.log("\n== the offscreen document is the wallet owner ==");
  const owner = await off.evaluate("globalThis.__mokshaOffscreenDocument === true");
  check(owner.value === true, "confirmed as the offscreen document by the worker");
  const ns = await off.evaluate("Object.keys(browser).sort().join(',')");
  check(String(ns.value).includes("storage"), "proxied browser namespaces", ns.value);
  const manifest = await off.evaluate("JSON.stringify(browser.runtime.getManifest().permissions.slice(0,3))");
  check(String(manifest.value).includes("storage"), "getManifest merges host_permissions", manifest.value);
  const hosts = await off.evaluate("browser.runtime.getManifest().permissions.filter(p=>p.includes('://')).length");
  check(Number(hosts.value) > 10, "host patterns visible to site-access", `${hosts.value} patterns`);

  console.log("\n== proxied calls reach Chrome through the worker ==");
  const calls: [string, string, unknown][] = [
    ["storage.local round trip", "(async()=>{await browser.storage.local.set({__probe:42});const g=await browser.storage.local.get('__probe');await browser.storage.local.remove('__probe');return JSON.stringify(g)})()", '{"__probe":42}'],
    ["storage.session round trip", "(async()=>{await browser.storage.session.set({__p:'x'});return JSON.stringify(await browser.storage.session.get('__p'))})()", '{"__p":"x"}'],
    ["badge text", "(async()=>{await browser.browserAction.setBadgeText({text:'3'});return 'ok'})()", "ok"],
    ["permissions.getAll", "(async()=>typeof (await browser.permissions.getAll()).origins)()", "object"],
    ["scripting registry", "(async()=>Array.isArray(await browser.scripting.getRegisteredContentScripts()))()", true],
  ];
  for (const [label, expression, expect] of calls) {
    const result = await off.evaluate(expression);
    check(result.value === expect || String(result.value) === String(expect), label, result.value ?? result.error);
  }

  console.log("\n== the wallet runs in the offscreen document ==");
  const logs = off.logs();
  check(logs.some((l) => l.includes("Extension background page starting")), "background module ran");
  check(logs.some(ownerReady), "engine owner ready");
  check(engine !== null, "engine worker started");
  const errors = logs.filter((l) => l.startsWith("[error]") || l.startsWith("[exception]"));
  check(errors.length === 0, "no errors in the offscreen console", errors.slice(0, 2).join(" | "));

  console.log("\n== the wallet UI connects to it ==");
  const { targetId } = await client.send("Target.createTarget", { url: `chrome-extension://${id}/index.html` });
  const ui = await session(client, targetId);
  for (let i = 0; i < 40; i++) {
    if (ui.logs().some((l) => l.includes("connected to background page"))) break;
    await sleep(1000);
  }
  check(ui.logs().some((l) => l.includes("connected to background page")), "runtime.connect from a tab reaches the offscreen document");
  await sleep(6000);
  const body = await ui.evaluate("document.body.innerText.slice(0,220)");
  check(!String(body.value).includes("Open this page in Firefox"), "the UI is not sent to Firefox");
  check(!String(body.value).includes("built against a different engine"), "page and engine agree on the build");
  console.log("    UI shows: " + JSON.stringify(String(body.value).replace(/\n/g, " / ")).slice(0, 260));

  console.log("\n== a crashed engine process comes back by itself ==");
  check(engine?.target.type === "iframe", "the engine has a process of its own");
  void engine?.frame
    .evaluate(
      "for (const all = []; ; ) all.push(new Array(1e5).fill(String(Math.random())))",
    )
    .catch(() => {});
  check(
    (await startedEngine(engine?.target.targetId)) !== null,
    "the engine starts again after it ran out of memory",
  );
  const alive = await client.send("Target.getTargets");
  check(
    alive.targetInfos.some((t) => t.targetId === offTarget.targetId),
    "the extension was not terminated",
  );
  for (let i = 0; i < 60; i++) {
    if (ui.logs().filter((l) => l.includes("connected to background page")).length > 1) break;
    await sleep(500);
  }
  check(
    ui.logs().filter((l) => l.includes("connected to background page")).length > 1,
    "the wallet tab reconnects",
  );

  console.log("\n== only the offscreen document may drive the proxy ==");
  const abuse = await ui.evaluate(`
    (async () => {
      const answer = await chrome.runtime.sendMessage({
        type: 'moksha-platform-call',
        call: 'tabs.create',
        args: [{ url: 'https://example.com/' }],
      });
      return JSON.stringify(answer);
    })()`);
  check(
    String(abuse.value).includes("Only the offscreen document"),
    "a wallet tab cannot make a proxied call",
    abuse.value,
  );

  console.log("\n== the wallet survives the service worker dying ==");
  let closed = true;
  await client
    .send("Target.closeTarget", { targetId: swTarget?.targetId })
    .catch(() => {
      closed = false;
    });
  check(closed, "the service worker could be stopped");
  await sleep(3000);
  const afterKill = await client.send("Target.getTargets");
  check(
    !afterKill.targetInfos.some((t) => t.targetId === swTarget?.targetId),
    "the old service worker is gone",
  );
  const { targetInfos } = await client.send("Target.getTargets");
  const stillThere = targetInfos.some((t) => t.url.endsWith("offscreen.html"));
  check(stillThere, "the offscreen document outlives the service worker");
  const after = await off.evaluate("(async()=>{await browser.storage.local.set({__after:1});return JSON.stringify(await browser.storage.local.get('__after'))})()");
  check(String(after.value) === '{"__after":1}', "a proxied call wakes a new worker and succeeds", after.value ?? after.error);
  const engineAfter = await off.evaluate("typeof browser.runtime.id === 'string'");
  check(engineAfter.value === true, "the offscreen document still has its runtime");

  console.log("\n== the wallet store keeps its promises ==");
  const store = await off.evaluate(`
    (async () => {
      const db = await new Promise((res, rej) => {
        const q = indexedDB.open('moksha-wallet', 2);
        q.onupgradeneeded = () => {
          for (const store of ['files', 'caches'])
            if (!q.result.objectStoreNames.contains(store)) q.result.createObjectStore(store);
        };
        q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
      });
      const strict = db.transaction('files', 'readwrite', { durability: 'strict' }).durability;
      const fallback = db.transaction('files', 'readwrite').durability;
      return JSON.stringify({ strict, fallback });
    })()`);
  const durability = JSON.parse(String(store.value ?? "{}"));
  check(durability.strict === "strict", "a strict transaction really is strict", store.value);
  check(
    durability.fallback !== "strict",
    "and the default is not, which is why it is asked for",
    store.value,
  );
  console.log("\n== the UI learns when the wallet goes away ==");
  await ui.evaluate(`
    (() => {
      const probe = chrome.runtime.connect({ name: 'moksha-wallet-ui' });
      probe.onDisconnect.addListener(() => { sessionStorage.gone = 'yes'; });
    })()`);
  const connections = () =>
    ui.logs().filter((l) => l.includes("connected to background page")).length;
  const before = connections();
  await sleep(1000);
  const swNow = await find("service-worker.js");
  if (swNow === null) {
    check(false, "the service worker could be found to close the document");
  } else {
    const live = await session(client, swNow.targetId);
    await live.evaluate("chrome.offscreen.closeDocument().catch(() => {})");
  }
  for (let i = 0; i < 120 && connections() === before; i++) await sleep(250);
  check(connections() > before, "the wallet tab brings the wallet back by itself");
  const gone = await ui.evaluate("sessionStorage.gone");
  check(gone.value === "yes", "a UI port sees onDisconnect when the offscreen document closes");

  console.log(`\n===== ${pass.length} passed, ${fail.length} failed =====`);
  if (fail.length) {
    console.log("failed:\n" + fail.map((f) => "  - " + f).join("\n"));
    process.exitCode = 1;
  }
  if (pass.length === 0) {
    console.log("no checks ran at all");
    process.exitCode = 1;
  }
} catch (error) {
  console.log("ERROR:", errorText(error), "\n", stderr.slice(-1500));
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
  chrome.kill("SIGKILL"); await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}

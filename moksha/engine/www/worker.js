const engineHost = globalThis.mokshaEngineHost;
const base = engineHost?.url ?? import.meta.url;

const buildVersion = new URL(base).searchParams.get("v");

function versionedAssetUrl(asset) {
  const url = new URL(asset, base);
  if (buildVersion !== null) url.searchParams.set("v", buildVersion);
  return url;
}

Error.stackTraceLimit = Infinity;
let panicDetail = null;
let dead = false;

const consoleError = console.error.bind(console);
const consoleWarn =
  typeof console.warn === "function" ? console.warn.bind(console) : null;
const consoleInfo =
  typeof console.info === "function" ? console.info.bind(console) : null;

function formatArgs(args) {
  let stack;
  const parts = args.map((arg) => {
    if (arg instanceof Error) {
      if (stack === undefined && arg.stack) stack = arg.stack;
      return arg.message || String(arg);
    }
    if (typeof arg === "string") return arg;
    try {
      return JSON.stringify(arg);
    } catch {
      return String(arg);
    }
  });
  return { message: parts.join(" "), stack };
}

function reportJs(level, message, stack) {
  if (typeof globalThis.mokshaAppendLogs !== "function") {
    return;
  }
  const entry = {
    source: "js",
    context: "worker",
    timestamp: new Date().toISOString(),
    level,
    message,
    ...(stack ? { stack } : {}),
  };
  void globalThis.mokshaAppendLogs([JSON.stringify(entry)]).catch((err) => {
    consoleError("Failed to persist worker log:", err);
  });
}

function report(text, stack) {
  reportJs("ERROR", text, stack);
}

console.error = (...args) => {
  consoleError(...args);
  const { message, stack } = formatArgs(args);
  const detail = stack || message;
  if (detail.startsWith("panicked at ")) panicDetail = detail;
  reportJs("ERROR", message, stack);
};

if (consoleWarn !== null) {
  console.warn = (...args) => {
    consoleWarn(...args);
    const { message, stack } = formatArgs(args);
    reportJs("WARN", message, stack);
  };
}

if (consoleInfo !== null) {
  console.info = (...args) => {
    consoleInfo(...args);
    const { message, stack } = formatArgs(args);
    reportJs("INFO", message, stack);
  };
}

function die(reason) {
  if (dead) return;
  dead = true;
  const message = String(reason);
  const stack = reason instanceof Error ? reason.stack : undefined;
  const thrown = !stack
    ? message
    : stack.startsWith(message)
      ? stack
      : `${message}\n${stack}`;
  const detail =
    panicDetail === null ? thrown : `${panicDetail}\n\nFatal trap:\n${thrown}`;
  report(`engine died: ${detail}`);
  postMessage(JSON.stringify({ engineDied: { reason: detail } }));
}

function isFatal(reason) {
  return reason instanceof WebAssembly.RuntimeError;
}

self.addEventListener("unhandledrejection", (e) => {
  if (isFatal(e.reason)) {
    die(e.reason);
    return;
  }

  report(`unhandled rejection: ${e.reason}`);
});

self.addEventListener("error", (e) => {
  die(e.error ?? `${e.message} at ${e.filename}:${e.lineno}:${e.colno}`);
});

const PROGRESS_INTERVAL_MS = 100;

function postLoad(load) {
  postMessage(JSON.stringify({ engineLoad: load }));
}

function totalBytes(response) {
  const uncompressed = response.headers.get("X-Uncompressed-Length");
  if (uncompressed !== null) return Number(uncompressed);

  if (response.headers.get("Content-Encoding") !== null) return null;

  const length = response.headers.get("Content-Length");
  return length === null ? null : Number(length);
}

async function fetchEngineWasm() {
  const url = versionedAssetUrl("moksha_engine_bg.wasm");
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`fetching ${url} failed with HTTP ${response.status}`);
  }

  const compilationResponse = response.clone();
  const total = totalBytes(response);

  const reader = response.body.getReader();
  const chunks = [];
  let loaded = 0;
  let lastPost = 0;

  postLoad({ phase: "downloading", loaded, total });

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;

    chunks.push(value);
    loaded += value.length;

    const now = performance.now();
    if (now - lastPost < PROGRESS_INTERVAL_MS) continue;

    lastPost = now;
    postLoad({ phase: "downloading", loaded, total });
  }

  postLoad({ phase: "downloading", loaded, total });

  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }

  return { bytes, compilationResponse };
}

async function engineWasmHash(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
}

function noHttpCache() {
  const fetchWithCache = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (input, init) =>
    fetchWithCache(input, { cache: "no-store", ...init });
}

let send;
try {
  console.info?.("Engine worker loading WebAssembly module");
  const glue = versionedAssetUrl("moksha_engine.js").href;
  const engine = await (engineHost?.load(glue) ?? import(glue));
  send = engine.send;
  const { default: init, start } = engine;
  const { bytes, compilationResponse } = await fetchEngineWasm();
  postMessage(JSON.stringify({ engineWasmHash: await engineWasmHash(bytes) }));
  postLoad({ phase: "starting" });
  await init({ module_or_path: compilationResponse });
  noHttpCache();
  start();
  console.info?.("Engine worker started");
} catch (err) {
  die(err);
  throw err;
}

postLoad({ phase: "ready" });

self.onmessage = ({ data }) => {
  try {
    send(data);
  } catch (err) {
    if (isFatal(err)) {
      die(err);
      return;
    }

    const detail = err instanceof Error ? err.message : String(err);
    report(detail);
    if (
      typeof data === "object" &&
      data !== null &&
      typeof data.request_id === "string"
    ) {
      postMessage(
        JSON.stringify({
          commandRejected: {
            request_id: data.request_id,
            error: detail,
            busy: err?.name === "EngineBusy",
          },
        }),
      );
    }
  }
};

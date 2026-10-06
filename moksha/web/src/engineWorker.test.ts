import { readFileSync } from "node:fs";
import vm from "node:vm";
import { expect, it } from "vitest";

const source = readFileSync(
  new URL("../../engine/www/worker.js", import.meta.url),
  "utf8",
)
  .replaceAll("import.meta.url", '"https://example.test/worker.js?v=build"')
  .replace(
    'import(versionedAssetUrl("moksha_engine.js").href)',
    "loadEngine()",
  );

async function worker(startupPanic = false) {
  const messages: { engineDied?: { reason: string } }[] = [];
  type Failure = { reason?: Error; error?: Error; message?: string };
  const listeners: Record<string, (event: Failure) => void> = {};
  const self: {
    onmessage?: (event: { data: object }) => void;
    addEventListener: (
      name: string,
      listener: (event: Failure) => void,
    ) => void;
  } = {
    addEventListener: (name, listener) => {
      listeners[name] = listener;
    },
  };
  let initializedWith: unknown;
  const compilationResponse = {
    url: "https://example.test/moksha_engine_bg.wasm",
  };
  const context = vm.createContext({
    initialize: (options: { module_or_path: unknown }) => {
      initializedWith = options.module_or_path;
    },
    URL,
    Error,
    WebAssembly,
    Uint8Array,
    String,
    Number,
    performance,
    crypto: { subtle: { digest: async () => new Uint8Array(32).buffer } },
    console: { error() {} },
    self,
    postMessage: (data: string) => messages.push(JSON.parse(data)),
    fetch: async () => ({
      ok: true,
      clone: () => compilationResponse,
      headers: { get: () => null },
      body: { getReader: () => ({ read: async () => ({ done: true }) }) },
    }),
  });
  vm.runInContext(
    `loadEngine = async () => ({ default: initialize, start: () => { ${startupPanic ? 'console.error("panicked at startup.rs:12\\nStack:\\nengine::startup"); throw new WebAssembly.RuntimeError("unreachable")' : ""} }, send: () => { console.error("panicked at wallet.rs:42: called Result::unwrap() on an Err value\\nStack:\\nengine::wallet\\nengine::run"); throw new WebAssembly.RuntimeError("unreachable"); } });`,
    context,
  );
  const stackTraceLimit = Error.stackTraceLimit;
  try {
    await vm.runInContext(`(async () => { ${source} })()`, context);
  } catch {
  } finally {
    Error.stackTraceLimit = stackTraceLimit;
  }
  return { messages, self, listeners, initializedWith, compilationResponse };
}

it("includes the panic hook message and both stacks once when a command traps", async () => {
  const { messages, self, listeners } = await worker();
  self.onmessage?.({ data: {} });
  listeners.unhandledrejection({
    reason: new WebAssembly.RuntimeError("duplicate"),
  });
  const deaths = messages.filter((message) => message.engineDied);
  expect(deaths).toHaveLength(1);
  expect(deaths[0].engineDied?.reason).toContain("Result::unwrap()");
  expect(deaths[0].engineDied?.reason).toContain("engine::wallet\nengine::run");
  expect(deaths[0].engineDied?.reason).toContain(
    "Fatal trap:\nRuntimeError: unreachable",
  );
});

it("preserves startup panic details and an error-event stack", async () => {
  const startup = await worker(true);
  expect(
    startup.messages.find((message) => message.engineDied)?.engineDied?.reason,
  ).toContain("engine::startup");
  const running = await worker();
  const error = new Error("worker failure");
  running.listeners.error({ error, message: error.message });
  expect(
    running.messages.find((message) => message.engineDied)?.engineDied?.reason,
  ).toBe(error.stack);
});

it("passes the fetched response to wasm-bindgen so DWARF URLs retain their origin", async () => {
  const result = await worker();
  expect(result.initializedWith).toBe(result.compilationResponse);
});

it("preserves the message when the browser stack contains only frames", async () => {
  const running = await worker();
  const error = new Error("HTTP 404 fetching engine.wasm");
  error.stack = "fetchEngineWasm@https://example.test/worker.js:188:11";
  running.listeners.error({ error, message: error.message });
  expect(
    running.messages.find((message) => message.engineDied)?.engineDied?.reason,
  ).toBe(`Error: ${error.message}\n${error.stack}`);
});

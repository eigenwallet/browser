import { readFileSync } from "node:fs";
import vm from "node:vm";
import { expect, it, vi } from "vitest";

it("rejects a malformed storage reply without losing the pending request", async () => {
  const source = readFileSync(new URL("../firefox/extension-worker.js", import.meta.url), "utf8");
  let receive!: (event: object) => void;
  let sent!: { storageRequest: { id: number } };
  const clear = vi.fn();
  const context = vm.createContext({
    setTimeout: () => 1,
    clearTimeout: clear,
    postMessage: (message: typeof sent) => { sent = message; },
    self: { addEventListener: (_: string, listener: typeof receive) => { receive = listener; } },
  });
  vm.runInContext(source.slice(0, source.indexOf('const url = new URL("worker.js"')), context);
  const result = vm.runInContext('mokshaExtensionStorage("get", "file:wallet", null)', context);
  receive({ data: { storageResponse: { id: sent.storageRequest.id } }, stopImmediatePropagation() {} });
  await expect(result).rejects.toThrow("Invalid extension storage response");
  expect(clear).toHaveBeenCalledWith(1);
});

import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

const script = new URL("../../package-wasm.ts", import.meta.url);
function custom(name: string, data: number[]) {
  const payload = [name.length, ...Buffer.from(name), ...data];
  return [0, payload.length, ...payload];
}
const code = [
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127, 3, 2, 1, 0, 7, 10, 1, 6,
  97, 110, 115, 119, 101, 114, 0, 0, 10, 6, 1, 4, 0, 65, 42, 11,
];

it("ships named executable Wasm with a matching external DWARF file", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "moksha-debug-"));
  const file = path.join(directory, "engine.wasm");
  const symbols = path.join(directory, "website");
  try {
    const original = Buffer.from([
      ...code,
      ...custom("name", []),
      ...custom(".debug_line", [1, 2, 3]),
    ]);
    writeFileSync(file, original);
    execFileSync(process.execPath, [
      "--import",
      "tsx",
      fileURLToPath(script),
      file,
      symbols,
    ]);
    const packaged = readFileSync(file);
    const module = await WebAssembly.compile(packaged);
    const instance = await WebAssembly.instantiate(module);
    expect((instance.exports.answer as () => number)()).toBe(42);
    expect(WebAssembly.Module.customSections(module, "name")).toHaveLength(1);
    expect(
      WebAssembly.Module.customSections(module, ".debug_line"),
    ).toHaveLength(0);
    const debugFile = readdirSync(directory).find((name) =>
      name.endsWith(".debug.wasm"),
    );
    expect(debugFile).toBeDefined();
    expect(readFileSync(path.join(directory, debugFile!))).toEqual(original);
    expect(readFileSync(path.join(symbols, debugFile!))).toEqual(original);
    unlinkSync(path.join(symbols, debugFile!));
    const reference = new Uint8Array(
      WebAssembly.Module.customSections(module, "external_debug_info")[0],
    );
    expect(new TextDecoder().decode(reference.slice(1))).toBe(debugFile);
    execFileSync(process.execPath, [
      "--import",
      "tsx",
      fileURLToPath(script),
      file,
      symbols,
    ]);
    expect(readFileSync(file)).toEqual(packaged);
    expect(readFileSync(path.join(symbols, debugFile!))).toEqual(original);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

it("refuses release artifacts without debug info", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "moksha-debug-"));
  const file = path.join(directory, "engine.wasm");
  try {
    writeFileSync(file, Buffer.from([...code, ...custom("name", [])]));
    expect(() =>
      execFileSync(
        process.execPath,
        ["--import", "tsx", fileURLToPath(script), file],
        {
          stdio: "pipe",
        },
      ),
    ).toThrow(/missing DWARF/);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

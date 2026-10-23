import { readFileSync, writeFileSync, existsSync, copyFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import process from "node:process";
import { Buffer } from "node:buffer";

const file = process.argv[2];
if (file === undefined)
  throw new Error("Usage: node package-wasm.ts <engine.wasm> [symbols-directory]");
const bytes = readFileSync(file);
const module = new WebAssembly.Module(bytes);
if (WebAssembly.Module.customSections(module, "name").length !== 1) {
  throw new Error("Release Wasm must retain its function names");
}
let offset = 8;
function readU32(): number {
  let value = 0;
  for (let shift = 0; shift < 35; shift += 7) {
    const byte = bytes[offset++];
    value += (byte & 127) * 2 ** shift;
    if (byte < 128) return value;
  }
  throw new Error("Invalid Wasm section length");
}
function u32(value: number): Buffer<ArrayBuffer> {
  const result = [];
  do {
    const next = value >>> 7;
    result.push((value & 127) | (next ? 128 : 0));
    value = next;
  } while (value);
  return Buffer.from(result);
}
function string(value: string): Buffer<ArrayBuffer> {
  const data = Buffer.from(value);
  return Buffer.concat([u32(data.length), data]);
}
const kept = [bytes.subarray(0, 8)];
let dwarf = false;
let external: string | null = null;
while (offset < bytes.length) {
  const start = offset;
  const id = bytes[offset++];
  const size = readU32();
  const end = offset + size;
  let name = "";
  if (id === 0) {
    const length = readU32();
    name = bytes.toString("utf8", offset, offset + length);
    offset += length;
  }
  if (name === "external_debug_info") {
    const length = readU32();
    external = bytes.toString("utf8", offset, offset + length);
  }
  if (name.startsWith(".debug_")) dwarf = true;
  else if (name !== "external_debug_info")
    kept.push(bytes.subarray(start, end));
  offset = end;
}
let debugFile: string;
if (!dwarf) {
  if (
    external === null ||
    !existsSync(path.join(path.dirname(file), external))
  ) {
    throw new Error(
      "Release Wasm is missing DWARF; build with debug line tables and wasm-bindgen --keep-debug",
    );
  }
  debugFile = external;
} else {
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const name = `${path.basename(file, ".wasm")}.${hash}.debug.wasm`;
  debugFile = name;
  writeFileSync(path.join(path.dirname(file), name), bytes);
  const section = Buffer.concat([string("external_debug_info"), string(name)]);
  kept.push(Buffer.from([0]), u32(section.length), section);
  const output = Buffer.concat(kept);
  new WebAssembly.Module(output);
  writeFileSync(file, output);
}

const symbolsDirectory = process.argv[3];
if (symbolsDirectory !== undefined) {
  mkdirSync(symbolsDirectory, { recursive: true });
  copyFileSync(path.join(path.dirname(file), debugFile), path.join(symbolsDirectory, debugFile));
}

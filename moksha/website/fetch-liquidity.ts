#!/usr/bin/env node
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ENDPOINTS } from "./lib/liquidity.ts";

const USAGE = "Usage: node fetch-liquidity.ts <dir>";
const API = "https://api.eigenwallet.org/api";

const args = process.argv.slice(2);
const [dir] = args;
if (args.length !== 1 || dir === undefined) {
  console.error(USAGE);
  process.exit(1);
}

try {
  await mkdir(dir, { recursive: true });
  const tmp = await mkdtemp(join(dir, ".fetch-liquidity-"));
  try {
    const files = ENDPOINTS.map((name) => `${name}.json`);
    for (const name of ENDPOINTS) {
      const response = await fetch(`${API}/${name}`, { signal: AbortSignal.timeout(60_000) });
      if (!response.ok) throw new Error(`${API}/${name} answered ${response.status}`);
      await writeFile(join(tmp, `${name}.json`), Buffer.from(await response.arrayBuffer()));
    }
    for (const file of files) await rename(join(tmp, file), join(dir, file));
    console.log(`Saved the liquidity data into ${dir}`);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
} catch (error) {
  console.error(`fetch-liquidity.ts: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

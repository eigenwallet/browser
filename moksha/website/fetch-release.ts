#!/usr/bin/env node
import { mkdir } from "node:fs/promises";
import { gh } from "./lib/gh.ts";

const USAGE = "Usage: node fetch-release.ts <version> <dir>";

const args = process.argv.slice(2);
const [version, dir] = args;
if (args.length !== 2 || version === undefined || dir === undefined) {
  console.error(USAGE);
  process.exit(1);
}
if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`the version must be X.Y.Z, for example 1.2.3, not "${version}"`);

try {
  await mkdir(dir, { recursive: true });
  gh([
    "release", "download", `moksha-${version}`,
    "--repo", "eigenwallet/browser",
    "--dir", dir,
    "--clobber",
    "--pattern", `eigenwallet-mainnet-${version}.xpi`,
    "--pattern", `eigenwallet-mainnet-${version}.xpi.asc`,
  ]);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

function fail(message: string): never {
  console.error(`fetch-release.ts: ${message}`);
  process.exit(1);
}

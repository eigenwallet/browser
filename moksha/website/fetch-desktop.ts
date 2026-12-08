#!/usr/bin/env node
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ghOutput } from "./lib/gh.ts";

const USAGE = "Usage: node fetch-desktop.ts <dir>";

const args = process.argv.slice(2);
const [dir] = args;
if (args.length !== 1 || dir === undefined) {
  console.error(USAGE);
  process.exit(1);
}

try {
  await mkdir(dir, { recursive: true });
  const tmp = await mkdtemp(join(dir, ".fetch-desktop-"));
  try {
    const release = ghOutput(["api", "repos/eigenwallet/core/releases/latest"]);
    const tag = tagOf(release);
    const changelog = ghOutput(["api", "-H", "Accept: application/vnd.github.raw", `repos/eigenwallet/core/contents/CHANGELOG.md?ref=${tag}`]);
    await writeFile(join(tmp, "release.json"), release);
    await writeFile(join(tmp, "CHANGELOG.md"), changelog);
    await rename(join(tmp, "release.json"), join(dir, "release.json"));
    await rename(join(tmp, "CHANGELOG.md"), join(dir, "CHANGELOG.md"));
    console.log(`Saved release ${tag} of eigenwallet/core into ${dir}`);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

function tagOf(json: Buffer): string {
  const release: unknown = JSON.parse(json.toString("utf8"));
  const tag = typeof release === "object" && release !== null && "tag_name" in release ? release.tag_name : undefined;
  if (typeof tag !== "string" || !/^v?\d+\.\d+\.\d+$/.test(tag)) throw new Error(`the latest release has the tag ${JSON.stringify(tag)}, not X.Y.Z`);
  return tag;
}

function fail(message: string): never {
  console.error(`fetch-desktop.ts: ${message}`);
  process.exit(1);
}

import semver from "semver";
import type { NewestRelease } from "@/state/releaseSlice";
import { readJsonFile } from "./publicFile";

const READ_INTERVAL_MS = 24 * 60 * 60 * 1000;

const TAG_PREFIX = "moksha-";

export function startReleaseCheck(
  websiteUrl: string,
  latestReleaseUrl: string,
  version: string,
  read: (release: NewestRelease) => void,
  failed: (error: string) => void,
): void {
  const check = () =>
    void readSources(websiteUrl, latestReleaseUrl)
      .then((versions) => newestRelease(versions, version))
      .then(read, (error: unknown) => failed(errorMessage(error)));
  check();
  setInterval(check, READ_INTERVAL_MS);
}

async function readSources(
  websiteUrl: string,
  latestReleaseUrl: string,
): Promise<string[]> {
  const buildFileUrl = new URL("build.json", websiteUrl).href;
  const sources = await Promise.allSettled([
    readJsonFile(buildFileUrl, "build file").then(buildFileVersion),
    readJsonFile(latestReleaseUrl, "latest release").then(latestReleaseVersion),
  ]);
  const versions: string[] = [];
  const errors: string[] = [];
  for (const source of sources) {
    if (source.status === "fulfilled") {
      versions.push(source.value);
      continue;
    }
    console.warn("A source of the release check failed", source.reason);
    errors.push(errorMessage(source.reason));
  }
  if (versions.length === 0) throw new Error(errors.join(". "));
  return versions;
}

export function buildFileVersion(file: unknown): string {
  const version = field(file, "version", "build file");
  if (!isVersion(version))
    throw new Error("The build file has no version like 1.2.0");
  return version;
}

export function latestReleaseVersion(file: unknown): string {
  const tag = field(file, "tag_name", "latest release");
  if (typeof tag !== "string" || !tag.startsWith(TAG_PREFIX))
    throw new Error(`The latest release has no tag like ${TAG_PREFIX}1.2.0`);
  const version = tag.slice(TAG_PREFIX.length);
  if (!isVersion(version))
    throw new Error(`The latest release has no tag like ${TAG_PREFIX}1.2.0`);
  return version;
}

export function newestRelease(
  versions: string[],
  version: string,
): NewestRelease {
  const [newest] = semver.rsort(versions);
  if (newest === undefined)
    throw new Error("No source of the release check named a version");
  return { version: newest, newer: semver.gt(newest, version) };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function field(file: unknown, key: string, name: string): unknown {
  if (file === null || typeof file !== "object" || Array.isArray(file))
    throw new Error(`The ${name} is not an object`);
  return (file as Record<string, unknown>)[key];
}

function isVersion(value: unknown): value is string {
  return typeof value === "string" && semver.valid(value) === value;
}

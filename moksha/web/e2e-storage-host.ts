import { writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { extensionScript } from "./firefox-extension";

const outputDirectory = process.argv[2];
if (outputDirectory === undefined)
  throw new Error("Usage: tsx e2e-storage-host.ts <output-directory>");
const webRoot = path.dirname(fileURLToPath(import.meta.url));

await build({
  configFile: false,
  root: webRoot,
  publicDir: false,
  logLevel: "warn",
  build: {
    outDir: path.resolve(outputDirectory),
    emptyOutDir: false,
    minify: false,
    lib: {
      entry: path.resolve(webRoot, "src/background/extensionStorage.ts"),
      formats: ["es"],
      fileName: () => "extension-storage.js",
    },
  },
});

writeFileSync(
  path.resolve(outputDirectory, "extension-worker.js"),
  await extensionScript("firefox/extension-worker.ts"),
);

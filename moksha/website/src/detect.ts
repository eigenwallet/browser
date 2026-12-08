import { go } from "./wizard.js";

const root = document.documentElement;
const dialog = required(document.getElementById("install"), "the page has no #install dialog");
const opener = required(document.querySelector("[data-install-label] span"), "the page has no [data-install-label] control with a <span> label");
const note = required(document.getElementById("installed-version"), "the page has no #installed-version");
const offered = required(dialog.dataset.version, "#install has no data-version");

function required<T>(value: T | null | undefined, missing: string): T {
  if (value === null || value === undefined) throw new Error(`detect.js: ${missing}`);
  return value;
}

function parts(version: string, what: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`detect.js: ${what} is "${version}", not X.Y.Z`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isOlder(a: [number, number, number], b: [number, number, number]): boolean {
  for (const index of [0, 1, 2] as const) {
    if (a[index] !== b[index]) return a[index] < b[index];
  }
  return false;
}

function check(): void {
  if (root.getAttribute("data-eigenwallet-extension-network") !== "mainnet") return;
  const installed = required(root.getAttribute("data-eigenwallet-extension"), "the extension marked the page with its network, but not with its version");
  if (isOlder(parts(installed, "the version of the installed extension"), parts(offered, "the version of this site"))) {
    dialog.dataset.installed = "outdated";
    opener.textContent = `Update to ${offered}`;
    note.textContent = `Version ${installed} is installed.`;
    note.hidden = false;
    go("start");
    return;
  }
  dialog.dataset.installed = "current";
  opener.textContent = "Installed";
  note.hidden = true;
  go("installed");
}

const watcher = new MutationObserver(check);
watcher.observe(root, { attributes: true, attributeFilter: ["data-eigenwallet-extension", "data-eigenwallet-extension-network"] });
check();

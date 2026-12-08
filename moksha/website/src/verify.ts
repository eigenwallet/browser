import { verifyRelease } from "./signature.js";

const KEY_URL = "https://raw.githubusercontent.com/eigenwallet/core/master/utils/gpg_keys/binarybaron.asc";
const KEEP_VERIFYING_MS = 2000;

async function get(url: string): Promise<Response> {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

async function download(url: string, onProgress: (part: number) => void): Promise<Uint8Array> {
  const response = await get(url);
  const total = Number(response.headers.get("Content-Length"));
  if (!Number.isSafeInteger(total) || total <= 0) throw new Error(`${url}: the server sent no file size`);
  if (!response.body) throw new Error(`${url}: the response has no body`);
  const file = new Uint8Array(total);
  const reader = response.body.getReader();
  let done = 0;
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    if (done + chunk.value.length > total) throw new Error(`${url}: the file is larger than the server said`);
    file.set(chunk.value, done);
    done += chunk.value.length;
    onProgress(done / total);
  }
  if (done !== total) throw new Error(`${url}: the download stopped early`);
  return file;
}

function required<T>(value: T | null | undefined, missing: string): T {
  if (value === null || value === undefined) throw new Error(`verify.js: ${missing}`);
  return value;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const button = required(document.getElementById("verify"), "the page has no #verify");
const label = required(button.querySelector("span"), "#verify has no <span> label");
const status = required(document.getElementById("verify-status"), "the page has no #verify-status");
const idleLabel = required(button.dataset.verifiedLabel, "#verify has no data-verified-label");
const url = required(button.getAttribute("href"), "#verify has no href");
let busy = false;
label.textContent = idleLabel;

function show(state: string, text: string, progress = 0): void {
  button.dataset.state = state;
  button.style.setProperty("--progress", `${progress * 100}%`);
  label.textContent = text;
}

button.addEventListener("click", async (event) => {
  event.preventDefault();
  if (busy) return;
  busy = true;
  status.textContent = "";
  try {
    show("busy", "Downloading 0 %");
    const file = await download(url, (part) => show("busy", `Downloading ${Math.floor(part * 100)} %`, part));
    show("verifying", "Checking signature", 1);
    const [openpgp, signature, key] = await Promise.all([
      import("./vendor/openpgp.min.mjs"),
      get(`${url}.asc`).then((r) => r.text()),
      get(KEY_URL).then((r) => r.text()),
      new Promise<void>((resolve) => setTimeout(resolve, KEEP_VERIFYING_MS)),
    ]);
    await verifyRelease(openpgp, file, signature, key);
  } catch (error) {
    show("idle", idleLabel);
    status.textContent = `Signature not checked, not installed. ${describe(error)}`;
    busy = false;
    return;
  }
  show("good", "Signature good. Installing");
  busy = false;
  location.assign(url);
});

const dialog = required(document.getElementById("install"), "the page has no #install dialog");
for (const opener of document.querySelectorAll("a[data-install]")) {
  const openerLabel = opener.querySelector("span");
  if (openerLabel) openerLabel.textContent = idleLabel;
  opener.addEventListener("click", (event) => {
    event.preventDefault();
    dialog.showPopover();
    if (document.documentElement.getAttribute("data-eigenwallet-extension-network") === "mainnet") return;
    button.click();
  });
}

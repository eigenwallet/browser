import { go } from "./wizard.js";

const root = document.documentElement;
const opener = installButtonLabel();

function installButtonLabel(): Element {
  const label = document.querySelector("[data-install-label] span");
  if (!label) throw new Error("detect.js: the page has no [data-install-label] control with a <span> label");
  return label;
}

function check(): void {
  if (root.getAttribute("data-eigenwallet-extension-network") !== "mainnet") return;
  watcher.disconnect();
  opener.textContent = "Installed";
  go("installed");
}

const watcher = new MutationObserver(check);
watcher.observe(root, { attributes: true, attributeFilter: ["data-eigenwallet-extension-network"] });
check();

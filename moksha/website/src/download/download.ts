declare global {
  interface Navigator {
    readonly userAgentData?: {
      readonly platform: string;
      getHighEntropyValues(hints: readonly string[]): Promise<{ readonly architecture?: string }>;
    };
  }
}

type Os = "windows" | "macos" | "linux";
type Arch = "arm64" | "x86_64";

const os = detectOs();
const arch = os === "unknown" ? "unknown" : await detectArch(os);
const rows = [...document.querySelectorAll("tr[data-os]")].filter((row) => row instanceof HTMLTableRowElement).filter((row) => row.dataset.os === os);
const row =
  (os === "linux" && rows.find((r) => r.dataset.kind === "flatpak")) ||
  rows.find((r) => r.dataset.arch === arch) ||
  rows.find((r) => r.dataset.arch === "x86_64");
if (row) {
  const cell = row.cells.item(0);
  if (!cell) throw new Error(`download.js: the row of ${row.dataset.kind} has no cell`);
  row.classList.add("recommended");
  const badge = document.createElement("span");
  badge.className = "badge";
  badge.textContent = "Recommended";
  cell.append(badge);
}

function detectOs(): Os | "unknown" {
  const platform = (navigator.userAgentData?.platform || navigator.platform || "").toLowerCase();
  const agent = navigator.userAgent.toLowerCase();
  if (/iphone|ipad|ipod|android/.test(agent)) return "unknown";
  if (platform.includes("win") || agent.includes("windows")) return "windows";
  if (platform.includes("mac") || agent.includes("mac os")) return "macos";
  if (platform.includes("linux") || agent.includes("linux")) return "linux";
  return "unknown";
}

async function detectArch(os: Os): Promise<Arch> {
  const hints = await navigator.userAgentData?.getHighEntropyValues(["architecture"]).catch(() => null);
  if (hints?.architecture === "arm") return "arm64";
  if (hints?.architecture === "x86") return "x86_64";
  if (/arm64|aarch64/i.test(navigator.userAgent)) return "arm64";
  if (os !== "macos") return "x86_64";
  const gpu = gpuName();
  if (/intel|amd|radeon|nvidia/i.test(gpu)) return "x86_64";
  return "arm64";
}

function gpuName(): string {
  try {
    const gl = document.createElement("canvas").getContext("webgl");
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    return gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
  } catch {
    return "";
  }
}

export {};

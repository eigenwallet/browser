import { escapeHtml } from "./html.ts";

const REPO = "https://github.com/eigenwallet/core";
const DOWNLOAD_PREFIX = `${REPO}/releases/download/`;

export type Os = "linux" | "windows" | "macos";
type Arch = "x86_64" | "arm64";

interface Kind {
  readonly os: Os;
  readonly kind: string;
  readonly label: string;
}

export interface Download extends Kind {
  readonly arch: Arch;
  readonly name: string;
  readonly url: string;
  readonly size: number;
  readonly signatureUrl: string;
}

export interface Release {
  readonly version: string;
  readonly tag: string;
  readonly date: string;
  readonly url: string;
  readonly downloads: readonly Download[];
}

type Asset = Readonly<Record<string, unknown>> & { readonly name: string };

const KINDS: ReadonlyMap<string, Kind> = new Map([
  [".dmg", { os: "macos", kind: "dmg", label: "DMG" }],
  [".AppImage", { os: "linux", kind: "appimage", label: "AppImage" }],
  [".deb", { os: "linux", kind: "deb", label: "Debian" }],
  [".rpm", { os: "linux", kind: "rpm", label: "RPM" }],
  ["-setup.exe", { os: "windows", kind: "exe", label: "Installer" }],
  [".msi", { os: "windows", kind: "msi", label: "MSI" }],
]);
const ARCHS: ReadonlyMap<string, Arch> = new Map([
  ["x64", "x86_64"],
  ["amd64", "x86_64"],
  ["x86_64", "x86_64"],
  ["aarch64", "arm64"],
  ["arm64", "arm64"],
]);
const OSES: readonly { readonly os: Os; readonly name: string }[] = [
  { os: "linux", name: "Linux" },
  { os: "windows", name: "Windows" },
  { os: "macos", name: "macOS" },
];

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readRelease(json: string): Release {
  const release: unknown = JSON.parse(json);
  if (!isRecord(release)) throw new Error(`the release is not a JSON object`);
  const tag = release["tag_name"];
  const version = typeof tag === "string" ? /^v?(\d+\.\d+\.\d+)$/.exec(tag)?.[1] : undefined;
  if (typeof tag !== "string" || version === undefined) throw new Error(`the release has no version: tag_name is ${JSON.stringify(tag)}, not X.Y.Z`);
  if (release["draft"] !== false || release["prerelease"] !== false) throw new Error(`release ${tag} is a draft or a pre-release`);
  const published = release["published_at"];
  if (typeof published !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(published) || Number.isNaN(Date.parse(published))) {
    throw new Error(`release ${tag} has no date: published_at is ${JSON.stringify(published)}`);
  }
  const url = `${REPO}/releases/tag/${encodeURIComponent(tag)}`;
  if (release["html_url"] !== url) throw new Error(`release ${tag}: html_url is ${JSON.stringify(release["html_url"])}, not ${url}`);
  const list = release["assets"];
  if (!Array.isArray(list)) throw new Error(`release ${tag} has no assets`);
  const all = list.map((asset: unknown, index): Asset => {
    if (!isRecord(asset) || typeof asset["name"] !== "string") throw new Error(`release ${tag}: asset ${index} has no name`);
    return { ...asset, name: asset["name"] };
  });

  const assets = new Map(all.map((asset) => [asset.name, asset]));
  const downloads: Download[] = [];
  for (const asset of all) {
    const name = asset.name;
    if (!/^eigenwallet_\d/.test(name) || name.endsWith(".asc") || name.endsWith(".sig")) continue;
    const match = /^eigenwallet_(\d+\.\d+\.\d+)_([a-z0-9_]+?)(-setup\.exe|\.[A-Za-z]+)$/.exec(name);
    const [, assetVersion, archName, end] = match ?? [];
    const kind = end === undefined ? undefined : KINDS.get(end);
    const arch = archName === undefined ? undefined : ARCHS.get(archName);
    if (!kind || !arch || assetVersion === undefined) throw new Error(`release ${tag}: ${name} is not a known installer. Add its kind to KINDS in lib/release.ts`);
    if (assetVersion !== version) throw new Error(`release ${tag}: ${name} has version ${assetVersion}, not ${version}`);
    const signature = assets.get(`${name}.asc`);
    if (!signature) throw new Error(`release ${tag}: ${name} has no signature ${name}.asc`);
    const file = checkAsset(asset, tag);
    downloads.push({
      ...kind,
      arch,
      name,
      url: file.url,
      size: file.size,
      signatureUrl: checkAsset(signature, tag).url,
    });
  }
  return { version, tag, date: published.slice(0, 10), url, downloads };
}

function checkAsset(asset: Asset, tag: string): { readonly url: string; readonly size: number } {
  const url = asset["browser_download_url"];
  if (typeof url !== "string" || !url.startsWith(DOWNLOAD_PREFIX)) {
    throw new Error(`release ${tag}: ${asset.name} has the URL ${JSON.stringify(url)}, which is not an https URL under ${DOWNLOAD_PREFIX}`);
  }
  const expected = `${DOWNLOAD_PREFIX}${encodeURIComponent(tag)}/${encodeURIComponent(asset.name)}`;
  if (url !== expected) throw new Error(`release ${tag}: ${asset.name} has the URL ${url}, not ${expected}`);
  if (asset["state"] !== "uploaded") throw new Error(`release ${tag}: ${asset.name} is not uploaded (state ${JSON.stringify(asset["state"])})`);
  const size = asset["size"];
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) throw new Error(`release ${tag}: ${asset.name} has no size`);
  return { url, size };
}

export function downloadRows(release: Release): string {
  return OSES.map(({ os, name }) => {
    const rows = release.downloads.filter((download) => download.os === os).map(downloadRow);
    if (rows.length === 0) {
      rows.push(`            <tr><td colspan="4" class="note">No installer listed yet. <a href="${escapeHtml(release.url)}">Check the GitHub release</a>.</td></tr>`);
    }
    if (os === "linux") rows.push(FLATPAK_ROW, AUR_ROW);
    return `<tbody>
            <tr class="os"><th colspan="4" scope="rowgroup"><svg class="ic" aria-hidden="true"><use href="#os-${os}"/></svg>${name}</th></tr>
${rows.join("\n")}
          </tbody>`;
  }).join("\n          ");
}

function downloadRow(download: Download): string {
  return `            <tr data-os="${download.os}" data-arch="${download.arch}" data-kind="${download.kind}">
              <td><span class="arch">${archLabel(download)}</span><span class="kind">${escapeHtml(download.label)}</span></td>
              <td><a class="file" href="${escapeHtml(download.url)}"><svg class="ic" aria-hidden="true"><use href="#download"/></svg><code>${escapeHtml(download.name)}</code></a></td>
              <td><a class="sig" href="${escapeHtml(download.signatureUrl)}">.asc</a></td>
              <td class="size">${formatSize(download.size)}</td>
            </tr>`;
}

const FLATPAK_ROW = `            <tr data-os="linux" data-arch="x86_64" data-kind="flatpak">
              <td><span class="arch">x86_64</span><span class="kind">Flatpak</span></td>
              <td colspan="3"><a href="#flatpak">Instructions</a></td>
            </tr>`;
const AUR_ROW = `            <tr data-os="linux" data-arch="x86_64" data-kind="aur">
              <td><span class="arch">x86_64</span><span class="kind">AUR</span></td>
              <td colspan="3"><a href="https://aur.archlinux.org/packages/eigenwallet-bin"><code>eigenwallet-bin</code></a> <span class="note">unofficial, community maintained</span></td>
            </tr>`;

function archLabel({ os, arch }: Download): string {
  if (os === "macos") return arch === "arm64" ? "Apple Silicon" : "Intel";
  return arch === "arm64" ? "ARM64" : "x86_64";
}

const UNITS = ["B", "KB", "MB", "GB"] as const;

export function formatSize(bytes: number): string {
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < UNITS.length - 1) {
    size /= 1024;
    unit++;
  }
  const name = UNITS[unit];
  if (name === undefined) throw new Error(`formatSize: no unit ${unit}`);
  return `${Math.round(size)} ${name}`;
}

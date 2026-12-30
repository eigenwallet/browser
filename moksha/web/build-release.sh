#!/usr/bin/env sh
set -eu

root="$(cd "$(dirname "$0")/../.." && pwd)"
node -e '
  if (!/^[0-9a-f]{40}$/.test(process.env.VITE_GIT_COMMIT))
    throw new Error("VITE_GIT_COMMIT must be the full source Git commit hash");
'
node -e '
  if (!process.env.VITE_SITE_URL)
    throw new Error("VITE_SITE_URL is required to link the extension to its swap site");
  const site = new URL(process.env.VITE_SITE_URL);
  if (!["http:", "https:"].includes(site.protocol) || site.username || site.password || site.search || site.hash)
    throw new Error("VITE_SITE_URL must be an HTTP(S) page URL without credentials, query or fragment");
'
case "${MOKSHA_ALLOW_UNSIGNED_EXTENSION-0}" in
  0|1) ;;
  *) echo "MOKSHA_ALLOW_UNSIGNED_EXTENSION must be 0 or 1" >&2; exit 1 ;;
esac
case "${MOKSHA_CHROME-0}" in
  0|1) ;;
  *) echo "MOKSHA_CHROME must be 0 or 1" >&2; exit 1 ;;
esac
suffix=
[ "${VITE_NETWORK:-}" = mainnet ] && suffix=-mainnet
if [ "${MOKSHA_E2E:-}" = 1 ]; then
  [ -z "$suffix" ] || { echo "build-release.sh: MOKSHA_E2E=1 is a testnet build" >&2; exit 1; }
  suffix=-e2e
fi
out="$root/target"
if [ "$suffix" = -e2e ]; then
  [ -n "${MOKSHA_E2E_BUILD_DIR:-}" ] || { echo "build-release.sh: MOKSHA_E2E=1 needs MOKSHA_E2E_BUILD_DIR" >&2; exit 1; }
  out="$MOKSHA_E2E_BUILD_DIR"
elif [ -n "${MOKSHA_E2E_BUILD_DIR:-}" ]; then
  echo "build-release.sh: MOKSHA_E2E_BUILD_DIR is only for MOKSHA_E2E=1" >&2
  exit 1
fi
www="www$suffix"
site="$out/moksha-site$suffix"
wasm="$root/moksha/engine/$www/moksha_engine_bg.wasm"
test -f "$wasm" || { echo "build-release.sh: $wasm is missing; run wasm-bindgen first" >&2; exit 1; }

sync_var=VITE_TESTNET_SYNC_SERVER_URLS
[ "$suffix" = -mainnet ] && sync_var=VITE_MAINNET_SYNC_SERVER_URLS
eval "sync_urls=\${$sync_var:-}"
[ -n "$(printf '%s' "$sync_urls" | tr -d '[:space:]')" ] || {
  echo "build-release.sh: $sync_var is not set; the page needs the sync-server URLs (newline-separated, https://) at build time" >&2
  exit 1
}

cd "$root"
npx eslint moksha/web/src moksha/web/package-wasm.ts moksha/web/extension-settings.ts moksha/web/firefox-extension.ts moksha/web/chrome-extension.ts moksha/web/firefox moksha/web/chrome moksha/web/site moksha/web/public src-gui-shared/src

yarn workspace moksha-web package-wasm "$wasm" "$site"

cd "$root/moksha/web"
MOKSHA_BUILD_TARGET=website VITE_ENGINE_WASM_HASH="$(sha256sum "$wasm" | cut -c1-16)" yarn build

MOKSHA_BUILD_TARGET=firefox VITE_ENGINE_WASM_HASH="$(sha256sum "$wasm" | cut -c1-16)" yarn build
if [ "${MOKSHA_CHROME-0}" = 1 ]; then
  MOKSHA_BUILD_TARGET=chrome VITE_ENGINE_WASM_HASH="$(sha256sum "$wasm" | cut -c1-16)" yarn build
  chrome_packages="$out/moksha-extension-packages$suffix"
  mkdir -p "$chrome_packages"
  find "$chrome_packages" -maxdepth 1 -type f \( -name 'moksha-chrome-*.zip' -o -name 'moksha-chrome-*.zip.sha256' \) -delete
  python3 "$root/moksha/web/package-chrome.py" "$out/moksha-chrome$suffix" "$chrome_packages"
fi
extension_dir="$out/moksha-firefox$suffix"
packages="$out/moksha-extension-packages$suffix"
mkdir -p "$packages"
find "$site" -maxdepth 1 -type f \( -name '*.xpi' -o -name '*.xpi.sha256' \) -delete
python3 "$root/moksha/web/package-firefox.py" "$extension_dir" "$packages"
if [ "${MOKSHA_ALLOW_UNSIGNED_EXTENSION-0}" = 1 ]; then
  version="$(node -p 'require("./package.json").version')"
  network=testnet
  [ "$suffix" = -mainnet ] && network=mainnet
  cp "$packages/moksha-$network-$version-unsigned.xpi" "$site/"
  cp "$packages/moksha-$network-$version-unsigned.xpi.sha256" "$site/"
fi

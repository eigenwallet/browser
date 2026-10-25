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
www=www
[ "${VITE_NETWORK:-}" = mainnet ] && www=www-mainnet
site="$root/target/moksha-site"
[ "$www" = www ] || site="$site-mainnet"
wasm="$root/moksha/engine/$www/moksha_engine_bg.wasm"
test -f "$wasm" || { echo "build-release.sh: $wasm is missing; run wasm-bindgen first" >&2; exit 1; }

sync_var=VITE_TESTNET_SYNC_SERVER_URLS
[ "$www" = www ] || sync_var=VITE_MAINNET_SYNC_SERVER_URLS
eval "sync_urls=\${$sync_var:-}"
[ -n "$(printf '%s' "$sync_urls" | tr -d '[:space:]')" ] || {
  echo "build-release.sh: $sync_var is not set; the page needs the sync-server URLs (newline-separated, https://) at build time" >&2
  exit 1
}

cd "$root"
npx eslint moksha/web/src moksha/web/package-wasm.ts moksha/web/extension-settings.ts moksha/web/firefox-extension.ts moksha/web/firefox moksha/web/public src-gui-shared/src

yarn workspace moksha-web package-wasm "$wasm" "$site"

cd "$root/moksha/web"
MOKSHA_BUILD_TARGET=website VITE_ENGINE_WASM_HASH="$(sha256sum "$wasm" | cut -c1-16)" yarn build

MOKSHA_BUILD_TARGET=firefox VITE_ENGINE_WASM_HASH="$(sha256sum "$wasm" | cut -c1-16)" yarn build
extension_dir="$root/target/moksha-firefox"
[ "$www" = www ] || extension_dir="$extension_dir-mainnet"
packages="$root/target/moksha-extension-packages"
[ "$www" = www ] || packages="$packages-mainnet"
mkdir -p "$packages"
find "$site" -maxdepth 1 -type f \( -name '*.xpi' -o -name '*.xpi.sha256' \) -delete
python3 "$root/moksha/web/package-firefox.py" "$extension_dir" "$packages"
if [ "${MOKSHA_ALLOW_UNSIGNED_EXTENSION-0}" = 1 ]; then
  version="$(node -p 'require("./package.json").version')"
  network=testnet
  [ "$www" = www ] || network=mainnet
  cp "$packages/moksha-$network-$version-unsigned.xpi" "$site/"
  cp "$packages/moksha-$network-$version-unsigned.xpi.sha256" "$site/"
fi

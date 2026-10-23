#!/usr/bin/env sh
set -eu

root="$(cd "$(dirname "$0")/../.." && pwd)"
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
npx eslint moksha/web/src moksha/web/package-wasm.ts moksha/web/firefox-extension.ts moksha/web/firefox moksha/web/public src-gui-shared/src

yarn workspace moksha-web package-wasm "$wasm" "$site"

cd "$root/moksha/web"
MOKSHA_BUILD_TARGET=website VITE_ENGINE_WASM_HASH="$(sha256sum "$wasm" | cut -c1-16)" yarn build

MOKSHA_BUILD_TARGET=firefox VITE_ENGINE_WASM_HASH="$(sha256sum "$wasm" | cut -c1-16)" yarn build
extension_dir="$root/target/moksha-firefox"
[ "$www" = www ] || extension_dir="$extension_dir-mainnet"
python3 "$root/moksha/web/package-firefox.py" "$extension_dir" "$site"

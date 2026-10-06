#!/usr/bin/env sh
set -eu

root="$(cd "$(dirname "$0")/../.." && pwd)"
www=www
[ "${VITE_NETWORK:-}" = mainnet ] && www=www-mainnet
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
npx eslint moksha/web/src moksha/web/package-wasm.ts src-gui-shared/src

yarn workspace moksha-web package-wasm "$wasm"

cd "$root/moksha/web"
VITE_ENGINE_WASM_HASH="$(sha256sum "$wasm" | cut -c1-16)" yarn build

[ "$www" = www ] || cp "$root/moksha/engine/www/worker.js" "$root/moksha/engine/$www/worker.js"

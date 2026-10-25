#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
commit="$(git -C "$repo_root" rev-parse HEAD)"
: "${VITE_SITE_URL:?Set VITE_SITE_URL to the swap site URL}"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT

build() {
    local output="$1"

    docker buildx build \
        --no-cache \
        --progress plain \
        --file "$repo_root/Dockerfile.wasm" \
        --target artifact \
        --build-arg "VITE_GIT_COMMIT=$commit" \
        --build-arg VITE_SITE_URL \
        --build-arg VITE_NETWORK \
        --build-arg VITE_MAINNET_SYNC_SERVER_URLS \
        --build-arg VITE_TESTNET_SYNC_SERVER_URLS \
        --output "type=local,dest=$output" \
        "$repo_root"
}

manifest() {
    local output="$1"

    (
        cd "$output"
        find www packages -type f -print0 \
            | LC_ALL=C sort -z \
            | xargs -0 sha256sum
    )
}

build "$scratch/first"
build "$scratch/second"
manifest "$scratch/first" > "$scratch/first.sha256"
manifest "$scratch/second" > "$scratch/second.sha256"

diff --unified "$scratch/first.sha256" "$scratch/second.sha256"
cat "$scratch/first.sha256"

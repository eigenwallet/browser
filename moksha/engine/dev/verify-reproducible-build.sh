#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT

build() {
    local output="$1"

    docker buildx build \
        --no-cache \
        --progress plain \
        --file "$repo_root/Dockerfile.wasm" \
        --target artifact \
        --output "type=local,dest=$output" \
        "$repo_root"
}

manifest() {
    local output="$1"

    (
        cd "$output"
        find www -type f -print0 \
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

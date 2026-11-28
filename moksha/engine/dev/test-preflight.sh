#!/usr/bin/env bash

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
moksha_dir="$(cd "$script_dir/../.." && pwd)"

if [[ ! -d "$(rustc --print target-libdir --target wasm32-unknown-unknown)" ]]; then
    echo "missing Rust target: use the Nix dev shell or install wasm32-unknown-unknown" >&2
    exit 1
fi

if ! command -v wasm-bindgen-test-runner >/dev/null; then
    echo "missing wasm-bindgen-test-runner; install the wasm-bindgen-cli version of moksha/engine/Cargo.lock" >&2
    exit 1
fi
installed_runner="$(wasm-bindgen-test-runner --version | awk '{print $2}')"

for crate in engine bitcoin-wallet esplora-balancer monero-balancer monero-wallet p2p protocol store swap-db sync; do
    lockfile="$moksha_dir/$crate/Cargo.lock"
    locked_runner="$({
        awk '
            $0 == "name = \"wasm-bindgen\"" { package = 1; next }
            package && /^version = / {
                gsub(/\"/, "", $3)
                print $3
                exit
            }
        ' "$lockfile"
    })"
    if [[ -z "$locked_runner" ]]; then
        echo "could not read the locked wasm-bindgen version from $lockfile" >&2
        exit 1
    fi
    if [[ "$installed_runner" != "$locked_runner" ]]; then
        echo "wasm-bindgen-test-runner $installed_runner does not match $lockfile, which locks $locked_runner; install wasm-bindgen-cli --version $locked_runner --locked" >&2
        exit 1
    fi
done

if ! command -v docker >/dev/null; then
    echo "missing docker, which runs the Firefox the tests run in" >&2
    exit 1
fi
if ! docker info >/dev/null 2>&1; then
    echo "docker is installed, but its daemon does not answer" >&2
    exit 1
fi
if ! command -v curl >/dev/null; then
    echo "missing curl, which starts and probes the native browser fixture and geckodriver" >&2
    exit 1
fi
if ! command -v python3 >/dev/null; then
    echo "missing python3, which picks a free port for geckodriver and writes the report" >&2
    exit 1
fi

echo "Moksha test preflight passed (Firefox ESR in Docker, wasm-bindgen $installed_runner)"

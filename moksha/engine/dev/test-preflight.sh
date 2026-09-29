#!/usr/bin/env bash

set -euo pipefail

mode="${1:-}"
if [[ "$mode" != "node" && "$mode" != "browser" ]]; then
    echo "usage: $0 node|browser" >&2
    exit 2
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
engine_dir="$(cd "$script_dir/.." && pwd)"
lockfile="$engine_dir/Cargo.lock"

if [[ ! -d "$(rustc --print target-libdir --target wasm32-unknown-unknown)" ]]; then
    echo "missing Rust target: use the Nix dev shell or install wasm32-unknown-unknown" >&2
    exit 1
fi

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

if ! command -v wasm-bindgen-test-runner >/dev/null; then
    echo "missing wasm-bindgen-test-runner $locked_runner; install wasm-bindgen-cli --version $locked_runner --locked" >&2
    exit 1
fi
installed_runner="$(wasm-bindgen-test-runner --version | awk '{print $2}')"
if [[ "$installed_runner" != "$locked_runner" ]]; then
    echo "wasm-bindgen-test-runner $installed_runner does not match Cargo.lock $locked_runner" >&2
    exit 1
fi

if ! command -v node >/dev/null; then
    echo "missing Node.js; Moksha tests require Node 20 or newer" >&2
    exit 1
fi
node_version="$(node --version)"
node_major="${node_version#v}"
node_major="${node_major%%.*}"
if (( node_major < 20 )); then
    echo "Node.js $node_version is unsupported; Moksha tests require Node 20 or newer" >&2
    exit 1
fi

if [[ "$mode" == "node" ]]; then
    echo "Moksha Node preflight passed (Node ${node_version#v}, wasm-bindgen $installed_runner)"
    exit 0
fi

if [[ -z "${CHROMEDRIVER:-}" ]]; then
    echo "CHROMEDRIVER is not set" >&2
    exit 1
fi
if [[ ! -x "$CHROMEDRIVER" ]]; then
    echo "CHROMEDRIVER is not executable: $CHROMEDRIVER" >&2
    exit 1
fi
if ! command -v chrome >/dev/null; then
    echo "missing a 'chrome' executable on PATH" >&2
    exit 1
fi
if ! command -v curl >/dev/null; then
    echo "missing curl, which starts and probes the native browser fixture" >&2
    exit 1
fi

chrome_version="$(chrome --version | grep -oE '[0-9]+(\.[0-9]+){3}' | head -n1)"
driver_version="$("$CHROMEDRIVER" --version | grep -oE '[0-9]+(\.[0-9]+){3}' | head -n1)"
if [[ -z "$chrome_version" || -z "$driver_version" ]]; then
    echo "could not determine Chrome and ChromeDriver versions" >&2
    exit 1
fi
if [[ "$chrome_version" != "$driver_version" ]]; then
    echo "Chrome $chrome_version does not match ChromeDriver $driver_version" >&2
    exit 1
fi

echo "Moksha browser preflight passed (Chrome $chrome_version, wasm-bindgen $installed_runner)"

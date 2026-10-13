# Show help for each of the justfile recipes
help:
	@just --list

# Build Monero C++ Codebase (currently disabled)
# build_monero_cpp:
#	just update_submodules
#	cd monero-sys/monero && make -j8 release

# Clean the Monero C++ Codebase and build cache
clean:
	cargo clean
	cd monero-sys && rm -rf monero monero_c
	just update_submodules

# Builds the Rust bindings for Monero
monero_sys:
	just update_submodules
	cd monero-sys && cargo build

undo-monero-changes:
   cd monero-sys/monero && git restore .

# Test the FFI bindings using various sanitizers, that can detect memory safety issues.
test-ffi: test-ffi-address

# Tests the FFI bindings using AddressSanitizer (https://doc.rust-lang.org/beta/unstable-book/compiler-flags/sanitizer.html#addresssanitizer). Can detect memory safety issues like use-after-free, double-free, leaks, etc.
test-ffi-address:
	cd monero-sys && RUSTFLAGS=-Zsanitizer=address cargo +nightly nextest run -Zbuild-std --target=`rustc --version --verbose | grep "host:" | cut -d' ' -f2`

# Start the Tauri app
tauri:
	cd src-tauri && RUST_BACKTRACE=1 cargo tauri dev --no-watch -- -vv -- --testnet

tauri-mainnet:
	cd src-tauri && RUST_BACKTRACE=1 cargo tauri dev --no-watch -- -vv

gui_install:
	yarn install

# Start the GUI Dev Server
web: gui_install bindings
	cd src-gui && yarn dev

moksha-engine:
	cd moksha/engine && env -u CC -u CXX cargo build --release --target wasm32-unknown-unknown
	cd moksha/engine && wasm-bindgen --keep-debug --target web --no-typescript --out-dir www \
		../../target/wasm32-unknown-unknown/release/moksha_engine.wasm
	VITE_MAINNET_SYNC_SERVER_URLS="$MOKSHA_MAINNET_SYNC_SERVER_URLS" \
		VITE_TESTNET_SYNC_SERVER_URLS="$MOKSHA_TESTNET_SYNC_SERVER_URLS" \
		moksha/web/build-release.sh

moksha-test-preflight host="node":
	moksha/engine/dev/test-preflight.sh {{ host }}

[private]
_moksha-engine-test-build:
	cd moksha/engine && env -u CC -u CXX cargo test --locked --release --lib --no-run --target wasm32-unknown-unknown

[private]
_moksha-test-build: _moksha-engine-test-build
	cargo build --locked --package moksha-browser-test-fixture
	cd moksha/esplora-balancer && env -u CC -u CXX cargo test --locked --release --tests --no-run --target wasm32-unknown-unknown
	cd moksha/monero-balancer && env -u CC -u CXX cargo test --locked --release --tests --no-run --target wasm32-unknown-unknown

moksha-test-node: (moksha-test-preflight "node") _moksha-test-build
	#!/usr/bin/env bash
	set -euo pipefail
	SECONDS=0
	cd "{{ justfile_directory() }}/moksha/engine"
	env -u CC -u CXX cargo test --locked --release --lib --target wasm32-unknown-unknown -- --nocapture
	cd "{{ justfile_directory() }}/moksha/esplora-balancer"
	env -u CC -u CXX cargo test --locked --release --lib --target wasm32-unknown-unknown -- --nocapture
	cd "{{ justfile_directory() }}/moksha/monero-balancer"
	env -u CC -u CXX cargo test --locked --release --lib --target wasm32-unknown-unknown -- --nocapture
	elapsed=$SECONDS
	echo "Moksha Node test execution: ${elapsed}s (budget: <10s)"
	if (( elapsed >= 10 )); then
		echo "Moksha Node test execution exceeded its 10s warm-run budget" >&2
		exit 1
	fi

moksha-test-browser: (moksha-test-preflight "browser") _moksha-test-build
	#!/usr/bin/env bash
	set -euo pipefail
	fixture_url="http://127.0.0.1:57346/health"
	if curl --fail --silent "$fixture_url" >/dev/null 2>&1; then
		echo "a process is already serving the Moksha browser fixture port" >&2
		exit 1
	fi
	cd "{{ justfile_directory() }}"
	cargo run --locked --quiet --package moksha-browser-test-fixture &
	fixture_pid=$!
	cleanup() {
		kill "$fixture_pid" >/dev/null 2>&1 || true
		wait "$fixture_pid" >/dev/null 2>&1 || true
	}
	trap cleanup EXIT INT TERM
	for _ in {1..100}; do
		if curl --fail --silent "$fixture_url" >/dev/null 2>&1; then
			break
		fi
		if ! kill -0 "$fixture_pid" >/dev/null 2>&1; then
			echo "the Moksha browser fixture exited during startup" >&2
			exit 1
		fi
		sleep 0.1
	done
	curl --fail --silent "$fixture_url" >/dev/null
	SECONDS=0
	for test_target in \
		"engine --lib" \
		"esplora-balancer --test against_real_backends" \
		"monero-balancer --test against_real_daemons"; do
		read -r crate selector integration_test <<<"$test_target"
		if [[ "$selector" == "--lib" ]]; then
			target_args=(--lib)
		else
			target_args=(--test "$integration_test")
		fi
		cd "{{ justfile_directory() }}/moksha/$crate"
		env -u CC -u CXX \
			WASM_BINDGEN_TEST_WEBDRIVER_JSON="{{ justfile_directory() }}/moksha/engine/webdriver.json" \
			WASM_BINDGEN_TEST_NO_ORIGIN_ISOLATION=1 \
			WASM_BINDGEN_USE_DEDICATED_WORKER=1 \
			cargo test --locked --release "${target_args[@]}" --target wasm32-unknown-unknown -- \
			browser_tests --include-ignored --nocapture
	done
	elapsed=$SECONDS
	echo "Moksha Chrome test execution: ${elapsed}s (budget: <20s)"
	if (( elapsed >= 20 )); then
		echo "Moksha Chrome test execution exceeded its 20s warm-run budget" >&2
		exit 1
	fi

moksha-browser-check:
	#!/usr/bin/env bash
	set -euo pipefail
	for crate in engine esplora-balancer monero-balancer; do
		cd "{{ justfile_directory() }}/moksha/$crate"
		env -u CC -u CXX cargo check --locked --all-features --target wasm32-unknown-unknown
		env -u CC -u CXX cargo check --locked --tests --target wasm32-unknown-unknown
		env -u CC -u CXX cargo check --locked --all-targets --target wasm32-unknown-unknown
	done

moksha-mainnet:
	cd moksha/engine && env -u CC -u CXX cargo build --release --target wasm32-unknown-unknown
	cd moksha/engine && wasm-bindgen --keep-debug --target web --no-typescript --out-dir www-mainnet \
		../../target/wasm32-unknown-unknown/release/moksha_engine.wasm
	VITE_NETWORK=mainnet \
		VITE_MAINNET_SYNC_SERVER_URLS="$MOKSHA_MAINNET_SYNC_SERVER_URLS" \
		VITE_TESTNET_SYNC_SERVER_URLS="$MOKSHA_TESTNET_SYNC_SERVER_URLS" \
		moksha/web/build-release.sh

moksha-mainnet-serve: moksha-mainnet
	python3 moksha/engine/dev/serve.py 8093 moksha/engine/www-mainnet

moksha-engine-agent:
	cd moksha/engine && env -u CC -u CXX cargo build --release --target wasm32-unknown-unknown
	cd moksha/engine && wasm-bindgen --keep-debug --target web --no-typescript --out-dir www \
		../../target/wasm32-unknown-unknown/release/moksha_engine.wasm
	cd moksha/web && VITE_AGENT_BRIDGE=1 yarn build

moksha-engine-container output="target/moksha-engine-container":
	test ! -e "{{ output }}"
	docker buildx build --file Dockerfile.wasm --target artifact \
		--output "type=local,dest={{ output }}" .

moksha-engine-reproducible:
	moksha/engine/dev/verify-reproducible-build.sh

moksha-engine-serve: moksha-engine
	python3 -m http.server -d moksha/engine/www 8090 --bind 127.0.0.1

moksha-web-dev:
	cd moksha/engine && env -u CC -u CXX cargo build --release --target wasm32-unknown-unknown
	cd moksha/engine && wasm-bindgen --keep-debug --target web --no-typescript --out-dir www \
		../../target/wasm32-unknown-unknown/release/moksha_engine.wasm
	cd moksha/web && yarn dev

moksha-web-dev-mainnet:
	cd moksha/engine && env -u CC -u CXX cargo build --release --target wasm32-unknown-unknown
	cd moksha/engine && wasm-bindgen --keep-debug --target web --no-typescript --out-dir www-mainnet \
		../../target/wasm32-unknown-unknown/release/moksha_engine.wasm
	cp moksha/engine/www/worker.js moksha/engine/www-mainnet/worker.js
	cd moksha/web && VITE_NETWORK=mainnet yarn dev

gui:
	just web & just tauri

gui-mainnet:
	just web & just tauri-mainnet

# Build the GUI
gui_build:
        cd src-gui && yarn build

build-gui-windows:
    cargo tauri build --target x86_64-pc-windows-gnu -- -vv

# Run the Rust tests
tests:
        cargo nextest run

# List all available docker integration tests
list-docker-tests:
	@find swap/tests -maxdepth 1 -type f -name "*.rs" | xargs -n1 basename | sed 's/\.rs$//' | sort

# Run docker tests (e.g., "just docker_test happy_path_alice_developer_tip")
docker_test test_name:
	RUST_BACKTRACE=1 cargo test --package swap --test {{test_name}} -- --nocapture

docker_test_happy_path:
	just docker_test happy_path

docker_test_happy_path_with_developer_tip:
	just docker_test happy_path_alice_developer_tip

docker_test_refund_path:
	just docker_test alice_refunds_after_restart_bob_refunded

docker_test_happy_path_browser:
	just _moksha-engine-test-build
	just docker_test happy_path_browser

docker_test_happy_path_browser_without_p2p:
	just _moksha-engine-test-build
	just docker_test happy_path_browser_without_p2p

docker_test_refund_path_browser:
	just _moksha-engine-test-build
	just docker_test refund_browser

docker_test_happy_path_hermes_disabled_browser:
	just _moksha-engine-test-build
	just docker_test happy_path_hermes_disabled_browser

docker_test_happy_path_restart_alice_after_xmr_locked_browser:
	just _moksha-engine-test-build
	just docker_test happy_path_restart_alice_after_xmr_locked_browser

docker_test_swap_rejected_deposit_too_small_browser:
	just _moksha-engine-test-build
	just docker_test swap_rejected_deposit_too_small_browser

docker_test_denied_browser:
	just _moksha-engine-test-build
	just docker_test denied_browser

docker_test_concurrent_browser_swaps:
	just _moksha-engine-test-build
	just docker_test concurrent_browser_swaps

# Tests the Rust bindings for Monero
test_monero_sys:
        cd monero-sys && cargo nextest run

# Builds the ASB and Swap binaries
swap:
	cargo build -p swap-asb --bin asb && cd swap && cargo build --bin=swap

# Generate the ASB RPC auth keyfile
gen-rpc-auth:
	cargo run -p swap-orchestrator --bin orchestrator -- gen-rpc-auth

# Run the asb on testnet
asb-testnet:
	cargo run -p swap-asb --bin asb -- --testnet --trace start --rpc-bind-port 9944 --rpc-bind-host 0.0.0.0 --rpc-auth-file rpc-auth

# Launch the ASB controller REPL against a local testnet ASB instance
asb-testnet-controller:
	cargo run -p swap-controller --bin asb-controller -- --url http://127.0.0.1:9944

# Updates our submodules (currently only Monero C++ codebase)
update_submodules:
	cd monero-sys && git submodule update --init --recursive --force

# Run clippy checks
clippy:
	cargo clippy --workspace --all-targets --all-features -- -D warnings

# Generate the bindings for the Tauri API
bindings:
	cd src-gui && yarn run gen-bindings

# Format the code
fmt:
	dprint fmt

generate-sqlx-cache:
	./dev-scripts/regenerate_sqlx_cache.sh


alias eslint := check_gui_eslint
check_gui_eslint:
	npx eslint src-gui/src src-gui-shared/src moksha/web/src moksha/web/package-wasm.ts

alias tsc := check_gui_tsc

check_gui_tsc:
	cd src-gui && yarn run tsc --noEmit
	cd src-gui-shared && yarn run tsc --noEmit
	cd moksha/web && yarn run tsc --noEmit

check_gui_unused_code:
	cd src-gui && npx knip
	cd moksha/web && npx knip

test test_name:
    cargo test --test {{test_name}} -- --nocapture

# Run the checks for the GUI frontend
check_gui:
	just check_gui_eslint || true
	just check_gui_tsc

# Sometimes you have to prune the docker network to get the integration tests to work
docker-prune-network:
	docker network prune -f

# Install dependencies required for building monero-sys
prepare_mac_os_brew_dependencies:
	cd dev-scripts && chmod +x ./brew_dependencies_install.sh && ./brew_dependencies_install.sh

# Takes a crate (e.g monero-rpc-pool) and uses code2prompt to copy to clipboard
# E.g code2prompt . --exclude "*.lock" --exclude ".sqlx/*" --exclude "target"
code2prompt_single_crate crate:
	cd {{crate}} && code2prompt . --exclude "*.lock" --exclude ".sqlx/*" --exclude "target"

prepare-windows-build:
    cd dev-scripts && ./ubuntu_build_x86_86-w64-mingw32-gcc.sh

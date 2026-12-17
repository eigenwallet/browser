set working-directory := ".."

root := parent_directory(source_directory())
wasm_crates := "engine bitcoin-wallet esplora-balancer monero-balancer monero-wallet p2p protocol store swap-db sync"

[private]
default:
	@{{ just_executable() }} --justfile "{{ root }}/justfile" --list moksha::test

[private]
e2e-engine:
	cd moksha/engine && env -u CC -u CXX cargo build --release --target wasm32-unknown-unknown \
		--features regtest --target-dir ../../target/moksha-e2e-wasm
	cd moksha/engine && wasm-bindgen --keep-debug --target web --no-typescript --out-dir www-e2e \
		../../target/moksha-e2e-wasm/wasm32-unknown-unknown/release/moksha_engine.wasm

[doc("Swap through the real site and extension in Firefox; without a test, list them")]
e2e test_name="":
	#!/usr/bin/env bash
	set -euo pipefail
	cd "{{ root }}"
	if [[ -z "{{ test_name }}" ]]; then
		echo "just moksha test e2e <test>, where <test> is one of:"
		for f in moksha/e2e/tests/*.rs; do printf '  %s\n' "$(basename "$f" .rs)"; done
		exit 0
	fi
	[[ -f "moksha/e2e/tests/{{ test_name }}.rs" ]] || { echo "unknown test {{ test_name }}" >&2; exit 2; }
	just=("{{ just_executable() }}" --justfile "{{ root }}/justfile" --working-directory "{{ root }}")
	"${just[@]}" bindings
	"${just[@]}" moksha test e2e-engine
	RUST_BACKTRACE=1 cargo test --package moksha-e2e --test "{{ test_name }}" -- --nocapture

[private]
backends-wasm:
	#!/usr/bin/env bash
	set -euo pipefail
	cd "{{ root }}/moksha/e2e/wasm"
	if [[ -z "${CC_wasm32_unknown_unknown:-}" && -x /opt/homebrew/opt/llvm/bin/clang ]]; then
		export CC_wasm32_unknown_unknown=/opt/homebrew/opt/llvm/bin/clang
		export AR_wasm32_unknown_unknown=/opt/homebrew/opt/llvm/bin/llvm-ar
	fi
	env -u CC -u CXX cargo build --release --target wasm32-unknown-unknown \
		--target-dir ../../../target/moksha-e2e-backends-wasm
	wasm-bindgen --keep-debug --target web --no-typescript --out-dir pkg \
		../../../target/moksha-e2e-backends-wasm/wasm32-unknown-unknown/release/moksha_e2e_wasm.wasm
	cd "{{ root }}" && yarn workspace moksha-web e2e-storage-host "{{ root }}/moksha/e2e/wasm/pkg"

[doc("Run all backend balancer and storage E2E tests in Firefox (optional filter)")]
backends filter="": backends-wasm
	RUST_BACKTRACE=1 cargo test --package moksha-e2e --test backends {{ filter }} -- --nocapture

[doc("Run every test of the browser-only crates in Firefox")]
firefox:
	#!/usr/bin/env bash
	set -euo pipefail
	cd "{{ root }}"
	moksha/engine/dev/test-preflight.sh
	for crate in {{ wasm_crates }}; do
		(cd "{{ root }}/moksha/$crate" && env -u CC -u CXX cargo test --locked --release --lib --no-run --target wasm32-unknown-unknown)
	done
	firefox=""
	trap '[[ -n "$firefox" ]] && docker rm -f "$firefox" >/dev/null 2>&1 || true' EXIT INT TERM
	read -r firefox driver_url <<<"$(moksha/e2e/firefox/start moksha-test-firefox)"
	logs="{{ root }}/target/moksha-test"
	mkdir -p "$logs"
	reports=()
	SECONDS=0
	for crate in {{ wasm_crates }}; do
		(cd "{{ root }}/moksha/$crate" && \
			env -u CC -u CXX -u GECKODRIVER -u CHROMEDRIVER -u CHROMEDRIVER_REMOTE \
				GECKODRIVER_REMOTE="$driver_url" \
				WASM_BINDGEN_TEST_NO_ORIGIN_ISOLATION=1 \
				cargo test --locked --release --lib --target wasm32-unknown-unknown \
				>"$logs/$crate.log" 2>"$logs/$crate.cargo.log" || true)
		reports+=("$crate=$logs/$crate.log")
	done
	elapsed=$SECONDS
	status=0
	"{{ root }}/moksha/engine/dev/test-report" "${reports[@]}" || status=$?
	echo "Test execution: ${elapsed}s"
	exit "$status"

[doc("Run a swap docker test with moksha-engine as Bob, without UI; without a test, list them")]
e2e-headless test_name="":
	#!/usr/bin/env bash
	set -euo pipefail
	cd "{{ root }}"
	just=("{{ just_executable() }}" --justfile "{{ root }}/justfile" --working-directory "{{ root }}")
	tests="$("${just[@]}" moksha test _headless-tests)"
	if [[ -z "{{ test_name }}" ]]; then
		echo "just moksha test e2e-headless <test>, where <test> is one of:"
		for f in $tests; do printf '  %s\n' "$(basename "$f" .rs)"; done
		exit 0
	fi
	echo "$tests" | grep -qx "swap/tests/{{ test_name }}.rs" || { echo "unknown test {{ test_name }}" >&2; exit 2; }
	"${just[@]}" moksha test _engine-build
	SWAP_TEST_TAKER=moksha RUST_BACKTRACE=1 cargo test --package swap --test "{{ test_name }}" -- --nocapture

[private]
_headless-tests:
	@grep -l '^use harness::bob\b' swap/tests/*.rs | xargs grep -LE '\.(desktop|bob_swap_with_pool)\(' | sort

[private]
_engine-build:
	cd moksha/engine && env -u CC -u CXX cargo test --locked --release --lib --no-run --target wasm32-unknown-unknown

[doc("Remove leftover Docker test containers, networks, and volumes")]
prune:
	python3 "{{ root }}/moksha/engine/dev/test-prune" "{{ root }}"

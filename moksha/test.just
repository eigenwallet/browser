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

[doc("Run unit, backends, e2e or e2e-headless in Firefox and Chrome")]
[positional-arguments]
both suite *args:
	#!/usr/bin/env bash
	set -euo pipefail
	just=("{{ just_executable() }}" --justfile "{{ root }}/justfile" moksha test)
	status=0
	trap 'exit 130' INT
	trap 'exit 143' TERM
	for browser in firefox chrome; do
		echo "Running $1 in $browser"
		case "$1" in
			unit) "${just[@]}" "$browser" || status=$? ;;
			backends|e2e|e2e-headless)
				MOKSHA_TEST_BROWSER="$browser" "${just[@]}" "$@" || status=$? ;;
			*) echo "Expected unit, backends, e2e or e2e-headless" >&2; exit 2 ;;
		esac
	done
	exit "$status"

[private]
_ui-tests:
	@for f in moksha/e2e/tests/*.rs; do basename "$f" .rs; done

[doc("Swap through the real site and extension; without a test, list them")]
e2e test_name="":
	#!/usr/bin/env bash
	set -euo pipefail
	cd "{{ root }}"
	if [[ -z "{{ test_name }}" ]]; then
		echo "just moksha test e2e <test>, where <test> is one of:"
		"{{ just_executable() }}" --justfile "{{ root }}/justfile" moksha test _ui-tests | sed 's/^/  /'
		exit 0
	fi
	[[ -f "moksha/e2e/tests/{{ test_name }}.rs" ]] || { echo "unknown test {{ test_name }}" >&2; exit 2; }
	if [[ "{{ test_name }}" == engine_process_crash_mid_swap && "${MOKSHA_TEST_BROWSER:-firefox}" == firefox ]]; then
		echo "Skipping {{ test_name }} in Firefox (Chrome only)"
		exit 0
	fi
	just=("{{ just_executable() }}" --justfile "{{ root }}/justfile" --working-directory "{{ root }}")
	"${just[@]}" bindings
	"${just[@]}" moksha test e2e-engine
	RUST_BACKTRACE=1 cargo test --package moksha-e2e --test "{{ test_name }}" -- --nocapture

[doc("Swap through the real site and extension in Chrome; without a test, list them")]
e2e-chrome test_name="":
	MOKSHA_TEST_BROWSER=chrome {{ just_executable() }} --justfile "{{ root }}/justfile" moksha test e2e "{{ test_name }}"

[doc("Check the package of `just moksha chrome` in the Chrome of MOKSHA_CHROME_BINARY")]
chrome-smoke:
	yarn workspace moksha-web chrome-smoke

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

[doc("Run all backend balancer and storage E2E tests (optional filter)")]
backends filter="": backends-wasm
	RUST_BACKTRACE=1 cargo test --package moksha-e2e --test backends {{ filter }} -- --test-threads=1 --nocapture

[doc("Run the Wasm unit tests in Firefox")]
firefox: (_unit "firefox")

[doc("Run the Wasm unit tests in Chrome")]
chrome: (_unit "chrome")

[private]
_unit browser:
	#!/usr/bin/env bash
	set -euo pipefail
	cd "{{ root }}"
	moksha/engine/dev/test-preflight.sh {{ wasm_crates }}
	for crate in {{ wasm_crates }}; do
		(cd "{{ root }}/moksha/$crate" && env -u CC -u CXX cargo test --locked --release --lib --no-run --target wasm32-unknown-unknown)
	done
	logs="{{ root }}/target/moksha-test/{{ browser }}"
	mkdir -p "$logs"
	started="$(moksha/e2e/browser/start {{ browser }} moksha-test)"
	read -r container driver_url <<<"$started"
	cleanup() {
		docker logs "$container" >"$logs/driver.log" 2>&1 || true
		docker rm -f "$container" >/dev/null
	}
	trap cleanup EXIT
	reports=()
	status=0
	SECONDS=0
	for crate in {{ wasm_crates }}; do
		(cd "{{ root }}/moksha/$crate" && \
			"{{ root }}/moksha/e2e/browser/wasm-test" {{ browser }} "$driver_url" \
			>"$logs/$crate.log" 2>"$logs/$crate.cargo.log") || status=$?
		reports+=("$crate=$logs/$crate.log")
	done
	elapsed=$SECONDS
	"{{ root }}/moksha/engine/dev/test-report" {{ browser }} "${reports[@]}" || status=$?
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

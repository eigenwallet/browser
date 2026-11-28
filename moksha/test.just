set working-directory := ".."

root := parent_directory(source_directory())

[private]
default:
	@{{ just_executable() }} --justfile "{{ root }}/justfile" --list moksha::test

[private]
[doc("Build the regtest engine that the e2e tests swap through")]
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
	list() {
		echo "just moksha test e2e <test>, where <test> is one of:"
		for file in moksha/e2e/tests/*.rs; do
			about="$(awk '/^\/\/\// { sub(/^\/\/\/ ?/, ""); if ($0 == "") { done = 1 } else if (!done) { text = text " " $0 } next }
				/^#\[tokio::test\]/ { print text; exit } { text = ""; done = 0 }' "$file" \
				| sed -E 's/^ +//; s/([.?!]) .*/\1/')"
			printf '  %-24s %s\n' "$(basename "$file" .rs)" "$about"
		done
	}
	if [[ -z "{{ test_name }}" ]]; then
		list
		exit 0
	fi
	if [[ ! -f "moksha/e2e/tests/{{ test_name }}.rs" ]]; then
		echo "unknown test {{ test_name }}" >&2
		list >&2
		exit 2
	fi
	just=("{{ just_executable() }}" --justfile "{{ root }}/justfile" --working-directory "{{ root }}")
	"${just[@]}" bindings
	"${just[@]}" moksha test e2e-engine
	RUST_BACKTRACE=1 cargo test --package moksha-e2e --test "{{ test_name }}" -- --nocapture

_preflight:
	moksha/engine/dev/test-preflight.sh

_engine-build:
	cd moksha/engine && env -u CC -u CXX cargo test --locked --release --lib --no-run --target wasm32-unknown-unknown

_build: _engine-build
	cargo build --locked --package moksha-browser-test-fixture
	cd moksha/bitcoin-wallet && env -u CC -u CXX cargo test --locked --release --lib --no-run --target wasm32-unknown-unknown
	cd moksha/esplora-balancer && env -u CC -u CXX cargo test --locked --release --tests --no-run --target wasm32-unknown-unknown
	cd moksha/monero-balancer && env -u CC -u CXX cargo test --locked --release --tests --no-run --target wasm32-unknown-unknown
	cd moksha/monero-wallet && env -u CC -u CXX cargo test --locked --release --lib --no-run --target wasm32-unknown-unknown
	cd moksha/p2p && env -u CC -u CXX cargo test --locked --release --lib --no-run --target wasm32-unknown-unknown
	cd moksha/protocol && env -u CC -u CXX cargo test --locked --release --lib --no-run --target wasm32-unknown-unknown
	cd moksha/store && env -u CC -u CXX cargo test --locked --release --lib --no-run --target wasm32-unknown-unknown
	cd moksha/swap-db && env -u CC -u CXX cargo test --locked --release --lib --no-run --target wasm32-unknown-unknown
	cd moksha/sync && env -u CC -u CXX cargo test --locked --release --lib --no-run --target wasm32-unknown-unknown

[doc("Run every test of the browser-only crates in Firefox")]
firefox: _preflight _build
	#!/usr/bin/env bash
	set -euo pipefail
	fixture_url="http://127.0.0.1:57346/health"
	if curl --fail --silent "$fixture_url" >/dev/null 2>&1; then
		echo "a process is already serving the Moksha browser fixture port" >&2
		exit 1
	fi
	cd "{{ root }}"
	firefox=""
	cargo run --locked --quiet --package moksha-browser-test-fixture &
	fixture_pid=$!
	cleanup() {
		kill "$fixture_pid" >/dev/null 2>&1 || true
		wait "$fixture_pid" >/dev/null 2>&1 || true
		if [[ -n "$firefox" ]]; then
			docker rm -f "$firefox" >/dev/null 2>&1 || true
		fi
	}
	trap cleanup EXIT INT TERM
	started="$(moksha/e2e/firefox/start moksha-test-firefox)"
	read -r firefox driver_url <<<"$started"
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
	logs="{{ root }}/target/moksha-test"
	mkdir -p "$logs"
	reports=()
	SECONDS=0
	for test_target in "engine --lib" "bitcoin-wallet --lib" "esplora-balancer --tests" "monero-balancer --tests" \
		"monero-wallet --lib" "p2p --lib" "protocol --lib" "store --lib" "swap-db --lib" "sync --lib"; do
		read -r crate selector <<<"$test_target"
		cd "{{ root }}/moksha/$crate"
		env -u CC -u CXX -u GECKODRIVER -u CHROMEDRIVER -u CHROMEDRIVER_REMOTE \
			GECKODRIVER_REMOTE="$driver_url" \
			WASM_BINDGEN_TEST_NO_ORIGIN_ISOLATION=1 \
			cargo test --locked --release "$selector" --target wasm32-unknown-unknown \
			>"$logs/$crate.log" 2>"$logs/$crate.cargo.log" || true
		reports+=("$crate=$logs/$crate.log")
	done
	elapsed=$SECONDS
	status=0
	"{{ root }}/moksha/engine/dev/test-report" "${reports[@]}" || status=$?
	echo "Test execution: ${elapsed}s (budget: <30s)"
	if (( elapsed >= 30 )); then
		echo "Moksha test execution exceeded its 30s warm-run budget" >&2
		exit 1
	fi
	exit "$status"

[private]
_headless-tests:
	@grep -l '^use harness::bob\b' swap/tests/*.rs | xargs grep -L '\.desktop()' | sort

[doc("Run a swap docker test with moksha-engine as Bob, without UI; without a test, list them")]
e2e-headless test_name="":
	#!/usr/bin/env bash
	set -euo pipefail
	cd "{{ root }}"
	just=("{{ just_executable() }}" --justfile "{{ root }}/justfile" --working-directory "{{ root }}")
	tests() {
		"${just[@]}" moksha test _headless-tests
	}
	list() {
		echo "just moksha test e2e-headless <test>, where <test> is one of:"
		width=0
		for file in $(tests); do
			name="$(basename "$file" .rs)"
			(( ${#name} > width )) && width=${#name}
		done
		for file in $(tests); do
			about="$(awk '/^\/\/\// { sub(/^\/\/\/ ?/, ""); if ($0 == "") { done = 1 } else if (!done) { text = text " " $0 } next }
				/^#\[tokio::test\]/ { print text; exit } { text = ""; done = 0 }' "$file" \
				| sed -E 's/^ +//; s/([.?!]) .*/\1/')"
			printf '  %-*s  %s\n' "$width" "$(basename "$file" .rs)" "$about"
		done
	}
	if [[ -z "{{ test_name }}" ]]; then
		list
		exit 0
	fi
	if ! tests | grep -qx "swap/tests/{{ test_name }}.rs"; then
		echo "unknown test {{ test_name }}" >&2
		list >&2
		exit 2
	fi
	"${just[@]}" moksha test _engine-build
	SWAP_TEST_TAKER=moksha RUST_BACKTRACE=1 cargo test --package swap --test "{{ test_name }}" -- --nocapture

[private]
e2e-headless-shard shard total:
	#!/usr/bin/env bash
	set -euo pipefail
	cd "{{ root }}"
	(( {{ shard }} >= 1 && {{ shard }} <= {{ total }} )) || { echo "invalid shard {{ shard }}/{{ total }}" >&2; exit 2; }
	just=("{{ just_executable() }}" --justfile "{{ root }}/justfile" --working-directory "{{ root }}")
	discovered="$("${just[@]}" moksha test _headless-tests)"
	all_tests=()
	while IFS= read -r line; do
		[[ -n "$line" ]] && all_tests+=("$line")
	done <<< "$discovered"
	(( ${#all_tests[@]} > 0 )) || { echo "no headless swap tests discovered" >&2; exit 1; }
	selected=()
	for i in "${!all_tests[@]}"; do
		if (( (i % {{ total }}) + 1 == {{ shard }} )); then
			selected+=("$(basename "${all_tests[$i]}" .rs)")
		fi
	done
	(( ${#selected[@]} > 0 )) || { echo "shard {{ shard }}/{{ total }} selected no tests" >&2; exit 1; }
	"${just[@]}" moksha test _engine-build
	logs="{{ root }}/target/moksha-headless"
	mkdir -p "$logs"
	if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
		{
			echo "### Moksha headless swaps (shard {{ shard }}/{{ total }})"
			echo ""
			echo "| Test | Result | Time |"
			echo "| --- | --- | ---: |"
		} >> "$GITHUB_STEP_SUMMARY"
	fi
	failed=()
	for name in "${selected[@]}"; do
		echo "=== [shard {{ shard }}/{{ total }}] $name ==="
		start=$SECONDS
		if SWAP_TEST_TAKER=moksha RUST_BACKTRACE=1 cargo test --package swap --test "$name" -- --nocapture \
			>"$logs/$name.log" 2>&1; then
			result="PASS"
		else
			result="FAIL"
			failed+=("$name")
			tail -n 60 "$logs/$name.log" || true
		fi
		elapsed=$((SECONDS - start))
		echo "$result $name (${elapsed}s)"
		if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
			echo "| \`$name\` | $result | ${elapsed}s |" >> "$GITHUB_STEP_SUMMARY"
		fi
	done
	(( ${#failed[@]} == 0 )) || { echo "Failed headless tests: ${failed[*]}" >&2; exit 1; }

[doc("Remove the Docker containers, networks and volumes that killed test runs left")]
prune:
	python3 "{{ root }}/moksha/engine/dev/test-prune" "{{ root }}"

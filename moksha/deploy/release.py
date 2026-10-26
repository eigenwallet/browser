#!/usr/bin/env python3
"""Version and changelog steps of a Moksha release.

    moksha/deploy/release.py prepare X.Y.Z   Set the version and move [Unreleased].
    moksha/deploy/release.py notes X.Y.Z     Print the changelog section of X.Y.Z.
    moksha/deploy/release.py check           Make sure all Moksha versions agree.

The two release workflows call this script. You can also run it by hand from
the repository root.
"""

import datetime
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CHANGELOG = ROOT / "moksha/CHANGELOG.md"
PACKAGE_JSON = ROOT / "moksha/web/package.json"
CRATES = {
    "moksha-engine": ("moksha/engine/Cargo.toml", "moksha/engine/Cargo.lock"),
    "moksha-orchestrator": ("moksha/orchestrator/Cargo.toml", "Cargo.lock"),
    "moksha-sync-server": ("moksha/sync-server/Cargo.toml", "Cargo.lock"),
}
UNRELEASED = "## [Unreleased]\n\n"


def fail(message):
    sys.exit(f"release.py: {message}")


def replace_once(path, pattern, replacement):
    text = path.read_text()
    new, count = re.subn(pattern, replacement, text, count=1, flags=re.MULTILINE)
    if count != 1:
        fail(f"{path.relative_to(ROOT)}: no match for {pattern!r}")
    path.write_text(new)


def versions():
    found = {"moksha-web": json.loads(PACKAGE_JSON.read_text())["version"]}
    for crate, (manifest, lock) in CRATES.items():
        found[crate] = re.search(r'^version = "([^"]+)"', (ROOT / manifest).read_text(), re.MULTILINE)[1]
        entry = re.search(rf'^name = "{crate}"\nversion = "([^"]+)"', (ROOT / lock).read_text(), re.MULTILINE)
        if entry is None:
            fail(f"{lock} has no entry for {crate}")
        found[f"{crate} in {lock}"] = entry[1]
    return found


def check():
    found = versions()
    if len(set(found.values())) != 1:
        fail("the Moksha versions do not agree: " + ", ".join(f"{k} {v}" for k, v in found.items()))
    print(next(iter(found.values())))


def prepare(version):
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        fail(f"{version} is not in X.Y.Z format")

    changelog = CHANGELOG.read_text()
    if f"## [{version}]" in changelog:
        fail(f"moksha/CHANGELOG.md already has a section for {version}")
    start = changelog.index(UNRELEASED) + len(UNRELEASED)
    if changelog[start:].startswith("## ") or not changelog[start:].strip():
        fail("the [Unreleased] section of moksha/CHANGELOG.md is empty")
    date = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    CHANGELOG.write_text(changelog[:start] + f"## [{version}] - {date}\n\n" + changelog[start:])

    replace_once(PACKAGE_JSON, r'^  "version": "[^"]+",$', f'  "version": "{version}",')
    for crate, (manifest, lock) in CRATES.items():
        replace_once(ROOT / manifest, r'^version = "[^"]+"$', f'version = "{version}"')
        replace_once(ROOT / lock, rf'^(name = "{crate}"\n)version = "[^"]+"$', rf'\g<1>version = "{version}"')
    check()


def notes(version):
    changelog = CHANGELOG.read_text()
    match = re.search(rf"^## \[{re.escape(version)}\][^\n]*\n(.*?)(?=^## \[|\Z)", changelog, re.MULTILINE | re.DOTALL)
    if match is None or not match[1].strip():
        fail(f"moksha/CHANGELOG.md has no entries for {version}")
    print(match[1].strip())


def main():
    match sys.argv[1:]:
        case ["prepare", version]:
            prepare(version)
        case ["notes", version]:
            notes(version)
        case ["check"]:
            check()
        case _:
            fail("usage: release.py prepare X.Y.Z | notes X.Y.Z | check")


if __name__ == "__main__":
    main()

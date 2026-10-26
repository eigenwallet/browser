#!/usr/bin/env python3
"""Import AMO credentials into Keychain, or sign a release with user approval."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import zipfile

SERVICE = "org.eigenwallet.moksha.amo"
ACCOUNT = "release-signing"
ROOT = Path(__file__).resolve().parents[2]


def credentials(text):
    values = {}
    for line in text.splitlines():
        if not line.strip():
            continue
        match = re.fullmatch(r"(jwt_issuer|jwt_secret)\s*[:=]\s*(.*?)\s*", line)
        if not match or match[1] in values:
            raise ValueError("Invalid AMO credential file format")
        values[match[1]] = match[2].strip("\"'")
    if set(values) != {"jwt_issuer", "jwt_secret"} or not all(values.values()):
        raise ValueError("Both AMO credentials are required")
    return values


def import_keychain(path):
    payload = json.dumps(credentials(path.read_text())).encode().hex()
    command = f'add-generic-password -a {ACCOUNT} -s {SERVICE} -T "" -X {payload}\n'
    result = subprocess.run(["security", "-i"], input=command, text=True, capture_output=True)
    if result.returncode or "SecKeychain" in result.stderr or "error" in result.stderr.lower():
        raise RuntimeError("Keychain import failed; the item may already exist. Inspect it in Keychain Access.")
    print("AMO credentials imported. Keychain will request access when signing; choose Allow, not Always Allow.")
    print("The original credentials file has not been deleted.")


def keychain_credentials():
    result = subprocess.run(
        ["security", "find-generic-password", "-a", ACCOUNT, "-s", SERVICE, "-w"],
        capture_output=True, text=True,
    )
    if result.returncode:
        raise RuntimeError("Keychain access was denied or the AMO item is missing")
    values = json.loads(result.stdout)
    if set(values) != {"jwt_issuer", "jwt_secret"} or not all(values.values()):
        raise RuntimeError("The Keychain AMO item is invalid")
    return values


def sign(package, output, commit, network):
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise ValueError("A full release commit is required")
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    if head != commit or subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT):
        raise RuntimeError("Sign only from a clean checkout of the release commit")
    version = json.loads((ROOT / "moksha/web/package.json").read_text())["version"]
    tag_commit = subprocess.check_output(["git", "rev-parse", f"moksha-{version}^{{commit}}"], cwd=ROOT, text=True).strip()
    if tag_commit != commit:
        raise RuntimeError("The release tag does not match the checkout")
    output.mkdir(parents=True, exist_ok=True)
    attempt = Path(tempfile.mkdtemp(prefix="sign-", dir=output))
    with zipfile.ZipFile(package) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)) or any(Path(n).is_absolute() or ".." in Path(n).parts for n in names):
            raise ValueError("Unsafe or duplicate package paths")
        manifest = json.loads(archive.read("manifest.json"))
        if json.loads(archive.read("build-info.json")) != {"version": version, "commit": commit}:
            raise ValueError("Package build identity does not match the release")
        if manifest["version"] != version or manifest["browser_specific_settings"]["gecko"]["id"] != "moksha@eigenwallet.org":
            raise ValueError("Unexpected extension version or ID")
        archive.extractall(attempt / "extension")
    source = attempt / "source.zip"
    subprocess.run(["git", "archive", "--format=zip", f"--output={source}", commit], cwd=ROOT, check=True)
    sha = hashlib.sha256(package.read_bytes()).hexdigest()
    build = f'''#!/bin/sh
set -eu
cd "$(dirname "$0")"
docker buildx build -f Dockerfile.wasm --target artifact \\
  --build-arg VITE_NETWORK={network} \\
  --build-arg VITE_GIT_COMMIT={commit} \\
  --build-arg VITE_SITE_URL=https://swap.example.org/ \\
  --build-arg VITE_{network.upper()}_SYNC_SERVER_URLS=https://swap.example.org/sync \\
  --output type=local,dest=out .
echo '{sha}  out/packages/moksha-{network}-{version}-unsigned.xpi' | sha256sum --check
'''
    with zipfile.ZipFile(source, "a", zipfile.ZIP_DEFLATED) as archive:
        if {"build-for-review.sh", "REVIEWER-BUILD.md"} & set(archive.namelist()):
            raise RuntimeError("Reviewer instructions would overwrite release source files")
        archive.writestr("build-for-review.sh", build)
        archive.writestr("REVIEWER-BUILD.md", f"# Rebuild Eigenwallet {version}\n\nSource commit: {commit}.\nRun `sh build-for-review.sh` with Docker BuildKit on Linux.\nNetwork access is required for pinned dependencies; credentials are not required.\nThe extension uses committed release-settings.json, independent of website deployment settings.\n")
    metadata = attempt / "metadata.json"
    notes = subprocess.check_output([sys.executable, "moksha/deploy/release.py", "notes", version], cwd=ROOT, text=True)
    metadata.write_text(json.dumps({"version": {"approval_notes": "Eigenwallet is a Bitcoin–Monero atomic-swap wallet. All executable code and the Rust/WASM engine are bundled. The attached source contains build-for-review.sh and REVIEWER-BUILD.md. Test without funds by creating an empty wallet. Release notes:\n" + notes}}))
    keys = keychain_credentials()
    env = os.environ.copy()
    env.update(WEB_EXT_API_KEY=keys["jwt_issuer"], WEB_EXT_API_SECRET=keys["jwt_secret"])
    command = [str(ROOT / "node_modules/.bin/web-ext"), "sign", "--channel", "unlisted",
               "--source-dir", str(attempt / "extension"), "--artifacts-dir", str(attempt / "signed"),
               "--upload-source-code", str(source), "--amo-metadata", str(metadata),
               "--no-input", "--no-config-discovery", "--timeout", "900000", "--approval-timeout", "900000"]
    with (attempt / "sign.log").open("w") as log:
        process = subprocess.Popen(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        for line in process.stdout:
            for value in keys.values():
                line = line.replace(value, "[REDACTED]")
            log.write(line)
            log.flush()
        code = process.wait()
    print(f"Signing log: {attempt / 'sign.log'}")
    if code:
        raise RuntimeError("Signing did not complete; inspect the log before retrying the same version")
    print(f"Signed package directory: {attempt / 'signed'}")


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    imp = commands.add_parser("import-keychain")
    imp.add_argument("credentials", type=Path)
    signing = commands.add_parser("sign")
    signing.add_argument("package", type=Path)
    signing.add_argument("output", type=Path)
    signing.add_argument("--commit", required=True)
    signing.add_argument("--network", choices=["mainnet", "testnet"], required=True)
    args = parser.parse_args()
    if args.command == "import-keychain":
        import_keychain(args.credentials)
    else:
        sign(args.package.resolve(), args.output.resolve(), args.commit, args.network)


if __name__ == "__main__":
    main()

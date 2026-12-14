#!/usr/bin/env python3
"""Import AMO credentials into Keychain, or sign a release with user approval."""
import argparse
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request
import uuid
import zipfile

SERVICE = "org.eigenwallet.moksha.amo"
ACCOUNT = "release-signing"
ROOT = Path(__file__).resolve().parents[2]
EXTENSION_IDS = {
    "mainnet": "moksha@eigenwallet.org",
    "testnet": "moksha-testnet@eigenwallet.org",
}
AMO_API = "https://addons.mozilla.org/api/v5/"
LISTING = Path(__file__).with_name("amo-listing.json")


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


def contains_todo(value):
    if isinstance(value, dict):
        return any(contains_todo(item) for item in value.values())
    if isinstance(value, list):
        return any(contains_todo(item) for item in value)
    return isinstance(value, str) and "TODO" in value


def amo_metadata(version, channel, network, listing_path=None):
    notes = (
        f"Eigenwallet {version} ({network}) is a Bitcoin–Monero atomic-swap wallet. "
        "All executable code and the Rust/WASM engine are bundled. "
        "The attached source contains build-for-review.sh and REVIEWER-BUILD.md. "
        "Test without funds by creating an empty wallet. "
        "Developer chat is optional. Connecting shares the wallet's public peer ID "
        "and a short-lived proof of ownership to retrieve that wallet's messages. "
        "Diagnostics require separate approval."
    )
    if channel == "unlisted":
        return {"version": {"approval_notes": notes}}
    if network != "mainnet":
        raise ValueError("Only the mainnet extension can be listed")
    path = LISTING if listing_path is None else Path(listing_path)
    listing = json.loads(path.read_text())
    if contains_todo(listing):
        raise ValueError(f"Replace every TODO in {path.name} first")
    if "privacy_policy" not in listing:
        raise ValueError(f"Missing privacy_policy in {path.name}")
    listing.pop("privacy_policy")
    return listing | {"version": listing.get("version", {}) | {"approval_notes": notes}}


def amo_token(keys):
    def encode(value):
        return base64.urlsafe_b64encode(json.dumps(value, separators=(",", ":")).encode()).rstrip(b"=")
    issued = int(time.time())
    message = encode({"alg": "HS256", "typ": "JWT"}) + b"." + encode(
        {"iss": keys["jwt_issuer"], "jti": str(uuid.uuid4()), "iat": issued, "exp": issued + 60})
    signature = hmac.new(keys["jwt_secret"].encode(), message, hashlib.sha256).digest()
    return (message + b"." + base64.urlsafe_b64encode(signature).rstrip(b"=")).decode()


def set_privacy_policy(keys, network="mainnet", listing_path=None):
    path = LISTING if listing_path is None else Path(listing_path)
    listing = json.loads(path.read_text())
    policy = listing.get("privacy_policy")
    if not policy or contains_todo(policy):
        raise ValueError(f"Missing or incomplete privacy_policy in {path.name}")
    url = AMO_API + f"addons/addon/{urllib.parse.quote(EXTENSION_IDS[network])}/eula_policy/"
    body = json.dumps({"privacy_policy": policy}).encode()
    request = urllib.request.Request(url, data=body, method="PATCH", headers={
        "Authorization": "JWT " + amo_token(keys), "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=60):
        pass


def sign(package, output, commit, network, channel, *, repo_root=ROOT, require_tag=True, web_ext=None, keys=None):
    if network not in EXTENSION_IDS:
        raise ValueError(f"Unsupported network: {network}")
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise ValueError("A full release commit is required")
    version = json.loads((repo_root / "moksha/web/package.json").read_text())["version"]
    listing_path = LISTING if repo_root == ROOT else repo_root / "moksha/deploy/amo-listing.json"
    metadata_json = amo_metadata(version, channel, network, listing_path=listing_path)
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo_root, text=True).strip()
    if head != commit or subprocess.check_output(["git", "status", "--porcelain"], cwd=repo_root):
        raise RuntimeError("Sign only from a clean checkout of the release commit")
    if require_tag:
        tag_commit = subprocess.check_output(["git", "rev-parse", f"moksha-{version}^{{commit}}"], cwd=repo_root, text=True).strip()
        if tag_commit != commit:
            raise RuntimeError("The release tag does not match the checkout")
    output.mkdir(parents=True, exist_ok=True)
    attempt = Path(tempfile.mkdtemp(prefix=f"sign-{network}-", dir=output))
    expected_id = EXTENSION_IDS[network]
    with zipfile.ZipFile(package) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)) or any(Path(n).is_absolute() or ".." in Path(n).parts for n in names):
            raise ValueError("Unsafe or duplicate package paths")
        manifest = json.loads(archive.read("manifest.json"))
        if json.loads(archive.read("build-info.json")) != {"version": version, "commit": commit}:
            raise ValueError("Package build identity does not match the release")
        if manifest["version"] != version or manifest["browser_specific_settings"]["gecko"]["id"] != expected_id:
            raise ValueError("Unexpected extension version or ID")
        archive.extractall(attempt / "extension")
    source = attempt / "source.zip"
    subprocess.run(["git", "archive", "--format=zip", f"--output={source}", commit], cwd=repo_root, check=True)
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
        archive.writestr("REVIEWER-BUILD.md", f"# Rebuild Eigenwallet {version} ({network})\n\nSource commit: {commit}.\nRun `sh build-for-review.sh` with Docker BuildKit on Linux.\nNetwork access is required for pinned dependencies; credentials are not required.\nThe extension uses committed release-settings.json, independent of website deployment settings.\n")
    metadata = attempt / "metadata.json"
    metadata.write_text(json.dumps(metadata_json))
    keys = keychain_credentials() if keys is None else keys
    if channel == "listed":
        set_privacy_policy(keys, network, listing_path=listing_path)
    env = os.environ.copy()
    env.update(WEB_EXT_API_KEY=keys["jwt_issuer"], WEB_EXT_API_SECRET=keys["jwt_secret"])
    approval_timeout = "900000" if channel == "unlisted" else "0"
    web_ext_bin = Path(web_ext) if web_ext is not None else ROOT / "node_modules/.bin/web-ext"
    command = [str(web_ext_bin), "sign", "--channel", channel,
               "--source-dir", str(attempt / "extension"), "--artifacts-dir", str(attempt / "signed"),
               "--upload-source-code", str(source), "--amo-metadata", str(metadata),
               "--no-input", "--no-config-discovery", "--timeout", "900000", "--approval-timeout", approval_timeout]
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
    if channel == "listed":
        print("Submitted for review. Download the signed package from the AMO version page after approval.")
        return None
    signed_files = sorted((attempt / "signed").glob("*.xpi"))
    if len(signed_files) != 1:
        raise RuntimeError(f"Expected 1 signed XPI in {attempt / 'signed'}, found {len(signed_files)}")
    print(f"Signed package: {signed_files[0]}")
    return signed_files[0]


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
    signing.add_argument("--channel", choices=["listed", "unlisted"], required=True)
    args = parser.parse_args()
    if args.command == "import-keychain":
        import_keychain(args.credentials)
    else:
        sign(args.package.resolve(), args.output.resolve(), args.commit, args.network, args.channel)


if __name__ == "__main__":
    main()

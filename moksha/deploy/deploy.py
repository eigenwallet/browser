#!/usr/bin/env python3
"""Build, sign, tag, publish, and verify a Moksha release; run with uv run."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import gzip
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[2]
NETWORKS = ("mainnet", "testnet")
ORCHESTRATOR_TARGET = "x86_64-unknown-linux-gnu"


def load_module(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def git(*args, cwd=ROOT):
    return subprocess.check_output(["git", *args], cwd=cwd, text=True).strip()


def run(args, cwd=ROOT):
    subprocess.run(args, cwd=cwd, check=True)


def fingerprint(value):
    if not re.fullmatch("[0-9A-F]{40}", value):
        raise argparse.ArgumentTypeError("use the full 40-character uppercase key fingerprint")
    return value


def semver(value):
    if not re.fullmatch(r"\d+\.\d+\.\d+", value):
        raise argparse.ArgumentTypeError("version must be in X.Y.Z format")
    return value


def commit_hash(value):
    if not re.fullmatch(r"[0-9a-f]{40}", value):
        raise argparse.ArgumentTypeError("commit must be a 40-character lowercase hex hash")
    return value


def repository_slug(value):
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", value):
        raise argparse.ArgumentTypeError("repository must be OWNER/REPO")
    return value


def sign_detached(path, key):
    signature = path.with_name(path.name + ".asc")
    run(["gpg", "--local-user", key, "--armor", "--detach-sign", "--yes", "--output", str(signature), str(path)])
    check_signature(path, signature, key)
    return signature


def check_signature(path, signature, key):
    result = subprocess.run(["gpg", "--batch", "--status-fd", "1", "--verify", str(signature), str(path)],
                            capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError("Release signature is not valid: " + result.stderr.strip())
    status = [fields for line in result.stdout.splitlines() if line.startswith("[GNUPG:] ") and (fields := line.split()[1:])]
    stale = {"SIGEXPIRED", "EXPSIG", "EXPKEYSIG", "REVKEYSIG"} & {fields[0] for fields in status}
    if stale:
        raise RuntimeError("Release signature key or signature is revoked or expired: " + ", ".join(sorted(stale)))
    good = [fields for fields in status if fields[0] == "GOODSIG"]
    valid = [fields for fields in status if fields[0] == "VALIDSIG"]
    if len(good) != 1 or len(valid) != 1:
        raise RuntimeError("Release signature must have exactly one good signature")
    if valid[0][-1] != key:
        raise RuntimeError("Release signature is from another key: " + valid[0][-1])


def check_repo_version(source, expected_version):
    """Verify all Moksha manifests in source agree on expected_version."""
    package_version = json.loads((source / "moksha/web/package.json").read_text())["version"]
    if package_version != expected_version:
        raise RuntimeError(
            f"Release repository is at version {package_version}, expected {expected_version}; "
            "wait for sync before releasing"
        )
    result = subprocess.run(
        ["python3", str(source / "moksha/deploy/release.py"), "check"],
        cwd=source,
        capture_output=True,
        text=True,
    )
    if result.returncode or result.stdout.strip() != expected_version:
        raise RuntimeError("Moksha versions in release repository do not agree: " + (result.stderr or result.stdout).strip())


def commit_notes(source, version, commit):
    """Build release notes from git commits since the nearest ancestor moksha-* tag."""
    tags = git("tag", "--list", "moksha-*", "--merged", commit, "--sort=-v:refname", cwd=source).splitlines()
    previous = next((t for t in tags if t != f"moksha-{version}"), None)
    rev_range = f"{previous}..{commit}" if previous else commit
    log_output = git("log", "--no-merges", "--format=- %s (%h)", rev_range, cwd=source)
    lines = [f"Moksha {version}", "", f"Commit: `{commit}`"]
    if log_output:
        header = f"Changes since {previous}:" if previous else "Commits:"
        lines.extend(["", header, "", log_output])
    return "\n".join(lines) + "\n"


def verify_signed_against_unsigned(source, unsigned, signed, version, commit):
    fetch_signed = load_module(source / "moksha/deploy/fetch-signed-extension.py", "fetch_signed_extension")
    with zipfile.ZipFile(signed) as archive:
        if "META-INF/cose.sig" not in archive.namelist():
            raise ValueError("Signed package is missing the Mozilla signature")
        if json.loads(archive.read("build-info.json")) != {"version": version, "commit": commit}:
            raise ValueError("Signed package has the wrong build identity")
    built, signed_files = fetch_signed.contents(unsigned.read_bytes()), fetch_signed.contents(signed.read_bytes())
    if built.keys() != signed_files.keys():
        raise ValueError("Signed package has different files")
    for name in built:
        same = json.loads(built[name]) == json.loads(signed_files[name]) if name == "manifest.json" else built[name] == signed_files[name]
        if not same:
            raise ValueError("Signed file differs: " + name)


def build_extension(source, output, network, version, commit):
    artifact = output / f"artifact-{network}"
    if artifact.exists():
        shutil.rmtree(artifact)
    run([
        "docker", "buildx", "build", "-f", "Dockerfile.wasm", "--target", "artifact",
        "--build-arg", f"VITE_NETWORK={network}",
        "--build-arg", f"VITE_GIT_COMMIT={commit}",
        "--build-arg", "VITE_SITE_URL=https://swap.example.org/",
        "--build-arg", f"VITE_{network.upper()}_SYNC_SERVER_URLS=https://swap.example.org/sync",
        "--output", f"type=local,dest={artifact}",
        ".",
    ], cwd=source)
    unsigned = artifact / "packages" / f"moksha-{network}-{version}-unsigned.xpi"
    if not unsigned.is_file():
        raise RuntimeError(f"Expected unsigned package {unsigned} was not produced")
    destination = output / unsigned.name
    shutil.copy2(unsigned, destination)
    return destination


def _normalize_tarinfo(info):
    info.uid = 0
    info.gid = 0
    info.uname = ""
    info.gname = ""
    info.mtime = 0
    info.mode = 0o755
    return info


def build_orchestrator(source, output, version, commit):
    dist = output / "dist"
    if dist.exists():
        shutil.rmtree(dist)
    dist.mkdir(parents=True)
    run([
        "docker", "buildx", "build", "--platform", "linux/amd64",
        "-f", "Dockerfile.wasm", "--target", "orchestrator",
        "--build-arg", f"VITE_GIT_COMMIT={commit}",
        "--build-arg", f"MOKSHA_VERSION={version}",
        "--output", f"type=local,dest={dist}",
        ".",
    ], cwd=source)
    binary = dist / "moksha-orchestrator"
    if not binary.is_file():
        raise RuntimeError("Expected moksha-orchestrator binary was not produced")
    archive = output / f"moksha-orchestrator-{version}-{ORCHESTRATOR_TARGET}.tar.gz"
    with archive.open("wb") as raw, gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as gz:
        with tarfile.open(fileobj=gz, mode="w") as tar:
            tar.add(binary, arcname="moksha-orchestrator", filter=_normalize_tarinfo)
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    checksum = archive.with_name(archive.name + ".sha256")
    checksum.write_text(f"{digest}  {archive.name}\n")
    return archive, checksum


def prepare_source(repository, commit, output):
    source = output / "source"
    remote = f"https://github.com/{repository}.git"
    if source.exists():
        shutil.rmtree(source)
    run(["git", "clone", "--branch", "master", remote, str(source)], cwd=output)
    run(["git", "merge-base", "--is-ancestor", commit, "origin/master"], cwd=source)
    run(["git", "checkout", "--detach", commit], cwd=source)
    if git("rev-parse", "HEAD", cwd=source) != commit or git("status", "--porcelain", cwd=source):
        raise RuntimeError("Cloned release source does not match requested commit cleanly")
    return source


def check_release_state(repository, tag, commit):
    """Ensure tag/release can be created or resumed safely without overwriting a published release."""
    remote = f"https://github.com/{repository}.git"
    refs = git("ls-remote", remote, f"refs/tags/{tag}", f"refs/tags/{tag}^{{}}")
    tag_exists = False
    if refs:
        tagged_commit = refs.splitlines()[-1].split()[0]
        if tagged_commit != commit:
            raise RuntimeError(f"Tag {tag} already points to {tagged_commit}, not {commit}")
        tag_exists = True

    existing = subprocess.run(
        ["gh", "release", "view", tag, "-R", repository, "--json", "isDraft"],
        capture_output=True,
        text=True,
    )
    draft_exists = False
    if existing.returncode == 0:
        if not json.loads(existing.stdout)["isDraft"]:
            raise RuntimeError(f"Release {tag} on {repository} is already published; do not replace its assets")
        draft_exists = True
    elif "release not found" not in existing.stderr.lower():
        raise RuntimeError("Could not check release status: " + existing.stderr.strip())
    return tag_exists, draft_exists


def preflight(source, signing_key):
    """Fail fast on auth/key issues before burning an AMO version number."""
    run(["gh", "auth", "status"], cwd=source)
    listing = subprocess.run(
        ["gpg", "--batch", "--with-colons", "--list-secret-keys", signing_key],
        capture_output=True, text=True,
    )
    if listing.returncode or f"fpr:::::::::{signing_key}:" not in listing.stdout:
        raise RuntimeError(f"Secret GPG key {signing_key} is not available in the local keyring")


def fetch_amo_signed(sign_module, keys, network, version, channel, destination):
    """Download the signed XPI of a version that AMO already has.

    Returns "missing" if AMO has no such version, "pending" while awaiting review, and "signed" after the download.
    """
    def get(url):
        request = urllib.request.Request(url, headers={"Authorization": "JWT " + sign_module.amo_token(keys)})
        with urllib.request.urlopen(request, timeout=300) as response:
            return response.read()

    addon = urllib.parse.quote(sign_module.EXTENSION_IDS[network])
    try:
        detail = json.loads(get(sign_module.AMO_API + f"addons/addon/{addon}/versions/v{version}/"))
    except urllib.error.HTTPError as error:
        if error.code == 404:
            error.close()
            return "missing"
        raise
    if detail["channel"] != channel:
        raise RuntimeError(f"AMO has {network} {version} on the {detail['channel']} channel, expected {channel}")
    file = detail["file"]
    if file["status"] == "unreviewed":
        return "pending"
    if file["status"] == "disabled":
        raise RuntimeError(f"AMO rejected or disabled {network} {version}. Release a new version.")
    if file["status"] != "public":
        raise RuntimeError(f"Unexpected AMO status for {network} {version}: {file['status']}")
    destination.write_bytes(get(file["url"]))
    return "signed"


def release(args):
    args.output.mkdir(parents=True, exist_ok=True)
    tag = f"moksha-{args.version}"
    tag_exists, draft_exists = check_release_state(args.repository, tag, args.commit)

    source = prepare_source(args.repository, args.commit, args.output)
    check_repo_version(source, args.version)
    preflight(source, args.signing_key)

    web_ext = ROOT / "node_modules/.bin/web-ext"
    if not web_ext.is_file():
        raise RuntimeError(f"{web_ext} is missing; run yarn install first")

    unsigned_by_network = {
        network: build_extension(source, args.output, network, args.version, args.commit)
        for network in NETWORKS
    }
    archive, checksum = build_orchestrator(source, args.output, args.version, args.commit)

    sign_module = load_module(source / "moksha/deploy/sign.py", "moksha_sign")
    for network, unsigned in unsigned_by_network.items():
        with zipfile.ZipFile(unsigned) as pkg:
            manifest = json.loads(pkg.read("manifest.json"))
            expected_id = sign_module.EXTENSION_IDS[network]
            if manifest["version"] != args.version or manifest["browser_specific_settings"]["gecko"]["id"] != expected_id:
                raise ValueError(f"Unsigned {network} package has unexpected version or extension ID")
            if json.loads(pkg.read("build-info.json")) != {"version": args.version, "commit": args.commit}:
                raise ValueError(f"Unsigned {network} package build identity does not match {args.version} ({args.commit})")

    keys = sign_module.keychain_credentials()
    channels = {"mainnet": args.mainnet_channel, "testnet": "unlisted"}
    errors = []
    waiting = []
    submit = []
    with tempfile.TemporaryDirectory(dir=args.output) as tmp:
        for network in NETWORKS:
            signed = Path(tmp) / f"eigenwallet-{network}-{args.version}.xpi"
            state = fetch_amo_signed(sign_module, keys, network, args.version, channels[network], signed)
            if state == "missing":
                submit.append(network)
            elif state == "pending":
                waiting.append(network)
            else:
                verify_signed_against_unsigned(source, unsigned_by_network[network], signed, args.version, args.commit)
                signed.replace(args.output / signed.name)

    with ThreadPoolExecutor(max_workers=len(submit) or 1) as pool:
        futures = {
            network: pool.submit(
                sign_module.sign,
                unsigned_by_network[network],
                args.output / "signing",
                args.commit,
                network,
                channels[network],
                repo_root=source,
                require_tag=False,
                web_ext=web_ext,
                keys=keys,
            )
            for network in submit
        }
        for network, future in futures.items():
            try:
                signed = future.result()
                if signed is None:
                    waiting.append(network)
                    continue
                verify_signed_against_unsigned(source, unsigned_by_network[network], signed, args.version, args.commit)
                shutil.copy2(signed, args.output / f"eigenwallet-{network}-{args.version}.xpi")
            except Exception as error:
                errors.append(f"{network}: {error}")
    if errors:
        raise RuntimeError("AMO signing failed:\n" + "\n".join(errors))
    if waiting:
        raise SystemExit(
            f"AMO has not signed {args.version} for {', '.join(waiting)} yet. "
            "Nothing is tagged or published. Run the same command again after the approval."
        )

    assets = []
    for network in NETWORKS:
        destination = args.output / f"eigenwallet-{network}-{args.version}.xpi"
        signature = sign_detached(destination, args.signing_key)
        assets.extend([destination, signature])

    archive_signature = sign_detached(archive, args.signing_key)
    assets.extend([archive, checksum, archive_signature])

    notes = args.output / "release-notes.md"
    notes.write_text(commit_notes(source, args.version, args.commit))

    if not tag_exists:
        run(["git", "tag", "-s", "-u", args.signing_key, tag, "-m", f"Moksha {args.version}", args.commit], cwd=source)
        run(["git", "push", "origin", f"refs/tags/{tag}"], cwd=source)

    if not draft_exists:
        run([
            "gh", "release", "create", tag, "-R", args.repository, "--verify-tag",
            "--draft", "--title", f"Moksha {args.version}", "--notes-file", str(notes),
        ], cwd=source)
    run(["gh", "release", "upload", tag, "-R", args.repository, "--clobber", *(str(p) for p in assets)], cwd=source)
    run(["gh", "release", "edit", tag, "-R", args.repository, "--notes-file", str(notes), "--draft=false", "--latest"], cwd=source)
    print(f"Published {tag} ({args.commit}) to {args.repository}")

    run(["gh", "workflow", "run", "moksha-website.yml", "-R", args.website_repository, "--ref", "master"], cwd=source)
    print(f"Started moksha-website.yml for {args.version} on {args.website_repository}")


def verify(args):
    def get(path):
        request = urllib.request.Request(args.site_url.rstrip("/") + path, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(request, timeout=60) as response:
            return response.read()

    if json.loads(get("/build-info.json?release=" + args.version)) != {"commit": args.commit, "version": args.version}:
        raise RuntimeError("Public site serves a different release")
    name = f"eigenwallet-{args.network}-{args.version}.xpi"
    digest = hashlib.sha256((args.output / name).read_bytes()).hexdigest()
    if hashlib.sha256(get("/" + name)).hexdigest() != digest:
        raise RuntimeError("Public signed extension checksum differs")
    with tempfile.TemporaryDirectory() as directory:
        signature = Path(directory) / (name + ".asc")
        signature.write_bytes(get("/" + name + ".asc"))
        check_signature(args.output / name, signature, args.signing_key)
    for path, status in [(f"/moksha-{args.network}-{args.version}-unsigned.xpi", 404), ("/agent-bridge.js", 404), ("/sync/v1/not-a-peer/list", 400)]:
        try:
            get(path)
        except urllib.error.HTTPError as error:
            if error.code != status:
                raise
        else:
            raise RuntimeError("Unexpected response from " + path)
    get("/")
    report = {
        "site": args.site_url,
        "version": args.version,
        "commit": args.commit,
        "signed_sha256": digest,
        "signing_key": args.signing_key,
    }
    (args.output / f"verification-{args.network}.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="phase", required=True)

    rel = commands.add_parser("release")
    rel.add_argument("--repository", type=repository_slug, required=True, help="GitHub OWNER/REPO for releases")
    rel.add_argument("--version", type=semver, required=True)
    rel.add_argument("--commit", type=commit_hash, required=True, help="Exact 40-char commit in the release repository")
    rel.add_argument("--signing-key", type=fingerprint, required=True, help="PGP fingerprint that signs tags and artifacts")
    rel.add_argument("--output", type=Path, required=True)
    rel.add_argument("--mainnet-channel", choices=["unlisted", "listed"], default="unlisted",
                     help="AMO channel of the mainnet extension; listed waits for the AMO review")
    rel.add_argument("--website-repository", type=repository_slug, required=True,
                     help="GitHub OWNER/REPO whose moksha-website.yml deploys the website")

    ver = commands.add_parser("verify")
    ver.add_argument("--version", type=semver, required=True)
    ver.add_argument("--commit", type=commit_hash, required=True)
    ver.add_argument("--network", choices=NETWORKS, required=True)
    ver.add_argument("--site-url", required=True)
    ver.add_argument("--signing-key", type=fingerprint, required=True)
    ver.add_argument("--output", type=Path, required=True)

    args = parser.parse_args()
    args.output = args.output.resolve()
    if args.phase == "release":
        release(args)
    else:
        verify(args)


if __name__ == "__main__":
    main()

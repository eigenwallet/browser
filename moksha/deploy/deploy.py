#!/usr/bin/env python3
"""Mirror, publish, and verify a Moksha release; run with uv run."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import urllib.error
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[2]


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True).strip()


def run(args):
    subprocess.run(args, cwd=ROOT, check=True)


def fingerprint(value):
    if not re.fullmatch("[0-9A-F]{40}", value):
        raise argparse.ArgumentTypeError("use the full 40-character uppercase key fingerprint")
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
    status = [line.split()[1:] for line in result.stdout.splitlines() if line.startswith("[GNUPG:] ")]
    stale = {"KEYREVOKED", "KEYEXPIRED", "SIGEXPIRED", "EXPSIG", "EXPKEYSIG", "REVKEYSIG"} & {fields[0] for fields in status}
    if stale:
        raise RuntimeError("Release signature key or signature is revoked or expired: " + ", ".join(sorted(stale)))
    good = [fields for fields in status if fields[0] == "GOODSIG"]
    valid = [fields for fields in status if fields[0] == "VALIDSIG"]
    if len(good) != 1 or len(valid) != 1:
        raise RuntimeError("Release signature must have exactly one good signature")
    if valid[0][-1] != key:
        raise RuntimeError("Release signature is from another key: " + valid[0][-1])


def identity():
    if git("status", "--porcelain"):
        raise RuntimeError("Use a clean release checkout")
    version = json.loads((ROOT / "moksha/web/package.json").read_text())["version"]
    return version, git("rev-parse", "HEAD")


def mirror(version, commit, source_repository, repository):
    source = git("ls-remote", "https://github.com/" + source_repository + ".git", "refs/heads/master").split()[0]
    if source != commit:
        raise RuntimeError("Merge the release into source master and check out that exact commit first")
    remote = "https://github.com/" + repository + ".git"
    previous = git("ls-remote", remote, "refs/heads/master").split()[0]
    tag = f"moksha-{version}"
    existing = git("ls-remote", remote, f"refs/tags/{tag}", f"refs/tags/{tag}^{{}}")
    if existing:
        raise RuntimeError("The release tag already exists; verify it instead of overwriting a release")
    if git("tag", "--list", tag):
        if git("rev-parse", tag + "^{commit}") != commit:
            raise RuntimeError("Local release tag points to another commit")
    else:
        run(["git", "tag", tag, commit])
    run(["git", "push", "--atomic", f"--force-with-lease=refs/heads/master:{previous}", remote,
         f"{commit}:refs/heads/master", f"refs/tags/{tag}:refs/tags/{tag}"])


def publish(args, version, commit):
    if args.signed is None:
        raise ValueError("--signed is required")
    if args.signing_key is None:
        raise ValueError("--signing-key is required")
    spec = importlib.util.spec_from_file_location("signed_package", Path(__file__).with_name("fetch-signed-extension.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    unsigned = args.output / f"moksha-{args.network}-{version}-unsigned.xpi"
    with zipfile.ZipFile(args.signed) as archive:
        if "META-INF/cose.sig" not in archive.namelist():
            raise ValueError("Signed package is missing the Mozilla signature")
        if json.loads(archive.read("build-info.json")) != {"version": version, "commit": commit}:
            raise ValueError("Signed package has the wrong build identity")
    built, signed = module.contents(unsigned.read_bytes()), module.contents(args.signed.read_bytes())
    if built.keys() != signed.keys():
        raise ValueError("Signed package has different files")
    for name in built:
        same = json.loads(built[name]) == json.loads(signed[name]) if name == "manifest.json" else built[name] == signed[name]
        if not same:
            raise ValueError("Signed file differs: " + name)
    destination = args.output / f"eigenwallet-{args.network}-{version}.xpi"
    destination.write_bytes(args.signed.read_bytes())
    signature = sign_detached(destination, args.signing_key)
    notes = args.output / "release-notes.md"
    notes.write_text(subprocess.check_output(["uv", "run", "moksha/deploy/release.py", "notes", version], cwd=ROOT, text=True))
    archive = args.output / f"moksha-orchestrator-{version}-x86_64-unknown-linux-gnu.tar.gz"
    tag = f"moksha-{version}"
    refs = git("ls-remote", "https://github.com/" + args.repository + ".git", "refs/tags/" + tag, "refs/tags/" + tag + "^{}")
    if not refs or refs.splitlines()[-1].split()[0] != commit:
        raise RuntimeError("Published release tag does not match this checkout")
    existing = subprocess.run(["gh", "api", f"repos/{args.repository}/releases/tags/{tag}"], capture_output=True, text=True)
    if existing.returncode:
        if "HTTP 404" not in existing.stderr:
            raise RuntimeError("Could not check the release status")
        run(["gh", "release", "create", tag, "-R", args.repository, "--verify-tag", "--draft", "--title", "Moksha " + version,
             "--notes-file", str(notes)])
    elif not json.loads(existing.stdout)["draft"]:
        raise RuntimeError("Release is already published; do not replace its assets")
    run(["gh", "release", "upload", tag, "-R", args.repository, "--clobber", str(destination), str(signature), str(archive), str(archive) + ".sha256"])
    run(["gh", "release", "edit", tag, "-R", args.repository, "--draft=false", "--latest"])


def verify(args, version, commit):
    if args.signing_key is None:
        raise ValueError("--signing-key is required")

    def get(path):
        request = urllib.request.Request(args.site_url.rstrip("/") + path, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(request, timeout=60) as response:
            return response.read()
    if json.loads(get("/build-info.json?release=" + version)) != {"commit": commit, "version": version}:
        raise RuntimeError("Public site serves a different release")
    name = f"eigenwallet-{args.network}-{version}.xpi"
    digest = hashlib.sha256((args.output / name).read_bytes()).hexdigest()
    if hashlib.sha256(get("/" + name)).hexdigest() != digest:
        raise RuntimeError("Public signed extension checksum differs")
    with tempfile.TemporaryDirectory() as directory:
        signature = Path(directory) / (name + ".asc")
        signature.write_bytes(get("/" + name + ".asc"))
        check_signature(args.output / name, signature, args.signing_key)
    for path, status in [(f"/moksha-{args.network}-{version}-unsigned.xpi", 404), ("/agent-bridge.js", 404), ("/sync/v1/not-a-peer/list", 400)]:
        try:
            get(path)
        except urllib.error.HTTPError as error:
            if error.code != status:
                raise
        else:
            raise RuntimeError("Unexpected response from " + path)
    get("/")
    report = {"site": args.site_url, "version": version, "commit": commit, "signed_sha256": digest,
              "signing_key": args.signing_key}
    (args.output / "verification.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=["mirror", "publish", "verify"])
    parser.add_argument("--source-repository", required=True, help="GitHub owner/repository for source master")
    parser.add_argument("--repository", required=True, help="GitHub owner/repository for releases")
    parser.add_argument("--site-url", required=True)
    parser.add_argument("--network", choices=["mainnet", "testnet"], required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--signed", type=Path)
    parser.add_argument("--signing-key", type=fingerprint, help="PGP fingerprint that signs the extension")
    args = parser.parse_args()
    args.output = args.output.resolve()
    version, commit = identity()
    if args.phase == "mirror":
        mirror(version, commit, args.source_repository, args.repository)
    elif args.phase == "publish":
        publish(args, version, commit)
    else:
        verify(args, version, commit)


if __name__ == "__main__":
    main()

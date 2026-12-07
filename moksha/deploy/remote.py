#!/usr/bin/env python3
"""Update a Moksha deployment on a deployment host (standard library only)."""
import argparse
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile
import time
import tomllib
import urllib.request

LOG = None
SECRETS = []
ORCHESTRATOR_TARGET = "x86_64-unknown-linux-gnu"
OVERRIDE_NAMES = ("docker-compose.override.yml", "docker-compose.override.yaml", "compose.override.yml", "compose.override.yaml")


def redact(text):
    for secret in SECRETS:
        text = text.replace(secret, "[REDACTED]")
    return re.sub(r"https://[^\s/@]+:[^\s/@]+@", "https://[REDACTED]@", text)


def capture(args, cwd=None, env=None):
    child_env = (os.environ if env is None else env).copy()
    if args[:2] == ["docker", "compose"]:
        child_env.pop("GITHUB_TOKEN", None)
    result = subprocess.run(args, cwd=cwd, env=child_env, capture_output=True, text=True)
    if LOG:
        LOG.write(redact(result.stdout + result.stderr))
        LOG.flush()
    if result.returncode:
        raise RuntimeError(f"{args[0]} failed with exit code {result.returncode}")
    return result.stdout.strip()


def run(args, cwd=None, env=None):
    capture(args, cwd, env)


def dearmor_pgp_key(armored):
    lines = armored.splitlines()
    try:
        start = next(i for i, line in enumerate(lines) if line.startswith("-----BEGIN PGP PUBLIC KEY BLOCK-----"))
        end = next(i for i in range(start + 1, len(lines)) if lines[i].startswith("-----END PGP PUBLIC KEY BLOCK-----"))
    except StopIteration as error:
        raise RuntimeError("Signing key file is not an ASCII-armored PGP public key") from error
    body = []
    in_body = False
    for line in lines[start + 1 : end]:
        if not in_body:
            if not line.strip():
                in_body = True
            continue
        if line.startswith("="):
            break
        body.append(line.strip())
    if not body:
        raise RuntimeError("Signing key file contains no key data")
    return base64.b64decode("".join(body), validate=True)


def verify_pgp_signature(payload, signature, key_file):
    key_bytes = dearmor_pgp_key(Path(key_file).read_text())
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        keyring = root / "trusted.gpg"
        data_path = root / "payload.bin"
        sig_path = root / "payload.bin.asc"
        keyring.write_bytes(key_bytes)
        data_path.write_bytes(payload)
        sig_path.write_bytes(signature)
        env = os.environ.copy()
        env["GNUPGHOME"] = str(root)
        result = subprocess.run(
            ["gpgv", "--status-fd", "1", "--keyring", str(keyring), str(sig_path), str(data_path)],
            capture_output=True,
            text=True,
            env=env,
        )
    if result.returncode:
        raise RuntimeError("Orchestrator PGP signature verification failed: " + result.stderr.strip())
    status = [fields for line in result.stdout.splitlines() if line.startswith("[GNUPG:] ") and (fields := line.split()[1:])]
    stale = {"SIGEXPIRED", "EXPSIG", "EXPKEYSIG", "REVKEYSIG"} & {f[0] for f in status}
    if stale:
        raise RuntimeError("Orchestrator signing key or signature is revoked or expired: " + ", ".join(sorted(stale)))
    good = [f for f in status if f[0] == "GOODSIG"]
    valid = [f for f in status if f[0] == "VALIDSIG"]
    if len(good) != 1 or len(valid) != 1:
        raise RuntimeError("Orchestrator PGP signature must have exactly one valid signature")


class DropAuthOnRedirect(urllib.request.HTTPRedirectHandler):
    """Asset downloads redirect to pre-signed storage, which rejects a token."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new is not None:
            new.remove_header("Authorization")
        return new


def github_get(url, token, accept):
    headers = {"Accept": accept, "X-GitHub-Api-Version": "2022-11-28"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, headers=headers)
    opener = urllib.request.build_opener(DropAuthOnRedirect)
    with opener.open(request, timeout=60) as response:
        return response.read()


def fetch_orchestrator(release_dir, version, commit, release_repository, token, signing_key_file):
    dist = release_dir / "dist"
    dist.mkdir(parents=True, exist_ok=True)
    archive_name = f"moksha-orchestrator-{version}-{ORCHESTRATOR_TARGET}.tar.gz"
    checksum_name = archive_name + ".sha256"
    signature_name = archive_name + ".asc"
    tag = f"moksha-{version}"
    release = json.loads(github_get(
        f"https://api.github.com/repos/{release_repository}/releases/tags/{tag}",
        token,
        "application/vnd.github+json",
    ))
    assets = {a["name"]: a for a in release["assets"]}
    for required in (archive_name, checksum_name, signature_name):
        if required not in assets:
            raise RuntimeError(f"Release {tag} in {release_repository} is missing {required}")
    archive_bytes = github_get(assets[archive_name]["url"], token, "application/octet-stream")
    checksum_text = github_get(assets[checksum_name]["url"], token, "application/octet-stream").decode().strip()
    signature_bytes = github_get(assets[signature_name]["url"], token, "application/octet-stream")

    match = re.fullmatch(r"([0-9a-f]{64})  " + re.escape(archive_name), checksum_text)
    if match is None:
        raise RuntimeError(f"Malformed checksum file for {archive_name}")
    actual = hashlib.sha256(archive_bytes).hexdigest()
    if actual != match[1]:
        raise RuntimeError(f"Checksum mismatch for {archive_name}")
    verify_pgp_signature(archive_bytes, signature_bytes, signing_key_file)

    archive_path = dist / archive_name
    archive_path.write_bytes(archive_bytes)
    binary = dist / "moksha-orchestrator"
    with tarfile.open(archive_path, "r:gz") as tar:
        member = tar.getmember("moksha-orchestrator")
        if not member.isfile():
            raise RuntimeError("Orchestrator archive entry is not a regular file")
        extracted = tar.extractfile(member)
        binary.write_bytes(extracted.read())
    binary.chmod(0o755)
    if capture([str(binary), "--version"]) != f"moksha-orchestrator {version} ({commit})":
        raise RuntimeError("Orchestrator version differs from requested release")
    return binary


def check_no_overrides(work):
    found = [name for name in OVERRIDE_NAMES if (work / name).exists()]
    if found:
        raise RuntimeError("Refusing to deploy while Compose override files exist: " + ", ".join(found))


def check_sync(container):
    result = subprocess.run(["docker", "exec", container, "wget", "-S", "-O", "/dev/null",
                             "http://127.0.0.1:8080/sync/v1/not-a-peer/list"], capture_output=True, text=True)
    if not re.search(r"HTTP/\d(?:\.\d)? 400\b", result.stderr):
        raise RuntimeError("Sync proxy did not reject the invalid peer ID as expected")


def deploy(root, version, commit, release_repository, signing_key_file):
    config_source = tomllib.loads((root / "config.toml").read_text())
    network = config_source["page"]["network"]
    if network not in {"mainnet", "testnet"}:
        raise ValueError("Invalid deployment network")
    project = "moksha-" + network
    repository = config_source["source"]["repository"]
    token = config_source["source"]["github_token"]
    work = root / "deploy"
    check_no_overrides(work)

    release_dir = root / "releases" / version
    binary = fetch_orchestrator(release_dir, version, commit, release_repository, token, signing_key_file)

    nonce = str(time.time_ns())
    backup = release_dir / ("before-" + nonce)
    backup.mkdir(parents=True)
    shutil.copytree(work, backup / "deploy")
    shutil.copy2(root / "config.toml", backup / "config.toml")
    shutil.copy2("/usr/local/bin/moksha-orchestrator", backup / "moksha-orchestrator")
    images = {}
    for service in ("web", "sync-server"):
        container = json.loads(capture(["docker", "inspect", f"{project}-{service}-1"]))[0]
        images[service] = {"id": container["Image"], "name": container["Config"]["Image"]}
        run(["docker", "tag", images[service]["id"], f"{project}-{service}:backup-{backup.name}"])
    (backup / "images.json").write_text(json.dumps(images))
    compose = ["docker", "compose", "-f", "docker-compose.yml"]
    started = False
    try:
        run([str(binary), "generate", "--config", str(root / "config.toml"), "--out", str(work)])
        check_no_overrides(work)
        config = json.loads(capture([*compose, "config", "--no-interpolate", "--format", "json"], work))
        if config["name"] != project or config["volumes"]["sync-data"]["name"] != project + "_sync-data":
            raise RuntimeError("Deployment would change the project or sync volume")
        for service in ("web", "sync-server"):
            if not config["services"][service]["build"]["context"].endswith(repository.split("://", 1)[1] + "#" + commit):
                raise RuntimeError("Compose source does not match release")
        if config["services"]["sync-server"].get("ports"):
            raise RuntimeError("Sync server must not expose a host port")
        print("Building deployment images and checking signed extension", flush=True)
        run([
            *compose, "build",
            "--build-arg", "MOKSHA_RELEASE_REPOSITORY=" + release_repository,
            "--build-arg", "MOKSHA_SIGNED_NONCE=" + nonce,
        ], work)
        started = True
        run([*compose, "up", "-d", "--no-build"], work)
        for _ in range(60):
            if capture(["docker", "inspect", "--format", "{{.State.Health.Status}}", project + "-web-1"]) == "healthy":
                break
            time.sleep(3)
        else:
            raise RuntimeError("Web container did not become healthy")
        sync = json.loads(capture(["docker", "inspect", project + "-sync-server-1"]))[0]
        if not sync["State"]["Running"] or not any(m.get("Name") == project + "_sync-data" and m["Destination"] == "/data" for m in sync["Mounts"]):
            raise RuntimeError("Sync container or its data volume is not ready")
        run(["docker", "exec", project + "-web-1", "test", "!", "-e", "/usr/share/nginx/html/agent-bridge.js"])
        info = json.loads(capture(["docker", "exec", project + "-web-1", "cat", "/usr/share/nginx/html/build-info.json"]))
        if info != {"commit": commit, "version": version}:
            raise RuntimeError("Served build metadata differs from the release")
        check_sync(project + "-web-1")
        shutil.copy2(binary, "/usr/local/bin/moksha-orchestrator.new")
        os.replace("/usr/local/bin/moksha-orchestrator.new", "/usr/local/bin/moksha-orchestrator")
    except Exception:
        shutil.rmtree(work)
        shutil.copytree(backup / "deploy", work)
        for image in images.values():
            run(["docker", "tag", image["id"], image["name"]])
        if started:
            run([*compose, "up", "-d", "--no-build"], work)
        raise
    print(f"Deployed {version} ({commit}); backup: {backup}", flush=True)


def main():
    global LOG
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=["deploy"])
    parser.add_argument("version")
    parser.add_argument("commit")
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--release-repository", required=True, help="GitHub OWNER/REPO that holds signed release assets")
    parser.add_argument("--signing-key-file", type=Path, required=True, help="Pinned ASCII-armored PGP public key file on this host")
    args = parser.parse_args()
    if not re.fullmatch(r"\d+\.\d+\.\d+", args.version) or not re.fullmatch(r"[0-9a-f]{40}", args.commit):
        parser.error("Invalid release version or commit")
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", args.release_repository):
        parser.error("deploy requires --release-repository OWNER/REPOSITORY")
    config = tomllib.loads((args.root / "config.toml").read_text())

    def collect(value):
        if isinstance(value, dict):
            for key, item in value.items():
                if any(word in key.lower() for word in ("token", "secret", "password")) and isinstance(item, str) and item:
                    SECRETS.append(item)
                else:
                    collect(item)

    collect(config)
    with (args.root / ".release.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        LOG = (args.root / f"release-{args.version}-deploy.log").open("w")
        deploy(args.root, args.version, args.commit, args.release_repository, args.signing_key_file)


if __name__ == "__main__":
    main()

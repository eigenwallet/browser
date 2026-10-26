#!/usr/bin/env python3
"""Build or update Moksha locally on a deployment host (standard library only)."""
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
import time
import tomllib

LOG = None
SECRETS = []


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


def check_sync(container):
    result = subprocess.run(["docker", "exec", container, "wget", "-S", "-O", "/dev/null",
                             "http://127.0.0.1:8080/sync/v1/not-a-peer/list"], capture_output=True, text=True)
    if not re.search(r"HTTP/\d(?:\.\d)? 400\b", result.stderr):
        raise RuntimeError("Sync proxy did not reject the invalid peer ID as expected")


def build(root, version, commit, target):
    config = tomllib.loads((root / "config.toml").read_text())
    network = config["page"]["network"]
    if network not in {"mainnet", "testnet"}:
        raise ValueError("Invalid deployment network")
    src = root / "releases" / version / "source"
    dist = src.parent / "dist"
    dist.mkdir(parents=True, exist_ok=True)
    env = os.environ.copy()
    auth = base64.b64encode(("x-access-token:" + config["source"]["github_token"]).encode()).decode()
    env.update(GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="http.extraHeader", GIT_CONFIG_VALUE_0="Authorization: Basic " + auth)
    fresh = not src.exists()
    if fresh:
        run(["git", "clone", "--no-checkout", config["source"]["repository"], str(src)], env=env)
    run(["git", "fetch", "origin", f"refs/tags/moksha-{version}"], src, env)
    if not fresh and capture(["git", "status", "--porcelain"], src):
        raise RuntimeError("Release source has local changes")
    if capture(["git", "rev-parse", "FETCH_HEAD^{commit}"], src) != commit:
        raise RuntimeError("Remote release tag points to a different commit")
    run(["git", "checkout", "--detach", commit], src)
    if capture(["git", "status", "--porcelain"], src):
        raise RuntimeError("Release source is not clean")
    env = os.environ.copy()
    env["PATH"] = "/root/.cargo/bin:" + env["PATH"]
    env["CARGO_TARGET_DIR"] = str(target)
    for command in (["cargo", "test", "--locked", "-p", "moksha-orchestrator"],
                    ["cargo", "build", "--locked", "--release", "-p", "moksha-orchestrator", "--target", "x86_64-unknown-linux-gnu"]):
        print("Running " + " ".join(command), flush=True)
        run(command, src, env)
    binary = target / "x86_64-unknown-linux-gnu/release/moksha-orchestrator"
    if capture([str(binary), "--version"]) != f"moksha-orchestrator {version} ({commit})":
        raise RuntimeError("Orchestrator version differs from release source")
    shutil.copy2(binary, dist / "moksha-orchestrator")
    archive = dist / f"moksha-orchestrator-{version}-x86_64-unknown-linux-gnu.tar.gz"
    run(["tar", "-czf", str(archive), "-C", str(dist), "moksha-orchestrator"])
    (dist / (archive.name + ".sha256")).write_text(hashlib.sha256(archive.read_bytes()).hexdigest() + "  " + archive.name + "\n")
    print("Building extension signing input with Docker", flush=True)
    run(["docker", "buildx", "build", "-f", "Dockerfile.wasm", "--target", "artifact",
         "--build-arg", "VITE_NETWORK=" + network, "--build-arg", "VITE_GIT_COMMIT=" + commit,
         "--build-arg", "VITE_SITE_URL=https://" + config["page"]["hostname"] + "/",
         "--build-arg", "VITE_MAKER_ADDRESS=" + config["page"]["maker_address"],
         "--build-arg", "VITE_" + network.upper() + "_SYNC_SERVER_URLS=" + "\n".join(config["page"]["sync_server_urls"]),
         "--output", "type=local,dest=" + str(src.parent / "artifact"), "."], src)
    print("Build complete: " + str(src.parent), flush=True)


def deploy(root, version, commit, release_repository):
    config_source = tomllib.loads((root / "config.toml").read_text())
    network = config_source["page"]["network"]
    if network not in {"mainnet", "testnet"}:
        raise ValueError("Invalid deployment network")
    project = "moksha-" + network
    repository = config_source["source"]["repository"]
    release = root / "releases" / version
    binary = release / "dist/moksha-orchestrator"
    if capture([str(binary), "--version"]) != f"moksha-orchestrator {version} ({commit})":
        raise RuntimeError("Orchestrator version differs from requested release")
    work = root / "deploy"
    backup = release / ("before-" + str(time.time_ns()))
    backup.mkdir()
    shutil.copytree(work, backup / "deploy")
    shutil.copy2(root / "config.toml", backup / "config.toml")
    shutil.copy2("/usr/local/bin/moksha-orchestrator", backup / "moksha-orchestrator")
    images = {}
    for service in ("web", "sync-server"):
        container = json.loads(capture(["docker", "inspect", f"{project}-{service}-1"]))[0]
        images[service] = {"id": container["Image"], "name": container["Config"]["Image"]}
        run(["docker", "tag", images[service]["id"], f"{project}-{service}:backup-{backup.name}"])
    (backup / "images.json").write_text(json.dumps(images))
    started = False
    try:
        run([str(binary), "generate", "--config", str(root / "config.toml"), "--out", str(work)])
        config = json.loads(capture(["docker", "compose", "config", "--no-interpolate", "--format", "json"], work))
        if config["name"] != project or config["volumes"]["sync-data"]["name"] != project + "_sync-data":
            raise RuntimeError("Deployment would change the project or sync volume")
        for service in ("web", "sync-server"):
            if not config["services"][service]["build"]["context"].endswith(repository.split("://", 1)[1] + "#" + commit):
                raise RuntimeError("Compose source does not match release")
        if config["services"]["sync-server"].get("ports"):
            raise RuntimeError("Sync server must not expose a host port")
        print("Building deployment images and checking signed extension", flush=True)
        run(["docker", "compose", "build", "--build-arg", "MOKSHA_RELEASE_REPOSITORY=" + release_repository], work)
        started = True
        run(["docker", "compose", "up", "-d", "--no-build"], work)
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
            run(["docker", "compose", "up", "-d", "--no-build"], work)
        raise
    print(f"Deployed {version} ({commit}); backup: {backup}", flush=True)


def main():
    global LOG
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=["build", "deploy"])
    parser.add_argument("version")
    parser.add_argument("commit")
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--target", type=Path, required=True)
    parser.add_argument("--release-repository", help="GitHub owner/repository that holds signed release assets")
    args = parser.parse_args()
    if not re.fullmatch(r"\d+\.\d+\.\d+", args.version) or not re.fullmatch(r"[0-9a-f]{40}", args.commit):
        parser.error("Invalid release version or commit")
    if args.phase == "deploy" and (args.release_repository is None or not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", args.release_repository)):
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
        LOG = (args.root / f"release-{args.version}-{args.phase}.log").open("w")
        if args.phase == "build":
            build(args.root, args.version, args.commit, args.target)
        else:
            deploy(args.root, args.version, args.commit, args.release_repository)


if __name__ == "__main__":
    main()

import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("remote_deployment", Path(__file__).with_name("remote.py"))
remote = importlib.util.module_from_spec(spec)
spec.loader.exec_module(remote)


def orchestrator_tarball(content=b"new binary"):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        info = tarfile.TarInfo("moksha-orchestrator")
        info.size = len(content)
        info.mode = 0o755
        tar.addfile(info, io.BytesIO(content))
    return buf.getvalue()


class DeploymentRollbackTests(unittest.TestCase):
    def setUp(self):
        self.gpg_tmp = tempfile.TemporaryDirectory(prefix="gpg")
        self.addCleanup(self.gpg_tmp.cleanup)
        gpg_root = Path(self.gpg_tmp.name)
        home = gpg_root / "gnupg"
        home.mkdir(mode=0o700)
        env_patch = patch.dict(os.environ, {"GNUPGHOME": str(home)})
        env_patch.start()
        self.addCleanup(env_patch.stop)
        self.addCleanup(subprocess.run, ["gpgconf", "--kill", "gpg-agent"], env=dict(os.environ), capture_output=True)
        self.uid = "Release <release@example.invalid>"
        self.other_uid = "Other <other@example.invalid>"
        subprocess.run(["gpg", "--batch", "--passphrase", "", "--quick-generate-key", self.uid, "ed25519", "sign", "never"],
                       check=True, capture_output=True)
        subprocess.run(["gpg", "--batch", "--passphrase", "", "--quick-generate-key", self.other_uid, "ed25519", "sign", "never"],
                       check=True, capture_output=True)
        self.pubkey = gpg_root / "trusted.asc"
        self.pubkey.write_bytes(subprocess.check_output(["gpg", "--batch", "--armor", "--export", self.uid]))

    def sign_bytes(self, data, uid=None):
        uid = uid or self.uid
        tmp = Path(self.gpg_tmp.name)
        payload = tmp / "payload.bin"
        sig = tmp / "payload.bin.asc"
        payload.write_bytes(data)
        subprocess.run(["gpg", "--batch", "--yes", "--local-user", uid, "--armor", "--detach-sign", "--output", str(sig), str(payload)],
                       check=True, capture_output=True)
        return sig.read_bytes()

    def exercise(self, failure=None, *, override=False, bad_sig=False):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            version, commit = "0.9.8", "a" * 40
            work = root / "deploy"
            work.mkdir()
            (work / "docker-compose.yml").write_text("old compose")
            (work / ".env").write_text("old private config")
            if override:
                (work / "docker-compose.override.yml").write_text("services:\n  web:\n    build: .\n")
            original_config = (
                '[page]\nnetwork = "mainnet"\n'
                '[source]\nrepository = "https://github.com/example/releases.git"\ngithub_token = "tok"\n'
            )
            (root / "config.toml").write_text(original_config)
            installed = root / "installed-orchestrator"
            installed.write_text("old binary")
            calls = []
            starts = 0
            real_copy = remote.shutil.copy2
            real_replace = remote.os.replace

            archive_name = f"moksha-orchestrator-{version}-{remote.ORCHESTRATOR_TARGET}.tar.gz"
            tar_bytes = orchestrator_tarball(b"new binary")
            checksum_bytes = f"{hashlib.sha256(tar_bytes).hexdigest()}  {archive_name}\n".encode()
            sig_bytes = self.sign_bytes(tar_bytes, uid=self.other_uid if bad_sig else self.uid)
            release_json = json.dumps({
                "assets": [
                    {"name": archive_name, "url": "https://api.github.com/archive"},
                    {"name": archive_name + ".sha256", "url": "https://api.github.com/checksum"},
                    {"name": archive_name + ".asc", "url": "https://api.github.com/sig"},
                ]
            }).encode()

            def mapped(path):
                if str(path) == "/usr/local/bin/moksha-orchestrator":
                    return installed
                if str(path) == "/usr/local/bin/moksha-orchestrator.new":
                    return root / "installed-orchestrator.new"
                return path

            def copy(source, destination):
                return real_copy(mapped(source), mapped(destination))

            def replace(source, destination):
                calls.append(["install"])
                return real_replace(mapped(source), mapped(destination))

            def capture(args, cwd=None, env=None):
                if args[1:] == ["--version"]:
                    return f"moksha-orchestrator {version} ({commit})"
                if args[:5] == ["docker", "compose", "-f", "docker-compose.yml", "config"]:
                    return json.dumps({"name": "moksha-mainnet", "volumes": {"sync-data": {"name": "moksha-mainnet_sync-data"}},
                                       "services": {service: {"build": {"context": "https://github.com/example/releases.git#" + commit}}
                                                    for service in ("web", "sync-server")}})
                if args[:3] == ["docker", "inspect", "--format"]:
                    return "healthy"
                if args[:2] == ["docker", "inspect"]:
                    service = "sync-server" if "sync-server" in args[2] else "web"
                    return json.dumps([{"Image": "sha256:old-" + service,
                                        "Config": {"Image": "moksha-mainnet-" + service},
                                        "State": {"Running": True},
                                        "Mounts": [{"Name": "moksha-mainnet_sync-data", "Destination": "/data"}]}])
                if args[:4] == ["docker", "exec", "moksha-mainnet-web-1", "cat"]:
                    calls.append(["identity-check"])
                    return json.dumps({"commit": "b" * 40 if failure == "identity" else commit, "version": version})
                raise AssertionError(f"Unexpected command: {args}")

            def run(args, cwd=None, env=None):
                nonlocal starts
                calls.append(args)
                if len(args) > 1 and args[1] == "generate":
                    (work / "docker-compose.yml").write_text("new compose")
                    (work / ".env").write_text("new private config")
                if args[:5] == ["docker", "compose", "-f", "docker-compose.yml", "build"] and failure == "build":
                    raise RuntimeError("injected build failure")
                if args[:5] == ["docker", "compose", "-f", "docker-compose.yml", "up"]:
                    starts += 1
                    if failure == "start" and starts == 1:
                        raise RuntimeError("injected partial start failure")

            with patch.object(remote, "github_get", side_effect=[release_json, tar_bytes, checksum_bytes, sig_bytes]), \
                 patch.object(remote, "capture", side_effect=capture), patch.object(remote, "run", side_effect=run), \
                 patch.object(remote, "check_sync"), \
                 patch.object(remote.shutil, "copy2", side_effect=copy), patch.object(remote.os, "replace", side_effect=replace):
                if override:
                    with self.assertRaisesRegex(RuntimeError, "override"):
                        remote.deploy(root, version, commit, "example/releases", self.pubkey)
                    self.assertEqual(calls, [])
                    return 0
                if bad_sig:
                    with self.assertRaisesRegex(RuntimeError, "PGP signature verification failed"):
                        remote.deploy(root, version, commit, "example/releases", self.pubkey)
                    self.assertEqual(calls, [])
                    return 0
                if failure:
                    with self.assertRaises(RuntimeError):
                        remote.deploy(root, version, commit, "example/releases", self.pubkey)
                    self.assertEqual((work / "docker-compose.yml").read_text(), "old compose")
                    self.assertEqual((work / ".env").read_text(), "old private config")
                    self.assertEqual(installed.read_text(), "old binary")
                    for service in ("web", "sync-server"):
                        self.assertIn(["docker", "tag", "sha256:old-" + service, "moksha-mainnet-" + service], calls)
                else:
                    remote.deploy(root, version, commit, "example/releases", self.pubkey)
                    self.assertEqual(installed.read_text(), "new binary")
                    self.assertLess(calls.index(["identity-check"]), calls.index(["install"]))
                    build_cmd = next(c for c in calls if c[:5] == ["docker", "compose", "-f", "docker-compose.yml", "build"])
                    self.assertIn("MOKSHA_RELEASE_REPOSITORY=example/releases", build_cmd)
                    self.assertTrue(any(arg.startswith("MOKSHA_SIGNED_NONCE=") for arg in build_cmd))
                self.assertEqual((root / "config.toml").read_text(), original_config)
                self.assertFalse(any("down" in command or "--volumes" in command for command in calls))
                return starts

    def test_build_failure_restores_files_and_tags_without_restarting(self):
        self.assertEqual(self.exercise("build"), 0)

    def test_partial_start_failure_restarts_old_images(self):
        self.assertEqual(self.exercise("start"), 2)

    def test_wrong_served_identity_rolls_back_started_containers(self):
        self.assertEqual(self.exercise("identity"), 2)

    def test_success_installs_binary_after_identity_check(self):
        self.assertEqual(self.exercise(), 1)

    def test_refuses_to_deploy_when_override_file_exists(self):
        self.assertEqual(self.exercise(override=True), 0)

    def test_refuses_untrusted_orchestrator_signature(self):
        self.assertEqual(self.exercise(bad_sig=True), 0)


if __name__ == "__main__":
    unittest.main()

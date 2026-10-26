import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("remote_deployment", Path(__file__).with_name("remote.py"))
remote = importlib.util.module_from_spec(spec)
spec.loader.exec_module(remote)


class DeploymentRollbackTests(unittest.TestCase):
    def exercise(self, failure=None):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            version, commit = "0.9.8", "a" * 40
            release = root / "releases" / version
            (release / "dist").mkdir(parents=True)
            (release / "dist/moksha-orchestrator").write_text("new binary")
            work = root / "deploy"
            work.mkdir()
            (work / "docker-compose.yml").write_text("old compose")
            (work / ".env").write_text("old private config")
            original_config = '[page]\nnetwork = "mainnet"\n[source]\nrepository = "https://github.com/example/releases.git"\n'
            (root / "config.toml").write_text(original_config)
            installed = root / "installed-orchestrator"
            installed.write_text("old binary")
            calls = []
            starts = 0
            real_copy = remote.shutil.copy2
            real_replace = remote.os.replace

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
                if args[:3] == ["docker", "compose", "config"]:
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
                if args[:3] == ["docker", "compose", "build"] and failure == "build":
                    raise RuntimeError("injected build failure")
                if args[:3] == ["docker", "compose", "up"]:
                    starts += 1
                    if failure == "start" and starts == 1:
                        raise RuntimeError("injected partial start failure")

            with patch.object(remote, "capture", side_effect=capture), patch.object(remote, "run", side_effect=run), \
                 patch.object(remote, "check_sync"), \
                 patch.object(remote.shutil, "copy2", side_effect=copy), patch.object(remote.os, "replace", side_effect=replace):
                if failure:
                    with self.assertRaises(RuntimeError):
                        remote.deploy(root, version, commit, "example/releases")
                    self.assertEqual((work / "docker-compose.yml").read_text(), "old compose")
                    self.assertEqual((work / ".env").read_text(), "old private config")
                    self.assertEqual(installed.read_text(), "old binary")
                    for service in ("web", "sync-server"):
                        self.assertIn(["docker", "tag", "sha256:old-" + service, "moksha-mainnet-" + service], calls)
                else:
                    remote.deploy(root, version, commit, "example/releases")
                    self.assertEqual(installed.read_text(), "new binary")
                    self.assertLess(calls.index(["identity-check"]), calls.index(["install"]))
                    self.assertIn(["docker", "compose", "build", "--build-arg", "MOKSHA_RELEASE_REPOSITORY=example/releases"], calls)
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


if __name__ == "__main__":
    unittest.main()

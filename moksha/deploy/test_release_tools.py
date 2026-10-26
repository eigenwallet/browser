import contextlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch


def load(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


sign = load("sign")
deploy = load("deploy")


class KeychainTests(unittest.TestCase):
    def test_rejects_missing_duplicate_and_unknown_keys(self):
        for text in ["jwt_issuer=x", "jwt_issuer=x\njwt_issuer=y\njwt_secret=z", "jwt_issuer=x\njwt_secret=z\nother=q"]:
            with self.subTest(text=text), self.assertRaises(ValueError):
                sign.credentials(text)

    def test_import_keeps_secret_out_of_arguments_and_output(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "credentials"
            path.write_text("jwt_issuer = test-issuer\njwt_secret: test-secret\n")
            output = io.StringIO()
            with patch.object(sign.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "", "security> ")) as run, contextlib.redirect_stdout(output):
                sign.import_keychain(path)
            args, kwargs = run.call_args
            self.assertEqual(args[0], ["security", "-i"])
            self.assertIn('-T ""', kwargs["input"])
            self.assertNotIn("-U", kwargs["input"])
            self.assertNotIn("test-secret", output.getvalue())
            self.assertTrue(path.is_file())

    def test_failed_interactive_import_is_not_reported_as_success(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "credentials"
            path.write_text("jwt_issuer=x\njwt_secret=y")
            with patch.object(sign.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "", "SecKeychainItemCreateFromContent: duplicate")), self.assertRaises(RuntimeError):
                sign.import_keychain(path)

    def test_denied_keychain_access_stops_signing(self):
        with patch.object(sign.subprocess, "run", return_value=subprocess.CompletedProcess([], 1, "", "denied")), self.assertRaisesRegex(RuntimeError, "denied"):
            sign.keychain_credentials()


class MirrorTests(unittest.TestCase):
    def test_refuses_a_checkout_that_is_not_source_master(self):
        with patch.object(deploy, "git", return_value="b" * 40 + "\trefs/heads/master"), patch.object(deploy, "run") as run, self.assertRaises(RuntimeError):
            deploy.mirror("1.2.3", "a" * 40, "owner/source", "owner/releases")
        run.assert_not_called()

    def test_push_is_atomic_and_uses_explicit_lease(self):
        head, old = "a" * 40, "b" * 40
        with patch.object(deploy, "git", side_effect=[head + "\trefs/heads/master", old + "\trefs/heads/master", "", ""]), patch.object(deploy, "run") as run:
            deploy.mirror("1.2.3", head, "owner/source", "owner/releases")
        command = run.call_args.args[0]
        self.assertIn("--atomic", command)
        self.assertIn("--force-with-lease=refs/heads/master:" + old, command)
        self.assertIn(head + ":refs/heads/master", command)
        self.assertIn("refs/tags/moksha-1.2.3:refs/tags/moksha-1.2.3", command)
        self.assertNotIn("--force", command)

    def test_existing_release_tag_is_not_overwritten(self):
        head = "a" * 40
        with patch.object(deploy, "git", side_effect=[head, "b" * 40, head + "\trefs/tags/moksha-1.2.3"]), patch.object(deploy, "run") as run, self.assertRaises(RuntimeError):
            deploy.mirror("1.2.3", head, "owner/source", "owner/releases")
        run.assert_not_called()


if __name__ == "__main__":
    unittest.main()

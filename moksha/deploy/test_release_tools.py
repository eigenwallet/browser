import argparse
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import urllib.error
import zipfile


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


class SignatureTests(unittest.TestCase):
    """Signs only with throwaway keys in a temporary GNUPGHOME, never with the operator's keyring."""

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="gpg")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        home = self.root / "gnupg"
        home.mkdir(mode=0o700)
        environment = patch.dict(os.environ, {"GNUPGHOME": str(home)})
        environment.start()
        self.addCleanup(environment.stop)
        self.addCleanup(subprocess.run, ["gpgconf", "--kill", "gpg-agent"], env=dict(os.environ), capture_output=True)
        self.key = self.generate("Release <release@example.invalid>")
        self.other = self.generate("Other <other@example.invalid>")
        self.output = self.root / "output"
        self.output.mkdir()

    def generate(self, uid):
        subprocess.run(["gpg", "--batch", "--passphrase", "", "--quick-generate-key", uid, "ed25519", "sign", "never"],
                       check=True, capture_output=True)
        listing = subprocess.check_output(["gpg", "--batch", "--with-colons", "--list-secret-keys", uid],
                                          stderr=subprocess.DEVNULL, text=True)
        return next(line.split(":")[9] for line in listing.splitlines() if line.startswith("fpr:"))

    def package(self, name, files):
        path = self.output / name
        with zipfile.ZipFile(path, "w") as archive:
            for member, content in files.items():
                archive.writestr(member, content)
        return path

    def test_fingerprint_must_be_full_and_uppercase(self):
        self.assertEqual(deploy.fingerprint(self.key), self.key)
        for value in [self.key[-16:], self.key.lower(), self.key[:20] + " " + self.key[20:], "0x" + self.key]:
            with self.subTest(value=value), self.assertRaises(argparse.ArgumentTypeError):
                deploy.fingerprint(value)

    def test_signature_from_requested_key_passes(self):
        path = self.package("eigenwallet-mainnet-1.2.3.xpi", {"wallet.js": "wallet"})
        signature = deploy.sign_detached(path, self.key)
        self.assertEqual(signature, path.with_name(path.name + ".asc"))
        self.assertTrue(signature.read_text().startswith("-----BEGIN PGP SIGNATURE-----"))
        deploy.check_signature(path, signature, self.key)

    def test_signature_from_another_key_is_rejected(self):
        path = self.package("eigenwallet-mainnet-1.2.3.xpi", {"wallet.js": "wallet"})
        signature = deploy.sign_detached(path, self.other)
        with self.assertRaisesRegex(RuntimeError, "another key"):
            deploy.check_signature(path, signature, self.key)

    def test_signature_over_different_bytes_is_rejected(self):
        path = self.package("eigenwallet-mainnet-1.2.3.xpi", {"wallet.js": "wallet"})
        signature = deploy.sign_detached(path, self.key)
        self.package(path.name, {"wallet.js": "different wallet"})
        with self.assertRaisesRegex(RuntimeError, "not valid"):
            deploy.check_signature(path, signature, self.key)

    def test_signature_from_revoked_key_is_rejected(self):
        path = self.package("eigenwallet-mainnet-1.2.3.xpi", {"wallet.js": "wallet"})
        signature = deploy.sign_detached(path, self.key)
        certificate = Path(os.environ["GNUPGHOME"]) / "openpgp-revocs.d" / (self.key + ".rev")
        revocation = self.root / "revocation.asc"
        revocation.write_text(certificate.read_text().replace(":-----BEGIN", "-----BEGIN"))
        subprocess.run(["gpg", "--batch", "--import", str(revocation)], check=True, capture_output=True)
        with self.assertRaisesRegex(RuntimeError, "revoked or expired"):
            deploy.check_signature(path, signature, self.key)

    def test_signature_from_expired_key_is_rejected(self):
        past = ["--faked-system-time", "20200101T000000"]
        subprocess.run(["gpg", "--batch", *past, "--passphrase", "", "--quick-generate-key", "Expired <expired@example.invalid>",
                        "ed25519", "sign", "1d"], check=True, capture_output=True)
        listing = subprocess.check_output(["gpg", "--batch", "--with-colons", "--list-secret-keys", "expired@example.invalid"],
                                          stderr=subprocess.DEVNULL, text=True)
        expired = next(line.split(":")[9] for line in listing.splitlines() if line.startswith("fpr:"))
        path = self.package("eigenwallet-mainnet-1.2.3.xpi", {"wallet.js": "wallet"})
        signature = path.with_name(path.name + ".asc")
        subprocess.run(["gpg", "--batch", *past, "--local-user", expired, "--armor", "--detach-sign", "--output", str(signature), str(path)],
                       check=True, capture_output=True)
        with self.assertRaisesRegex(RuntimeError, "revoked or expired"):
            deploy.check_signature(path, signature, expired)

    def publish(self, key):
        version, commit = "1.2.3", "a" * 40
        files = {"manifest.json": json.dumps({"version": version}), "build-info.json": json.dumps({"version": version, "commit": commit})}
        self.package(f"moksha-mainnet-{version}-unsigned.xpi", files)
        signed = self.package("signed.xpi", files | {"META-INF/cose.sig": "signature"})
        args = argparse.Namespace(signed=signed, signing_key=key, output=self.output, network="mainnet", repository="owner/releases")
        real = subprocess.run
        commands = []

        def fake(command, **kwargs):
            if command[0] == "gpg":
                return real(command, **kwargs)
            commands.append(command)
            return subprocess.CompletedProcess(command, 0, json.dumps({"draft": True}), "")
        with patch.object(deploy, "git", return_value=commit + "\trefs/tags/moksha-1.2.3"), \
                patch.object(deploy.subprocess, "check_output", return_value="notes"), \
                patch.object(deploy.subprocess, "run", side_effect=fake):
            deploy.publish(args, version, commit)
        return commands

    def test_publish_uploads_signature_with_package(self):
        commands = self.publish(self.key)
        package = self.output / "eigenwallet-mainnet-1.2.3.xpi"
        upload = next(command for command in commands if command[:3] == ["gh", "release", "upload"])
        self.assertIn(str(package), upload)
        self.assertIn(str(package) + ".asc", upload)
        deploy.check_signature(package, Path(str(package) + ".asc"), self.key)

    def test_publish_without_the_requested_secret_key_uploads_nothing(self):
        with self.assertRaises(subprocess.CalledProcessError):
            self.publish("0" * 40)
        self.assertFalse((self.output / "eigenwallet-mainnet-1.2.3.xpi.asc").exists())

    def verify(self, signature):
        name = "eigenwallet-mainnet-1.2.3.xpi"
        package = self.package(name, {"wallet.js": "wallet"})
        site = {"/build-info.json?release=1.2.3": json.dumps({"commit": "a" * 40, "version": "1.2.3"}).encode(),
                "/" + name: package.read_bytes(), "/" + name + ".asc": signature(package), "/": b""}

        def urlopen(request, timeout):
            path = request.full_url.removeprefix("https://site.invalid")
            if path not in site:
                raise urllib.error.HTTPError(request.full_url, 400 if path.startswith("/sync/") else 404, "", {}, None)
            return contextlib.nullcontext(io.BytesIO(site[path]))
        args = argparse.Namespace(site_url="https://site.invalid", network="mainnet", output=self.output, signing_key=self.key)
        with patch.object(deploy.urllib.request, "urlopen", side_effect=urlopen), contextlib.redirect_stdout(io.StringIO()):
            deploy.verify(args, "1.2.3", "a" * 40)

    def test_verify_checks_the_public_signature(self):
        self.verify(lambda package: deploy.sign_detached(package, self.key).read_bytes())
        self.assertEqual(json.loads((self.output / "verification.json").read_text())["signing_key"], self.key)

    def test_verify_rejects_a_public_signature_over_other_bytes(self):
        other = self.package("other.xpi", {"wallet.js": "other wallet"})
        with self.assertRaisesRegex(RuntimeError, "not valid"):
            self.verify(lambda package: deploy.sign_detached(other, self.key).read_bytes())
        self.assertFalse((self.output / "verification.json").exists())


if __name__ == "__main__":
    unittest.main()

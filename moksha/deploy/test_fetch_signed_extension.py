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
import zipfile

spec = importlib.util.spec_from_file_location("fetch_signed", Path(__file__).with_name("fetch-signed-extension.py"))
fetch_signed = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fetch_signed)
VERSION = json.loads((Path(__file__).parents[1] / "web/package.json").read_text())["version"]


def archive(files):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as package:
        for name, content in files.items():
            package.writestr(name, content)
    return output.getvalue()


class SignedExtensionTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="gpg")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.site = self.root / "www"
        self.packages = self.root / "packages"
        self.site.mkdir()
        self.packages.mkdir()
        self.token = self.root / "token"
        self.token.write_text("test-token")

        home = self.root / "gnupg"
        home.mkdir(mode=0o700)
        environment = patch.dict(os.environ, {"GNUPGHOME": str(home)})
        environment.start()
        self.addCleanup(environment.stop)
        self.addCleanup(subprocess.run, ["gpgconf", "--kill", "gpg-agent"], env=dict(os.environ), capture_output=True)
        self.key_uid = "Release <release@example.invalid>"
        self.other_uid = "Other <other@example.invalid>"
        subprocess.run(["gpg", "--batch", "--passphrase", "", "--quick-generate-key", self.key_uid, "ed25519", "sign", "never"],
                       check=True, capture_output=True)
        subprocess.run(["gpg", "--batch", "--passphrase", "", "--quick-generate-key", self.other_uid, "ed25519", "sign", "never"],
                       check=True, capture_output=True)
        self.pubkey = self.root / "trusted.asc"
        self.pubkey.write_bytes(subprocess.check_output(["gpg", "--batch", "--armor", "--export", self.key_uid]))

    def sign_bytes(self, data, uid=None):
        uid = uid or self.key_uid
        payload = self.root / "payload.bin"
        sig = self.root / "payload.bin.asc"
        payload.write_bytes(data)
        subprocess.run(["gpg", "--batch", "--yes", "--local-user", uid, "--armor", "--detach-sign", "--output", str(sig), str(payload)],
                       check=True, capture_output=True)
        return sig.read_bytes()

    def fetch(self, network, signed_files, *, available=True, signature=True, sig_bytes=None):
        files = {"manifest.json": '{"version":"' + VERSION + '"}', "wallet.js": "wallet"}
        unsigned = self.packages / f"moksha-{network}-{VERSION}-unsigned.xpi"
        unsigned.write_bytes(archive(files))
        name = f"eigenwallet-{network}-{VERSION}.xpi"
        assets = [{"name": name, "url": "https://api.github.com/test-asset"}] if available else []
        if signature:
            assets.append({"name": name + ".asc", "url": "https://api.github.com/test-signature"})
        signed_bytes = archive(signed_files)
        actual_sig = sig_bytes if sig_bytes is not None else self.sign_bytes(signed_bytes)
        responses = [json.dumps({"assets": assets}), signed_bytes, actual_sig]
        with patch.object(fetch_signed, "get", side_effect=responses) as get:
            with contextlib.redirect_stdout(io.StringIO()):
                fetch_signed.main(self.site, self.packages, network, "owner/releases", self.token, self.pubkey)
            self.assertTrue(unsigned.is_file())
            self.assertEqual(sorted(p.name for p in self.site.iterdir()), [name, name + ".asc"])
            self.assertEqual((self.site / (name + ".asc")).read_bytes(), actual_sig)
            self.assertEqual(get.call_args_list[0].args[1], "test-token")
        return self.site / name

    def signed_files(self):
        return {"manifest.json": json.dumps({"version": VERSION}, indent=2), "wallet.js": "wallet", "META-INF/cose.sig": "signature"}

    def test_both_networks_require_matching_signed_packages(self):
        for network in ["mainnet", "testnet"]:
            with self.subTest(network=network):
                signed = self.fetch(network, self.signed_files())
                self.assertIn("META-INF/cose.sig", zipfile.ZipFile(signed).namelist())
                signed.unlink()
                signed.with_name(signed.name + ".asc").unlink()

    def test_missing_release_asset_does_not_publish_unsigned_package(self):
        with self.assertRaisesRegex(SystemExit, "sign this version"):
            self.fetch("testnet", self.signed_files(), available=False)
        self.assertEqual(list(self.site.iterdir()), [])

    def test_missing_pgp_signature_does_not_publish_package(self):
        with self.assertRaisesRegex(SystemExit, "no eigenwallet-testnet-.*\\.xpi\\.asc"):
            self.fetch("testnet", self.signed_files(), signature=False)
        self.assertEqual(list(self.site.iterdir()), [])

    def test_untrusted_pgp_signature_does_not_publish_package(self):
        signed_bytes = archive(self.signed_files())
        bad_sig = self.sign_bytes(signed_bytes, uid=self.other_uid)
        with self.assertRaisesRegex(SystemExit, "PGP signature verification failed"):
            self.fetch("mainnet", self.signed_files(), sig_bytes=bad_sig)
        self.assertEqual(list(self.site.iterdir()), [])

    def test_missing_signature_does_not_publish_package(self):
        files = self.signed_files()
        del files["META-INF/cose.sig"]
        with self.assertRaisesRegex(SystemExit, "no Mozilla signature"):
            self.fetch("mainnet", files)
        self.assertEqual(list(self.site.iterdir()), [])

    def test_changed_contents_do_not_publish_package(self):
        files = self.signed_files()
        files["wallet.js"] = "different wallet"
        with self.assertRaisesRegex(SystemExit, "differs from this build"):
            self.fetch("mainnet", files)
        self.assertEqual(list(self.site.iterdir()), [])

    def test_missing_token_does_not_retry_without_authentication(self):
        self.token.unlink()
        with patch.object(fetch_signed, "get") as get:
            with self.assertRaises(FileNotFoundError):
                fetch_signed.main(self.site, self.packages, "testnet", "owner/releases", self.token, self.pubkey)
            get.assert_not_called()
        self.assertEqual(list(self.site.iterdir()), [])


if __name__ == "__main__":
    unittest.main()

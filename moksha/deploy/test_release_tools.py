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


class AmoMetadataTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.listing = Path(temporary.name) / "amo-listing.json"
        self.write({
            "summary": {"en-US": "Swap"},
            "categories": {"firefox": ["privacy-security"]},
            "version": {"license": "GPL-3.0-only"},
            "privacy_policy": {"en-US": "# Privacy policy\n"},
        })
        replacement = patch.object(sign, "LISTING", self.listing)
        replacement.start()
        self.addCleanup(replacement.stop)

    def write(self, listing):
        self.listing.write_text(json.dumps(listing))

    def test_unlisted_sends_only_the_approval_notes(self):
        for network in ["mainnet", "testnet"]:
            metadata = sign.amo_metadata("1.2.3", "unlisted", network)
            self.assertEqual(list(metadata), ["version"])
            self.assertEqual(list(metadata["version"]), ["approval_notes"])
            self.assertLessEqual(len(metadata["version"]["approval_notes"]), 3000)
            self.assertNotIn("CHANGELOG.md", metadata["version"]["approval_notes"])

    def test_listed_merges_the_listing_and_omits_privacy_policy(self):
        metadata = sign.amo_metadata("1.2.3", "listed", "mainnet")
        self.assertEqual(metadata["summary"], {"en-US": "Swap"})
        self.assertEqual(metadata["categories"], {"firefox": ["privacy-security"]})
        self.assertEqual(metadata["version"]["license"], "GPL-3.0-only")
        self.assertNotIn("privacy_policy", metadata)

    def test_listed_testnet_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "mainnet"):
            sign.amo_metadata("1.2.3", "listed", "testnet")

    def test_listed_refuses_a_todo_in_the_listing_or_policy(self):
        for listing in [
            {"support_email": {"en-US": "TODO: support email"}, "privacy_policy": {"en-US": "# Policy\n"}},
            {"categories": {"firefox": ["TODO"]}, "privacy_policy": {"en-US": "# Policy\n"}},
            {"summary": {"en-US": "Swap"}, "privacy_policy": {"en-US": "## Contact\n\nTODO\n"}},
        ]:
            self.write(listing)
            with self.subTest(listing=listing), self.assertRaisesRegex(ValueError, "TODO"):
                sign.amo_metadata("1.2.3", "listed", "mainnet")

    def test_bad_listing_stops_signing_before_git_and_amo(self):
        self.write({"support_url": {"en-US": "TODO"}, "privacy_policy": {"en-US": "# Policy\n"}})
        with patch.object(sign.subprocess, "check_output") as check_output, \
                patch.object(sign, "keychain_credentials") as keychain, self.assertRaises(ValueError):
            sign.sign(Path("unused.xpi"), Path("unused"), "a" * 40, "mainnet", "listed")
        check_output.assert_not_called()
        keychain.assert_not_called()

    def test_token_is_a_short_lived_hs256_jwt(self):
        token = sign.amo_token({"jwt_issuer": "user:1", "jwt_secret": "secret"})
        header, payload, signature = token.split(".")
        expected = sign.hmac.new(b"secret", f"{header}.{payload}".encode(), sign.hashlib.sha256).digest()
        self.assertEqual(sign.base64.urlsafe_b64decode(signature + "=" * (-len(signature) % 4)), expected)
        claims = json.loads(sign.base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        self.assertEqual(claims["iss"], "user:1")
        self.assertLessEqual(claims["exp"] - claims["iat"], 300)
        self.assertNotIn("secret", token)

    def test_privacy_policy_is_patched_on_the_extension(self):
        with patch.object(sign.urllib.request, "urlopen", return_value=contextlib.nullcontext()) as urlopen:
            sign.set_privacy_policy({"jwt_issuer": "user:1", "jwt_secret": "secret"})
        request = urlopen.call_args.args[0]
        self.assertEqual(request.get_method(), "PATCH")
        self.assertEqual(request.full_url, "https://addons.mozilla.org/api/v5/addons/addon/moksha%40eigenwallet.org/eula_policy/")
        self.assertTrue(request.get_header("Authorization").startswith("JWT "))
        self.assertEqual(json.loads(request.data), {"privacy_policy": {"en-US": "# Privacy policy\n"}})

    def test_extension_ids_match_network(self):
        self.assertEqual(sign.EXTENSION_IDS["mainnet"], "moksha@eigenwallet.org")
        self.assertEqual(sign.EXTENSION_IDS["testnet"], "moksha-testnet@eigenwallet.org")


def amo_version(channel, status):
    return io.BytesIO(json.dumps({"channel": channel, "file": {"status": status, "url": "https://addons.example/file.xpi"}}).encode())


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

    def run_release(self, mainnet_channel, responses=None):
        """Run release() with fake builds, a fake AMO and fake git and gh. Returns the commands it ran."""
        version, commit = "1.2.3", "a" * 40
        source = self.root / "source"
        web_ext = source / "node_modules/.bin/web-ext"
        web_ext.parent.mkdir(parents=True, exist_ok=True)
        web_ext.touch()
        if responses is None:
            responses = [urllib.error.HTTPError("", 404, "Not Found", None, io.BytesIO()) for _ in deploy.NETWORKS]
        args = argparse.Namespace(repository="owner/releases", version=version, commit=commit, signing_key=self.key, output=self.output,
                                  mainnet_channel=mainnet_channel, website_repository="owner/releases")
        commands = self.commands = []
        real_run = subprocess.run

        def fake_build_ext(src, out, network, ver, sha):
            files = {
                "manifest.json": json.dumps({"version": ver, "browser_specific_settings": {"gecko": {"id": sign.EXTENSION_IDS[network]}}}),
                "build-info.json": json.dumps({"version": ver, "commit": sha}),
            }
            return self.package(f"moksha-{network}-{ver}-unsigned.xpi", files)

        def fake_sign(pkg, out, sha, network, channel, **kwargs):
            self.assertEqual(channel, mainnet_channel if network == "mainnet" else "unlisted")
            if channel == "listed":
                return None
            files = {
                "manifest.json": json.dumps({"version": version, "browser_specific_settings": {"gecko": {"id": sign.EXTENSION_IDS[network]}}}),
                "build-info.json": json.dumps({"version": version, "commit": sha}),
                "META-INF/cose.sig": "sig",
            }
            return self.package(f"amo-{network}.xpi", files)

        def fake_orch(src, out, ver, sha):
            arc = out / f"moksha-orchestrator-{ver}-{deploy.ORCHESTRATOR_TARGET}.tar.gz"
            arc.write_bytes(b"tar")
            chk = out / (arc.name + ".sha256")
            chk.write_text("00  " + arc.name + "\n")
            return arc, chk

        def fake_run(command, **kwargs):
            if command[0] == "gpg":
                return real_run(command, **kwargs)
            commands.append(command)
            return subprocess.CompletedProcess(command, 0)

        fake_sign_mod = argparse.Namespace(
            sign=fake_sign,
            AMO_API=sign.AMO_API,
            amo_token=sign.amo_token,
            EXTENSION_IDS=sign.EXTENSION_IDS,
            keychain_credentials=lambda: {"jwt_issuer": "iss", "jwt_secret": "sec"},
        )
        fetch_mod = deploy.load_module(Path(__file__).with_name("fetch-signed-extension.py"), "fetch_signed_extension")

        def load_side_effect(path, name):
            return fake_sign_mod if name == "moksha_sign" else fetch_mod

        with patch.object(deploy, "check_release_state", return_value=(False, False)), \
             patch.object(deploy, "git", side_effect=["", "- feat: thing (aaaaaaa)"]), \
             patch.object(deploy, "prepare_source", return_value=source), \
             patch.object(deploy, "check_repo_version"), \
             patch.object(deploy, "preflight"), \
             patch.object(deploy, "load_module", side_effect=load_side_effect), \
             patch.object(deploy, "build_extension", side_effect=fake_build_ext), \
             patch.object(deploy.urllib.request, "urlopen", side_effect=responses), \
             patch.object(deploy, "build_orchestrator", side_effect=fake_orch), \
             patch.object(deploy, "ROOT", source), \
             patch.object(deploy.subprocess, "run", side_effect=fake_run), \
             contextlib.redirect_stdout(io.StringIO()):
            deploy.release(args)
        return commands

    def test_release_builds_signs_tags_and_publishes_both_networks(self):
        version = "1.2.3"
        commands = self.run_release("unlisted")

        tag_cmd = next(c for c in commands if c[:2] == ["git", "tag"])
        self.assertIn("-s", tag_cmd)
        self.assertIn(self.key, tag_cmd)
        upload = next(c for c in commands if c[:3] == ["gh", "release", "upload"])
        for net in ("mainnet", "testnet"):
            self.assertIn(str(self.output / f"eigenwallet-{net}-{version}.xpi"), upload)
            self.assertIn(str(self.output / f"eigenwallet-{net}-{version}.xpi.asc"), upload)
        orch = str(self.output / f"moksha-orchestrator-{version}-{deploy.ORCHESTRATOR_TARGET}.tar.gz")
        self.assertIn(orch, upload)
        self.assertIn(orch + ".asc", upload)
        self.assertIn("- feat: thing (aaaaaaa)", (self.output / "release-notes.md").read_text())
        publish = next(i for i, c in enumerate(commands) if c[:3] == ["gh", "release", "edit"])
        dispatch = next(i for i, c in enumerate(commands) if c[:3] == ["gh", "workflow", "run"])
        self.assertLess(publish, dispatch)
        self.assertEqual(commands[dispatch], ["gh", "workflow", "run", "moksha-website.yml", "-R", "owner/releases", "--ref", "master"])

    def test_listed_mainnet_stops_before_tag_and_publish_until_amo_signs(self):
        with self.assertRaisesRegex(SystemExit, "mainnet"):
            self.run_release("listed")
        self.assertEqual(self.commands, [])
        self.assertTrue((self.output / "eigenwallet-testnet-1.2.3.xpi").is_file())
        self.assertFalse((self.output / "eigenwallet-mainnet-1.2.3.xpi").exists())

    def test_version_in_amo_review_is_not_submitted_again(self):
        with self.assertRaisesRegex(SystemExit, "mainnet, testnet"):
            self.run_release("listed", [amo_version("listed", "unreviewed"), amo_version("unlisted", "unreviewed")])
        self.assertEqual(self.commands, [])

    def test_cached_unlisted_release_cannot_be_published_as_listed(self):
        self.run_release("unlisted")
        with self.assertRaisesRegex(RuntimeError, "unlisted channel, expected listed"):
            self.run_release("listed", [amo_version("unlisted", "public")])
        self.assertEqual(self.commands, [])

    def test_listed_release_resumes_after_approval(self):
        with self.assertRaisesRegex(SystemExit, "mainnet"):
            self.run_release("listed")
        mainnet = self.output / "eigenwallet-mainnet-1.2.3.xpi"
        testnet = self.output / "eigenwallet-testnet-1.2.3.xpi"
        unsigned = self.output / "moksha-mainnet-1.2.3-unsigned.xpi"
        with self.assertRaisesRegex(ValueError, "missing the Mozilla signature"):
            self.run_release("listed", [amo_version("listed", "public"), io.BytesIO(unsigned.read_bytes())])
        self.assertFalse(mainnet.exists())
        self.assertEqual(self.commands, [])

        signed = io.BytesIO(unsigned.read_bytes())
        with zipfile.ZipFile(signed, "a") as archive:
            archive.writestr("META-INF/cose.sig", "sig")
        commands = self.run_release("listed", [
            amo_version("listed", "public"), io.BytesIO(signed.getvalue()),
            amo_version("unlisted", "public"), io.BytesIO(testnet.read_bytes()),
        ])
        self.assertEqual(mainnet.read_bytes(), signed.getvalue())
        self.assertTrue(any(c[:3] == ["gh", "release", "edit"] for c in commands))

    def test_release_fails_fast_when_tag_points_to_other_commit(self):
        args = argparse.Namespace(repository="owner/releases", version="1.2.3", commit="a" * 40, signing_key=self.key, output=self.output)
        with patch.object(deploy, "git", return_value="b" * 40 + "\trefs/tags/moksha-1.2.3"), \
             self.assertRaisesRegex(RuntimeError, "already points to"):
            deploy.release(args)

    def verify(self, signature):
        name = "eigenwallet-mainnet-1.2.3.xpi"
        package = self.package(name, {"wallet.js": "wallet"})
        site = {"/build-info.json?release=1.2.3": json.dumps({"commit": "a" * 40, "version": "1.2.3"}).encode(),
                "/" + name: package.read_bytes(), "/" + name + ".asc": signature(package), "/": b""}

        def urlopen(request, timeout):
            path = request.full_url.removeprefix("https://site.invalid")
            if path not in site:
                raise urllib.error.HTTPError(request.full_url, 400 if path.startswith("/sync/") else 404, "", {}, io.BytesIO())
            return contextlib.nullcontext(io.BytesIO(site[path]))
        args = argparse.Namespace(version="1.2.3", commit="a" * 40, site_url="https://site.invalid",
                                  network="mainnet", output=self.output, signing_key=self.key)
        with patch.object(deploy.urllib.request, "urlopen", side_effect=urlopen), contextlib.redirect_stdout(io.StringIO()):
            deploy.verify(args)

    def test_verify_checks_the_public_signature(self):
        self.verify(lambda package: deploy.sign_detached(package, self.key).read_bytes())
        self.assertEqual(json.loads((self.output / "verification-mainnet.json").read_text())["signing_key"], self.key)

    def test_verify_rejects_a_public_signature_over_other_bytes(self):
        other = self.package("other.xpi", {"wallet.js": "other wallet"})
        with self.assertRaisesRegex(RuntimeError, "not valid"):
            self.verify(lambda package: deploy.sign_detached(other, self.key).read_bytes())
        self.assertFalse((self.output / "verification-mainnet.json").exists())



class AmoFetchTests(unittest.TestCase):
    keys = {"jwt_issuer": "user:1", "jwt_secret": "secret"}
    version_url = "https://addons.mozilla.org/api/v5/addons/addon/moksha%40eigenwallet.org/versions/v1.2.3/"

    def fetch(self, responses):
        with tempfile.TemporaryDirectory() as tmp:
            destination = Path(tmp) / "signed.xpi"
            with patch.object(deploy.urllib.request, "urlopen", side_effect=responses) as urlopen:
                state = deploy.fetch_amo_signed(sign, self.keys, "mainnet", "1.2.3", "listed", destination)
            content = destination.read_bytes() if destination.exists() else None
        return state, content, [call.args[0] for call in urlopen.call_args_list]

    def test_version_unknown_to_amo_is_missing(self):
        missing = urllib.error.HTTPError(self.version_url, 404, "Not Found", None, io.BytesIO())
        state, content, requests = self.fetch([missing])
        self.assertEqual((state, content), ("missing", None))
        self.assertEqual(requests[0].full_url, self.version_url)
        self.assertTrue(requests[0].get_header("Authorization").startswith("JWT "))

    def test_unsigned_version_is_pending_and_not_downloaded(self):
        version = amo_version("listed", "unreviewed")
        state, content, requests = self.fetch([version])
        self.assertEqual((state, content), ("pending", None))
        self.assertEqual(len(requests), 1)

    def test_disabled_version_requires_a_new_version(self):
        with self.assertRaisesRegex(RuntimeError, "disabled mainnet 1.2.3.*new version"):
            self.fetch([amo_version("listed", "disabled")])

    def test_unknown_status_stops_release(self):
        with self.assertRaisesRegex(RuntimeError, "Unexpected AMO status"):
            self.fetch([amo_version("listed", "unknown")])

    def test_signed_version_is_downloaded(self):
        version = amo_version("listed", "public")
        state, content, requests = self.fetch([version, io.BytesIO(b"signed bytes")])
        self.assertEqual((state, content), ("signed", b"signed bytes"))
        self.assertEqual(requests[1].full_url, "https://addons.example/file.xpi")

    def test_other_amo_errors_are_not_hidden(self):
        with self.assertRaises(urllib.error.HTTPError):
            self.fetch([urllib.error.HTTPError(self.version_url, 503, "Service Unavailable", None, io.BytesIO())])


if __name__ == "__main__":
    unittest.main()

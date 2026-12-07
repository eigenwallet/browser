#!/usr/bin/env python3
"""Add the matching Mozilla-signed extension to the website.

    fetch-signed-extension.py SITE_DIR PACKAGE_DIR NETWORK REPOSITORY TOKEN_FILE SIGNING_KEY_FILE

The signed package is the release asset `eigenwallet-<network>-<version>.xpi` of
the tag `moksha-<version>`. It must contain exactly the files of the package
this build just produced, plus Mozilla's `META-INF/` signature. The build is
reproducible across hosts, so any other difference means the release does not
belong to this source, and the build fails.

The site also serves the maintainer's detached PGP signature
`eigenwallet-<network>-<version>.xpi.asc` from the same release, verified with
`gpgv` against `SIGNING_KEY_FILE` before either file is written to the site.
"""
import base64
import io
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import urllib.request
import zipfile


def fail(message):
    sys.exit(f"fetch-signed-extension.py: {message}")


def dearmor_pgp_key(armored):
    """Convert an ASCII-armored OpenPGP public key into binary keyring bytes."""
    lines = armored.splitlines()
    try:
        start = next(i for i, line in enumerate(lines) if line.startswith("-----BEGIN PGP PUBLIC KEY BLOCK-----"))
        end = next(i for i in range(start + 1, len(lines)) if lines[i].startswith("-----END PGP PUBLIC KEY BLOCK-----"))
    except StopIteration:
        fail("signing key file is not an ASCII-armored PGP public key")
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
        fail("signing key file contains no key data")
    try:
        return base64.b64decode("".join(body), validate=True)
    except ValueError as error:
        fail(f"signing key file has invalid base64: {error}")


def verify_pgp_signature(payload, signature, key_file):
    key_bytes = dearmor_pgp_key(pathlib.Path(key_file).read_text())
    with tempfile.TemporaryDirectory() as directory:
        root = pathlib.Path(directory)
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
        fail("PGP signature verification failed: " + result.stderr.strip())
    status = [fields for line in result.stdout.splitlines() if line.startswith("[GNUPG:] ") and (fields := line.split()[1:])]
    stale = {"SIGEXPIRED", "EXPSIG", "EXPKEYSIG", "REVKEYSIG"} & {f[0] for f in status}
    if stale:
        fail("PGP signature or signing key is revoked or expired: " + ", ".join(sorted(stale)))
    good = [f for f in status if f[0] == "GOODSIG"]
    valid = [f for f in status if f[0] == "VALIDSIG"]
    if len(good) != 1 or len(valid) != 1:
        fail("PGP signature must have exactly one valid signature")


class DropAuthOnRedirect(urllib.request.HTTPRedirectHandler):
    """Asset downloads redirect to pre-signed storage, which rejects a token."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new is not None:
            new.remove_header("Authorization")
        return new


def get(url, token, accept):
    request = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": accept,
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    opener = urllib.request.build_opener(DropAuthOnRedirect)
    with opener.open(request, timeout=60) as response:
        return response.read()


def contents(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        return {
            name: archive.read(name)
            for name in archive.namelist()
            if not name.endswith("/") and not name.startswith("META-INF/")
        }


def main(site, packages, network, repository, token_file, signing_key_file):
    if network not in {"mainnet", "testnet"}:
        fail("network must be mainnet or testnet")
    site = pathlib.Path(site)
    version = json.loads((pathlib.Path(__file__).parents[1] / "web/package.json").read_text())["version"]
    unsigned = pathlib.Path(packages) / f"moksha-{network}-{version}-unsigned.xpi"
    signed_name = f"eigenwallet-{network}-{version}.xpi"
    token = pathlib.Path(token_file).read_text().strip()
    if not token:
        fail(f"{token_file} is empty")

    tag = f"moksha-{version}"
    release = json.loads(get(f"https://api.github.com/repos/{repository}/releases/tags/{tag}", token, "application/vnd.github+json"))
    asset = next((a for a in release["assets"] if a["name"] == signed_name), None)
    if asset is None:
        fail(f"release {tag} has no {signed_name}; sign this version before deploying it")
    signature_asset = next((a for a in release["assets"] if a["name"] == signed_name + ".asc"), None)
    if signature_asset is None:
        fail(f"release {tag} has no {signed_name}.asc; publish it with deploy.py release")
    signed = get(asset["url"], token, "application/octet-stream")

    built, release_files = contents(unsigned.read_bytes()), contents(signed)
    with zipfile.ZipFile(io.BytesIO(signed)) as archive:
        if "META-INF/cose.sig" not in archive.namelist():
            fail(f"{signed_name} of {tag} has no Mozilla signature")
    if built.keys() != release_files.keys():
        fail(f"{signed_name} has different files than this build: {sorted(built.keys() ^ release_files.keys())}")
    for name, data in built.items():
        same = (
            json.loads(data) == json.loads(release_files[name])
            if name == "manifest.json"
            else data == release_files[name]
        )
        if not same:
            fail(f"{name} in {signed_name} differs from this build")

    signature = get(signature_asset["url"], token, "application/octet-stream")
    verify_pgp_signature(signed, signature, signing_key_file)
    (site / signed_name).write_bytes(signed)
    (site / (signed_name + ".asc")).write_bytes(signature)
    print(f"Serving {signed_name} from {tag}, verified against this build and PGP key")


if __name__ == "__main__":
    main(*sys.argv[1:])

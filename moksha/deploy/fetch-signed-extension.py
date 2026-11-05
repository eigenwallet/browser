#!/usr/bin/env python3
"""Add the matching Mozilla-signed extension to the website.

    fetch-signed-extension.py SITE_DIR PACKAGE_DIR NETWORK REPOSITORY TOKEN_FILE

The signed package is the release asset `eigenwallet-<network>-<version>.xpi` of
the tag `moksha-<version>`. It must contain exactly the files of the package
this build just produced, plus Mozilla's `META-INF/` signature. The build is
reproducible across hosts, so any other difference means the release does not
belong to this source, and the build fails.

The site also serves the maintainer's detached PGP signature
`eigenwallet-<network>-<version>.xpi.asc` from the same release, so people can
check the file by hand. `deploy.py publish` makes it and `deploy.py verify`
checks it.
"""
import io
import json
import pathlib
import sys
import urllib.request
import zipfile


def fail(message):
    sys.exit(f"fetch-signed-extension.py: {message}")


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


def main(site, packages, network, repository, token_file):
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
        fail(f"release {tag} has no {signed_name}.asc; publish it with deploy.py publish")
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
    (site / signed_name).write_bytes(signed)
    (site / (signed_name + ".asc")).write_bytes(signature)
    print(f"Serving {signed_name} from {tag}, verified against this build")


if __name__ == "__main__":
    main(*sys.argv[1:])

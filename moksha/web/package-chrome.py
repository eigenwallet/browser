#!/usr/bin/env python3
"""Zip the built Chrome extension, to unpack or to upload to the Web Store."""
import hashlib
import json
import pathlib
import sys
import zipfile

NETWORKS = {"Eigenwallet": "mainnet", "Eigenwallet Testnet": "testnet"}


def package(extension: pathlib.Path, output_dir: pathlib.Path) -> pathlib.Path:
    manifest = json.loads((extension / "manifest.json").read_text())
    if manifest["manifest_version"] != 3:
        raise ValueError("The Chrome extension must be Manifest V3")
    network = NETWORKS[manifest["name"]]
    if not (extension / "moksha_engine_bg.wasm").is_file():
        raise ValueError("The extension's wallet engine is missing")
    if not (extension / "service-worker.js").is_file():
        raise ValueError("The extension's service worker is missing")
    if not (extension / "offscreen.html").is_file():
        raise ValueError("The extension's offscreen document is missing")
    output = output_dir / f'moksha-chrome-{network}-{manifest["version"]}.zip'
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path in sorted(extension.rglob("*")):
            if not path.is_file():
                continue
            if path.name in {"agent-bridge.js", ".env"}:
                raise ValueError(f"Forbidden extension asset: {path.name}")
            if path.name.endswith(".debug.wasm"):
                raise ValueError(f"Debug info must not ship: {path.name}")
            entry = zipfile.ZipInfo(path.relative_to(extension).as_posix())
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, path.read_bytes(), compresslevel=9)
    with zipfile.ZipFile(output) as archive:
        corrupt = archive.testzip()
        if corrupt is not None:
            raise ValueError(f"Corrupt extension asset: {corrupt}")
    checksum = hashlib.sha256(output.read_bytes()).hexdigest()
    output.with_suffix(".zip.sha256").write_text(f"{checksum}  {output.name}\n")
    print(f"Packaged {output.name} ({output.stat().st_size} bytes)")
    return output


if __name__ == "__main__":
    package(pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]))

#!/usr/bin/env python3
"""Package the built extension beside its matching website download page."""
import hashlib
import json
import pathlib
import sys
import zipfile


def package(extension: pathlib.Path, website: pathlib.Path) -> pathlib.Path:
    manifest = json.loads((extension / "manifest.json").read_text())
    addon_id = manifest["browser_specific_settings"]["gecko"]["id"]
    networks = {"moksha@eigenwallet.org": "mainnet", "moksha-testnet@eigenwallet.org": "testnet"}
    network = networks[addon_id]
    if not (extension / "moksha_engine_bg.wasm").is_file():
        raise ValueError("The extension's wallet engine is missing")
    output = website / f'moksha-{network}-{manifest["version"]}-unsigned.xpi'
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path in sorted(extension.rglob("*")):
            if not path.is_file():
                continue
            if path.name in {"agent-bridge.js", ".env"}:
                raise ValueError(f"Forbidden extension asset: {path.name}")
            entry = zipfile.ZipInfo(path.relative_to(extension).as_posix())
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, path.read_bytes(), compresslevel=9)
    with zipfile.ZipFile(output) as archive:
        corrupt = archive.testzip()
        if corrupt is not None:
            raise ValueError(f"Corrupt extension asset: {corrupt}")
    checksum = hashlib.sha256(output.read_bytes()).hexdigest()
    output.with_suffix(".xpi.sha256").write_text(f"{checksum}  {output.name}\n")
    print(f"Packaged {output.name} ({output.stat().st_size} bytes)")
    return output


if __name__ == "__main__":
    package(pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]))

#!/usr/bin/env python3
"""Serve the built browser taker, compressed.

`python3 -m http.server` does not compress anything, which for this directory
is the difference between a 13.6 MB download and about 4.6 MB: the wasm module
alone is 12.2 MB raw and 4.2 MB gzipped. Measured against the hosted demo, the
uncompressed transfer was the single largest cost a visitor paid — far larger
than anything an optimiser pass could recover (`wasm-opt -Oz` removes 12% of the
raw bytes and 0.5% of the compressed ones).

Nothing here is production hosting. It is the smallest thing that makes the
demo honest about what a real static host would send.

Usage:  serve.py [port] [directory] [mount-path]
"""

import gzip
import os
import sys
from functools import lru_cache
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

MIN_COMPRESS_BYTES = 1024

WITHHELD = {"agent-bridge.js"}

COMPRESSIBLE = {
    ".wasm",
    ".js",
    ".css",
    ".html",
    ".json",
    ".svg",
    ".map",
    ".txt",
}


@lru_cache(maxsize=64)
def _compressed(path: str, mtime: float, size: int) -> bytes:
    """gzip `path`, keyed on the identity of the file at the time of the call.

    The mtime and size are part of the key rather than decoration: `just
    swap-wasm` rewrites this directory in place, so a cache keyed on the path
    alone would serve the previous build forever. That failure mode is not
    hypothetical — a stale bundle cost an hour of this project's time when a
    browser cache did the same thing.
    """
    del mtime, size

    with open(path, "rb") as handle:
        return gzip.compress(handle.read(), 6)


def cache_policy(path: str) -> str:
    """How long a client may keep this file without asking again.

    Two kinds of file, and getting them the same way is what breaks a deploy.

    `assets/` carries a content hash in every filename, so a given URL's bytes
    can never change: cache it for a year. `index.html` names those hashed
    files, so it must never be reused without contacting the server. Recent
    hashed releases remain on disk as a second line of defence for tabs that
    were already loading when a deployment replaced the shell.

    That is not hypothetical: it is what a whole day of redeploys did here. The
    file had no `Cache-Control` at all, and a response without one is subject to
    heuristic caching — the browser invents a lifetime from `Last-Modified` and
    may not revalidate at all.

    The HTML is tiny and uniquely chooses a release, so do not store it at all.
    The larger worker and wasm-bindgen files still use `no-cache`: it means
    "ask first", and their ETag makes an unchanged response a cheap 304.
    """
    request_path = urlsplit(path).path
    if "/assets/" in request_path:
        return "public, max-age=31536000, immutable"

    if request_path.endswith("/") or os.path.basename(request_path) == "index.html":
        return "no-store"

    return "no-cache"


def strip_mount_path(path: str, mount_path: str) -> str:
    """Map an optional public mount path onto the served directory.

    Tailscale removes `/demo` before forwarding to this server, while a Tor
    onion service forwards HTTP unchanged. Accepting both forms lets the same
    build work at either public origin: `/` serves the HTML shell and
    `/demo/assets/...` serves the absolute asset URLs baked into that shell.
    """
    if not mount_path:
        return path

    request_path = urlsplit(path).path
    if request_path == mount_path:
        return "/"
    if request_path.startswith(f"{mount_path}/"):
        return request_path[len(mount_path) :]

    return path


class Handler(SimpleHTTPRequestHandler):

    def __init__(self, *args, mount_path: str = "", **kwargs):
        self.mount_path = mount_path
        super().__init__(*args, **kwargs)

    def translate_path(self, path: str) -> str:
        return super().translate_path(strip_mount_path(path, self.mount_path))

    def end_headers(self):
        """Attach the cache policy to *every* response.

        Not at the point each response is built: this server has three of those
        — the gzip path below, `SimpleHTTPRequestHandler`'s own, and its 304 —
        and `index.html` takes the second, because it is smaller than the
        compression threshold. That is precisely how it ended up as the one
        file with no `Cache-Control`, which is the file where it mattered most.
        """
        if not self._cache_control_sent:
            self._cache_control_sent = True
            self.send_header("Cache-Control", cache_policy(self.path))

        super().end_headers()

    def send_response(self, *args, **kwargs):
        self._cache_control_sent = False
        super().send_response(*args, **kwargs)

    _cache_control_sent = False
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".wasm": "application/wasm",
    }

    def send_head(self):
        path = self.translate_path(self.path)

        if os.path.basename(path) in WITHHELD:
            self.send_error(404, "Not Found")
            return None

        if os.path.isdir(path) or not os.path.isfile(path):
            return super().send_head()

        _, extension = os.path.splitext(path)
        accepted = self.headers.get("Accept-Encoding", "")
        stat = os.stat(path)

        if (
            extension not in COMPRESSIBLE
            or "gzip" not in accepted
            or stat.st_size < MIN_COMPRESS_BYTES
        ):
            return super().send_head()

        body = _compressed(path, stat.st_mtime, stat.st_size)

        etag = f'"{stat.st_mtime_ns:x}-{stat.st_size:x}-gzip"'

        if self.headers.get("If-None-Match") == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Vary", "Accept-Encoding")
            self.end_headers()
            return None

        self.send_response(200)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", cache_policy(path))
        self.send_header("Last-Modified", self.date_time_string(int(stat.st_mtime)))
        self.send_header("X-Uncompressed-Length", str(stat.st_size))
        self.send_header("Vary", "Accept-Encoding")
        self.end_headers()

        from io import BytesIO

        return BytesIO(body)

    def log_message(self, format, *args):
        sys.stderr.write(f"{self.address_string()} {format % args}\n")


def main() -> None:
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8090
    directory = sys.argv[2] if len(sys.argv) > 2 else "www"
    mount_path = sys.argv[3].strip("/") if len(sys.argv) > 3 else ""
    mount_path = f"/{mount_path}" if mount_path else ""

    handler = lambda *args, **kwargs: Handler(
        *args,
        directory=directory,
        mount_path=mount_path,
        **kwargs,
    )
    server = ThreadingHTTPServer(("127.0.0.1", port), handler)

    locations = f"/ and {mount_path}/" if mount_path else "/"
    print(
        f"serving {directory} on http://127.0.0.1:{port}{locations} with gzip",
        flush=True,
    )
    server.serve_forever()


if __name__ == "__main__":
    main()

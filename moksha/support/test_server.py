import hashlib
import http.client
import json
import os
import secrets
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from contextlib import closing
from pathlib import Path

from nacl.signing import SigningKey

CHUNK = 4 * 1024 * 1024


class SupportTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.db = Path(directory.name) / "chat.sqlite"
        self.token = secrets.token_hex(32)
        self.other = secrets.token_hex(32)
        self.thread = hashlib.sha256(self.token.encode()).hexdigest()
        self.start_server()

    def start_server(self):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        self.server = subprocess.Popen(
            [sys.executable, "-B", "server.py"],
            cwd=Path(__file__).parent,
            stdout=subprocess.DEVNULL,
            env=dict(os.environ, SUPPORT_DB=str(self.db), PORT=str(self.port)),
        )
        self.addCleanup(self.stop_server, self.server)
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            if self.server.poll() is not None:
                self.fail(f"server exited with {self.server.returncode}")
            try:
                self.http("GET", "/health", token="", status=200)
                return
            except ConnectionRefusedError:
                time.sleep(0.05)
        self.fail("server did not start")

    def stop_server(self, server):
        if server.poll() is None:
            server.terminate()
            try:
                server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait()
                self.fail("server did not terminate")

    def http(
        self, method, path, body=None, *, token=None, status=204, authorization=None
    ):
        headers = {}
        if token is None:
            token = self.token
        if token:
            headers["Authorization"] = f"Bearer {token}"
        if authorization:
            headers["Authorization"] = authorization
        if isinstance(body, dict):
            headers["Content-Type"] = "application/json"
            body = json.dumps(body).encode()
        with closing(
            http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        ) as conn:
            conn.request(method, path, body, headers)
            response = conn.getresponse()
            data = response.read()
            self.assertEqual(response.status, status, (method, path, data[:200]))
            return data

    def history(self, after=0, token=None):
        return json.loads(
            self.http("GET", f"/messages?after={after}", token=token, status=200)
        )

    def message(self, kind="text", body="hello", reply=None):
        return {
            "key": secrets.token_hex(16),
            "kind": kind,
            "body": body,
            "reply": reply,
        }

    def developer(self, kind="request", body="Share a health report?"):
        with closing(sqlite3.connect(self.db)) as db, db:
            return db.execute(
                "INSERT INTO messages(thread,key,role,kind,body,created) VALUES(?,?,?,?,?,?)",
                (
                    self.thread,
                    secrets.token_hex(16),
                    "developer",
                    kind,
                    body,
                    int(time.time()),
                ),
            ).lastrowid

    def test_wallet_conversation(self):
        key = SigningKey(bytes(range(32)))
        other = SigningKey.generate()
        now = int(time.time())

        def proof(signer, seconds, domain="moksha-support.eigenwallet.org/chat"):
            signature = signer.sign(f"{domain}/{seconds}".encode()).signature
            return f"Peer {bytes(signer.verify_key).hex()}:{seconds}:{signature.hex()}"

        self.thread = "12D3KooWA4Xop1JaT3MHxwYMkCepYsv4iPVopMXwCz5iHYdBfeSB"
        auth = proof(key, now)
        self.http("POST", "/messages", self.message(), authorization=auth)
        self.developer("text", "reply")
        path = "/messages?after=0"
        result = self.http("GET", path, status=200, authorization=proof(key, now + 1))
        self.assertEqual([m["body"] for m in json.loads(result)], ["hello", "reply"])
        self.assertEqual(
            self.http("GET", path, status=200, authorization=proof(other, now)), b"[]"
        )
        self.assertEqual(self.history(), [])
        for invalid in (
            self.thread,
            proof(key, now + 300),
            proof(key, now - 300),
            proof(key, now, "another-service"),
            auth.replace(bytes(key.verify_key).hex(), bytes(other.verify_key).hex()),
            auth.replace(bytes(key.verify_key).hex(), "00" * 32),
        ):
            self.http("GET", path, status=401, authorization=invalid)
            self.http(
                "POST", "/messages", self.message(), status=401, authorization=invalid
            )

    def test_authentication(self):
        log = "/logs/" + secrets.token_hex(16)
        for token in ("", "a" * 63, "a" * 65, "A" * 64, "z" * 64):
            with self.subTest(token=token):
                self.http("GET", "/messages?after=0", token=token, status=401)
                self.http("POST", "/messages", self.message(), token=token, status=401)
                self.http("PUT", log + "/0", b"x", token=token, status=401)
                self.http("POST", log, {"size": 1}, token=token, status=401)

    def test_persistent_history_and_per_thread_keys(self):
        message = self.message(body="first")
        self.http("POST", "/messages", message)
        self.http("POST", "/messages", message)
        self.http("POST", "/messages", dict(message, body="edited"), status=409)
        self.assertEqual(self.history(token=self.other), [])
        self.http("POST", "/messages", dict(message, body="second"), token=self.other)
        self.stop_server(self.server)
        self.start_server()
        (first,) = self.history()
        self.assertEqual(
            first,
            {
                "id": first["id"],
                "role": "user",
                "kind": "text",
                "body": "first",
                "created": first["created"],
                "reply": None,
                "size": None,
            },
        )
        self.assertIsInstance(first["id"], int)
        self.assertAlmostEqual(first["created"], time.time(), delta=30)
        self.assertEqual(
            [m["body"] for m in self.history(token=self.other)], ["second"]
        )

    def test_history_cursor(self):
        ids = [self.developer("text", str(i)) for i in range(51)]
        self.assertEqual([m["id"] for m in self.history()], ids[:50])
        self.assertEqual([m["id"] for m in self.history(ids[49])], ids[50:])
        self.assertEqual(self.history(ids[-1]), [])

    def test_invalid_messages(self):
        for message in (
            self.message("request"),
            self.message("log"),
            self.message("decline"),
            self.message(body=""),
            self.message(body="x" * 16001),
            self.message(body=123),
            dict(self.message(), key="bad"),
            self.message(reply=1),
            {},
        ):
            with self.subTest(kind=message.get("kind"), key=message.get("key")):
                self.http("POST", "/messages", message, status=400)
        self.assertEqual(self.history(), [])
        self.http("POST", "/messages", self.message(body="x" * 16000))

    def test_only_developer_requests_in_this_thread_can_be_answered(self):
        text = self.developer("text", "Hello")
        request = self.developer()
        for kind in ("report", "decline"):
            self.http(
                "POST",
                "/messages",
                self.message(kind, "{}", request),
                token=self.other,
                status=409,
            )
            for reply in (text, request + 100):
                self.http(
                    "POST", "/messages", self.message(kind, "{}", reply), status=409
                )
        self.assertEqual(self.history(token=self.other), [])
        self.assertEqual(self.history(request), [])

    def test_request_can_be_answered_once(self):
        for kind in ("report", "decline"):
            request = self.developer()
            answer = self.message(
                kind, "{}" if kind == "report" else "Declined", request
            )
            self.http("POST", "/messages", answer)
            self.http("POST", "/messages", answer)
            for replay in ("report", "decline"):
                self.http(
                    "POST", "/messages", self.message(replay, "{}", request), status=409
                )
            self.assertEqual(
                [(m["kind"], m["reply"]) for m in self.history(request)],
                [(kind, request)],
            )
        self.http("POST", "/messages", self.message("report", "{}"))

    def test_chunk_retries_and_completion(self):
        key = secrets.token_hex(16)
        path = "/logs/" + key
        size = {"size": CHUNK + 3}
        self.http("PUT", path + "/0", b"a" * CHUNK)
        self.http("PUT", path + "/0", b"a" * CHUNK)
        self.http("POST", path, size, status=409)
        self.http("PUT", path + "/1", b"end")
        self.http("PUT", path + "/1", b"new", status=409)
        self.http("POST", "/messages", dict(self.message(), key=key), status=409)
        self.http("POST", path, {"size": CHUNK + 2}, status=409)
        self.http("POST", path, size, token=self.other, status=409)
        self.assertEqual(self.history(), [])
        self.http("POST", path, size)
        self.http("POST", path, size)
        self.http("PUT", path + "/2", b"extra", status=409)
        (log,) = self.history()
        self.assertEqual(
            (log["role"], log["kind"], log["size"]), ("user", "log", CHUNK + 3)
        )
        self.assertEqual(self.history(token=self.other), [])
        with closing(sqlite3.connect(self.db)) as db:
            chunks = db.execute(
                "SELECT idx,length(data),substr(data,1,3) FROM chunks "
                "WHERE thread=? AND key=? ORDER BY idx",
                (self.thread, key),
            ).fetchall()
        self.assertEqual(chunks, [(0, CHUNK, b"aaa"), (1, 3, b"end")])

    def test_missing_and_short_interior_chunks(self):
        path = "/logs/" + secrets.token_hex(16)
        self.http("PUT", path + "/1", b"b" * CHUNK)
        self.http("POST", path, {"size": CHUNK}, status=409)
        self.http("PUT", path + "/0", b"a")
        self.http("POST", path, {"size": CHUNK + 1}, status=409)
        self.assertEqual(self.history(), [])

    def test_log_limits(self):
        path = "/logs/" + secrets.token_hex(16)
        for index, data in [(-1, b"x"), (1024, b"x"), (0, b"x" * (CHUNK + 1))]:
            self.http("PUT", f"{path}/{index}", data, status=400)
        for size in (-1, 0, 2**32 + 1):
            self.http("POST", path, {"size": size}, status=400)
        self.assertEqual(self.history(), [])


if __name__ == "__main__":
    unittest.main()

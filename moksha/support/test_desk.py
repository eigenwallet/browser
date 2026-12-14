import http.client
import json
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path


class DeskTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.ticket = Path(directory.name) / "ticket"
        self.secret = secrets.token_hex(32)
        self.ticket.write_text(self.secret)
        self.ticket.chmod(0o600)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        self.host = f"127.0.0.1:{port}"
        command = Path(directory.name) / "command"
        command.write_text(
            "#!/bin/sh\nwhile read -r line; do echo '{\"result\":[]}'; done\n"
        )
        command.chmod(0o700)
        proc = subprocess.Popen(
            [
                sys.executable,
                "desk.py",
                "--command",
                command,
                "--ticket",
                self.ticket,
                "--port",
                str(port),
            ],
            cwd=Path(__file__).parent,
            stdout=subprocess.DEVNULL,
        )
        self.addCleanup(proc.wait, 10)
        self.addCleanup(proc.terminate)
        for _ in range(150):
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                    return
            except OSError:
                time.sleep(0.05)
        self.fail("desk did not start")

    def request(self, path, body=None, **overrides):
        conn = http.client.HTTPConnection(self.host, timeout=4)
        self.addCleanup(conn.close)
        headers = {
            "X-Inbox": "1",
            "Content-Type": "application/json",
            "Origin": "http://" + self.host,
            **overrides,
        }
        conn.request(
            "GET" if body is None else "POST",
            path,
            json.dumps(body) if body is not None else None,
            headers,
        )
        return conn.getresponse()

    def test_requires_private_session(self):
        self.assertEqual(self.request("/api", {"action": "threads"}).status, 401)
        self.assertEqual(self.request("/events").status, 401)
        self.assertEqual(self.request("/logs/123").status, 401)
        self.assertEqual(self.request("/", Host="other.invalid").status, 403)
        self.assertEqual(self.request("/bridge.py").status, 404)

    def test_one_time_ticket_and_origin(self):
        body = {"token": self.secret}
        self.assertEqual(
            self.request("/session", body, Origin="https://other.invalid").status, 403
        )
        initial = self.request("/session", body)
        self.assertEqual(initial.status, 204)
        cookie = initial.getheader("Set-Cookie")
        self.assertIn("HttpOnly", cookie)
        self.assertNotIn(self.secret, cookie)
        self.assertEqual(self.request("/session", body).status, 403)
        auth = {"Cookie": cookie.split(";")[0]}
        data = {"action": "threads"}
        self.assertEqual(
            self.request("/api", data, Origin="https://other.invalid", **auth).status,
            403,
        )
        self.assertEqual(self.request("/api", {"action": "delete"}, **auth).status, 400)
        self.assertEqual(json.load(self.request("/api", data, **auth)), {"result": []})

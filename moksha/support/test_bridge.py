import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
THREAD = "12D3KooWA4Xop1JaT3MHxwYMkCepYsv4iPVopMXwCz5iHYdBfeSB"
OTHER = "b" * 64
SEND = {
    "action": "send",
    "thread": THREAD,
    "kind": "text",
    "body": "hello",
    "key": "c" * 32,
}


class BridgeTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(dir=HERE)
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "synthetic.sqlite"
        self.db = sqlite3.connect(self.path)
        self.addCleanup(self.db.close)
        self.db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE messages(
                id INTEGER PRIMARY KEY AUTOINCREMENT, thread TEXT NOT NULL, key TEXT NOT NULL,
                role TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL,
                created INTEGER NOT NULL, reply INTEGER, size INTEGER,
                UNIQUE(thread,key), UNIQUE(thread,reply)
            );
            CREATE INDEX timeline ON messages(thread,id);
            CREATE TABLE chunks(thread TEXT, key TEXT, idx INTEGER, data BLOB, created INTEGER,
                PRIMARY KEY(thread,key,idx));
        """)
        self.incoming(THREAD)
        self.start()

    def start(self):
        self.process = subprocess.Popen(
            [sys.executable, "-B", HERE / "bridge.py"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            env={**os.environ, "SUPPORT_DB": str(self.path)},
        )
        self.addCleanup(self.stop, self.process)

    def stop(self, process):
        output, _error = process.communicate(timeout=5)
        self.assertEqual(process.returncode, 0)
        self.assertEqual(output, b"")

    def incoming(self, thread):
        with self.db:
            return self.db.execute(
                """
                INSERT INTO messages(thread,key,role,kind,body,created)
                VALUES(?,lower(hex(randomblob(16))),'user','text','hello',123)
                """,
                (thread,),
            ).lastrowid

    def exchange(self, request):
        line = request if isinstance(request, bytes) else json.dumps(request).encode()
        self.process.stdin.write(line + b"\n")
        self.process.stdin.flush()
        return json.loads(self.process.stdout.readline())

    def call(self, **request):
        response = self.exchange(request)
        self.assertEqual(list(response), ["result"])
        return response["result"]

    def reject(self, request):
        response = self.exchange(request)
        self.assertEqual(list(response), ["error"])
        self.assertIsInstance(response["error"], str)

    def test_revision_and_idempotent_send(self):
        initial = self.call(action="revision")
        self.incoming(OTHER)
        revision = self.call(action="revision")
        self.assertNotEqual(initial, revision)
        request = SEND | {"kind": "request", "body": "check\n' 🔒"}
        sent = self.call(**request)
        self.assertNotEqual(revision, self.call(action="revision"))
        self.assertEqual(sent["role"], "developer")
        self.assertEqual(sent["body"], request["body"])
        self.assertEqual(sent["kind"], "request")
        self.assertEqual(
            set(sent), {"id", "role", "kind", "body", "size", "reply", "created"}
        )
        self.assertEqual(sent, self.call(**request))
        self.reject(SEND)
        self.reject(request | {"body": "changed"})
        threads = self.call(action="threads")
        self.assertEqual(threads[0], {"thread": THREAD, "unread": 1, "last": sent})
        self.assertEqual(threads[1]["thread"], OTHER)
        self.assertEqual(
            self.db.execute("SELECT count(*) FROM messages").fetchone()[0], 3
        )

    def test_read_is_persistent_monotonic_and_scoped(self):
        other = self.incoming(OTHER)
        latest = self.incoming(THREAD)
        read = {"action": "read", "thread": THREAD, "id": latest}
        self.reject(read | {"id": other})
        self.reject(read | {"id": latest + 1})
        self.assertIsNone(self.call(**read))
        self.incoming(THREAD)
        self.call(**(read | {"id": 1}))
        self.start()
        self.assertEqual([t["unread"] for t in self.call(action="threads")], [1, 1])
        with self.db:
            self.db.execute("DELETE FROM messages WHERE thread=?", (THREAD,))
        self.assertEqual(self.db.execute("SELECT * FROM inbox_reads").fetchall(), [])
        self.reject(SEND)

    def test_history(self):
        for _ in range(125):
            self.incoming(THREAD)
        self.incoming(OTHER)

        def ids(before=0, after=0):
            rows = self.call(
                action="history", thread=THREAD, before=before, after=after
            )
            return [row["id"] for row in rows]

        self.assertEqual(ids(), list(range(67, 127)))
        self.assertEqual(ids(before=67), list(range(7, 67)))
        self.assertEqual(ids(after=5), list(range(6, 66)))
        self.assertEqual(ids(after=126), [])

    def test_key_conflicts(self):
        with self.db:
            self.db.execute("UPDATE messages SET key=?", (SEND["key"],))
            self.db.execute(
                "INSERT INTO chunks VALUES(?,?,0,X'01',123)", (THREAD, "d" * 32)
            )
        self.reject(SEND)
        self.reject(SEND | {"key": "d" * 32})

    def test_validation_and_framing(self):
        for line in (
            b"bad",
            b"\xff",
            b"x" * 600000,
            b'{"action":"read","action":"threads"}',
            [],
            {},
            {"action": []},
            {"action": "DELETE FROM messages"},
            {"action": "threads", "sql": "SELECT 1"},
        ):
            self.reject(line)
        for override in (
            {"thread": "' OR 1=1"},
            {"thread": "0" * 64},
            {"thread": None},
            {"body": " "},
            {"body": "a\0b"},
            {"body": "\ud800"},
            {"body": 1},
            {"body": "x" * 16001},
            {"kind": "report"},
            {"key": "A" * 32},
            {"key": []},
        ):
            self.reject(SEND | override)
        history = {"action": "history", "thread": THREAD, "before": 0, "after": 0}
        self.reject(history | {"before": 3, "after": 1})
        for value in (True, -1, 2**53, 1.0, "1", None):
            self.reject(history | {"before": value})
            self.reject({"action": "read", "thread": THREAD, "id": value})
        self.assertEqual(len(self.call(**history)), 1)
        self.assertEqual(self.call(**SEND)["body"], "hello")


if __name__ == "__main__":
    unittest.main()

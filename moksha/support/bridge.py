"""Private inbox bridge. Exchange one JSON object per line over stdio."""

import json
import os
import re
import sqlite3
import sys
import time
from contextlib import closing
from pathlib import Path

MAX_LINE = 256 * 1024
FIELDS = {
    "threads": set(),
    "revision": set(),
    "history": {"thread", "before", "after"},
    "send": {"thread", "body", "kind", "key"},
    "read": {"thread", "id"},
}


class InvalidRequest(Exception):
    pass


def main():
    path = Path(os.environ.get("SUPPORT_DB", "/data/chat.sqlite"))
    uri = path.resolve().as_uri() + "?mode=rw"
    with (
        closing(sqlite3.connect(uri, uri=True)) as db,
        closing(sqlite3.connect(uri, uri=True)) as watcher,
    ):
        db.row_factory = sqlite3.Row
        db.executescript("""
            CREATE TABLE IF NOT EXISTS inbox_reads(
                thread TEXT PRIMARY KEY, last_id INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS incoming ON messages(thread,id) WHERE role='user';
            CREATE TRIGGER IF NOT EXISTS forget_inbox_read AFTER DELETE ON messages
            BEGIN
                DELETE FROM inbox_reads WHERE thread=OLD.thread AND last_id=OLD.id;
            END;
        """)
        source = sys.stdin.buffer
        while line := source.readline(MAX_LINE + 1):
            try:
                if len(line) > MAX_LINE:
                    while line and not line.endswith(b"\n"):
                        line = source.readline(MAX_LINE + 1)
                    raise InvalidRequest("request too large")
                request = json.loads(
                    line.decode("utf-8"), object_pairs_hook=unique_keys
                )
                with db:
                    result = dispatch(db, watcher, request)
                response = {"result": result}
            except InvalidRequest as error:
                response = {"error": str(error)}
            except (ValueError, RecursionError):
                response = {"error": "invalid JSON"}
            except sqlite3.Error:
                response = {"error": "database operation failed"}
            print(json.dumps(response, separators=(",", ":")), flush=True)


def unique_keys(pairs):
    value = dict(pairs)
    if len(value) != len(pairs):
        raise InvalidRequest("duplicate field")
    return value


def dispatch(db, watcher, request):
    if not isinstance(request, dict):
        raise InvalidRequest("expected object")
    action = request.get("action")
    if not isinstance(action, str) or action not in FIELDS:
        raise InvalidRequest("unknown action")
    if request.keys() - {"action"} != FIELDS[action]:
        raise InvalidRequest("invalid fields")
    if action == "revision":
        return watcher.execute("PRAGMA data_version").fetchone()[0]
    if action == "threads":
        return threads(db)

    thread = request["thread"]
    if not isinstance(thread, str) or not re.fullmatch(
        r"[0-9a-f]{64}|12D3KooW[1-9A-HJ-NP-Za-km-z]{44}", thread
    ):
        raise InvalidRequest("invalid thread")
    if action == "history":
        return history(db, thread, request["before"], request["after"])
    if action == "read":
        return mark_read(db, thread, request["id"])
    if action == "send":
        return send(db, thread, request["key"], request["kind"], request["body"])
    raise InvalidRequest("unknown action")


def threads(db):
    rows = db.execute("""
        SELECT m.thread, m.id, m.role, m.kind, m.body, m.size, m.reply, m.created,
            (SELECT count(*) FROM messages u
             WHERE u.thread=m.thread AND u.role='user'
               AND u.id>coalesce(r.last_id,0)) AS unread
        FROM messages m LEFT JOIN inbox_reads r ON r.thread=m.thread
        WHERE m.id IN (SELECT max(id) FROM messages GROUP BY thread)
        ORDER BY m.id DESC
    """)
    result = []
    for row in rows:
        last = dict(row)
        thread = last.pop("thread")
        unread = last.pop("unread")
        result.append({"thread": thread, "unread": unread, "last": last})
    return result


def valid_cursor(value):
    return type(value) is int and 0 <= value < 2**53


def history(db, thread, before, after):
    if not valid_cursor(before) or not valid_cursor(after) or (before and after):
        raise InvalidRequest("invalid history cursor")
    if after:
        rows = db.execute(
            """
            SELECT id,role,kind,body,size,reply,created FROM messages
            WHERE thread=? AND id>? ORDER BY id LIMIT 60
            """,
            (thread, after),
        )
        return [dict(row) for row in rows]
    rows = db.execute(
        """
        SELECT id,role,kind,body,size,reply,created FROM messages
        WHERE thread=? AND id<? ORDER BY id DESC LIMIT 60
        """,
        (thread, before or 2**53),
    )
    return [dict(row) for row in reversed(rows.fetchall())]


def mark_read(db, thread, message_id):
    if not valid_cursor(message_id) or not message_id:
        raise InvalidRequest("invalid message id")
    db.execute("BEGIN IMMEDIATE")
    if not db.execute(
        "SELECT 1 FROM messages WHERE thread=? AND id=?", (thread, message_id)
    ).fetchone():
        raise InvalidRequest("unknown message")
    db.execute(
        """
        INSERT INTO inbox_reads(thread,last_id) VALUES(?,?)
        ON CONFLICT(thread) DO UPDATE SET last_id=excluded.last_id
        WHERE excluded.last_id>inbox_reads.last_id
        """,
        (thread, message_id),
    )


def send(db, thread, key, kind, body):
    if not isinstance(key, str) or not re.fullmatch("[0-9a-f]{32}", key):
        raise InvalidRequest("invalid key")
    if kind not in ("text", "request"):
        raise InvalidRequest("invalid message kind")
    if (
        not isinstance(body, str)
        or not body.strip()
        or len(body) > 16000
        or re.search(r"[\x00\ud800-\udfff]", body)
    ):
        raise InvalidRequest("invalid message body")

    db.execute("BEGIN IMMEDIATE")
    if not db.execute(
        "SELECT 1 FROM messages WHERE thread=? LIMIT 1", (thread,)
    ).fetchone():
        raise InvalidRequest("unknown thread")
    prior = db.execute(
        "SELECT id,role,kind,body,size,reply,created FROM messages WHERE thread=? AND key=?",
        (thread, key),
    ).fetchone()
    if prior:
        if (
            prior["role"] != "developer"
            or prior["kind"] != kind
            or prior["body"] != body
        ):
            raise InvalidRequest("key already used")
        return dict(prior)
    if db.execute(
        "SELECT 1 FROM chunks WHERE thread=? AND key=? LIMIT 1", (thread, key)
    ).fetchone():
        raise InvalidRequest("key already used")
    return dict(
        db.execute(
            """
            INSERT INTO messages(thread,key,role,kind,body,created)
            VALUES(?,?,'developer',?,?,?)
            RETURNING id,role,kind,body,size,reply,created
            """,
            (thread, key, kind, body, int(time.time())),
        ).fetchone()
    )


if __name__ == "__main__":
    main()

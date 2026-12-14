"""Run with docker exec CONTAINER python inbox.py COMMAND. Omit -t for downloads."""

import argparse
import os
import secrets
import sqlite3
import sys
import time
from contextlib import closing
from pathlib import Path

CHUNK = 4 * 1024 * 1024


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("threads", aliases=["inbox"], help="list latest activity")
    delete = commands.add_parser("delete", help="erase a conversation and attachments")
    delete.add_argument("thread")
    delete.add_argument("--confirm", action="store_true", required=True)
    commands.add_parser("read").add_argument("thread")
    reply = commands.add_parser("reply")
    reply.add_argument("thread")
    reply.add_argument(
        "body", nargs="?", default="-", help="quoted message or - for stdin"
    )
    request = commands.add_parser("request", help="ask to share a health report")
    request.add_argument("thread")
    request.add_argument("body", nargs="?", default="Could you share a health report?")
    download = commands.add_parser("download", help="write a diagnostic log to stdout")
    download.add_argument("id", type=int, help="log message ID")
    args = parser.parse_args()

    path = Path(os.environ.get("SUPPORT_DB", "/data/chat.sqlite"))
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=rw", uri=True)) as db:
        db.row_factory = sqlite3.Row
        if args.command in ("threads", "inbox"):
            for row in db.execute("""
                SELECT *, datetime(created, 'unixepoch') AS utc FROM messages
                WHERE id IN (SELECT max(id) FROM messages GROUP BY thread)
                ORDER BY id DESC
            """):
                print(row["thread"], summary(row))
            return
        if args.command == "download":
            stream_log(db, args.id)
            return
        if not db.execute(
            "SELECT 1 FROM messages WHERE thread=? LIMIT 1", (args.thread,)
        ).fetchone():
            parser.error("unknown thread")
        if args.command == "delete":
            with db:
                db.execute("DELETE FROM chunks WHERE thread=?", (args.thread,))
                db.execute("DELETE FROM messages WHERE thread=?", (args.thread,))
            return
        if args.command == "read":
            for row in db.execute(
                """
                SELECT *, datetime(created, 'unixepoch') AS utc FROM messages
                WHERE thread=? ORDER BY id
            """,
                (args.thread,),
            ):
                print(summary(row), repr(row["body"]))
            return

        body = sys.stdin.read(16001) if args.body == "-" else args.body
        if not body.strip() or len(body) > 16000:
            parser.error("expected a nonblank message of at most 16000 characters")
        kind = "text" if args.command == "reply" else "request"
        with db:
            cursor = db.execute(
                """
                INSERT INTO messages(thread, key, role, kind, body, created)
                VALUES (?, ?, 'developer', ?, ?, ?)
            """,
                (args.thread, secrets.token_hex(16), kind, body, int(time.time())),
            )
        print(cursor.lastrowid)


def summary(row):
    line = f"{row['id']} {row['utc']} UTC {row['role']} {row['kind']}"
    if row["reply"] is not None:
        line += f" in reply to {row['reply']}"
    if row["size"] is not None:
        line += f" ({row['size']} bytes)"
    return line


def stream_log(db, message_id):
    if sys.stdout.isatty():
        sys.exit("redirect stdout to a file and omit docker exec -t")
    log = db.execute(
        """
        SELECT thread, key, size FROM messages WHERE id=? AND kind='log'
    """,
        (message_id,),
    ).fetchone()
    if not log:
        sys.exit("unknown log message")
    remaining = log["size"]
    if not 0 < remaining <= 4 * 1024**3:
        sys.exit("invalid log size")
    chunks = db.execute(
        """
        SELECT idx, data FROM chunks WHERE thread=? AND key=? ORDER BY idx
    """,
        (log["thread"], log["key"]),
    )
    for index, chunk in enumerate(chunks):
        if (
            not remaining
            or chunk["idx"] != index
            or len(chunk["data"]) != min(CHUNK, remaining)
        ):
            sys.exit("invalid log chunk, discard output")
        sys.stdout.buffer.write(chunk["data"])
        remaining -= len(chunk["data"])
    if remaining:
        sys.exit("incomplete log, discard output")


if __name__ == "__main__":
    try:
        main()
    except (sqlite3.Error, OSError, OverflowError) as error:
        sys.exit(str(error))

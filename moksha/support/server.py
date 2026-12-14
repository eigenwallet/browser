"""Developer chat. Address wallet conversations by the authenticated libp2p peer ID."""

import asyncio
import hashlib
import logging
import os
import re
import shutil
import sqlite3
import time
from collections import OrderedDict
from contextlib import closing
from pathlib import Path

from aiohttp import web
from base58 import b58encode
from nacl.bindings import crypto_core_ed25519_is_valid_point
from nacl.exceptions import BadSignatureError
from nacl.signing import VerifyKey

DB = Path(os.environ.get("SUPPORT_DB", "/data/chat.sqlite"))
CHUNK = 4 * 1024**2
MAX_FILE = 4 * 1024**3
MAX_THREAD = 8 * 1024**3
MAX_TOTAL = 32 * 1024**3
DAY = 86400
routes = web.RouteTableDef()
slots = asyncio.Semaphore(8)
rates = OrderedDict()


def initialize():
    with closing(sqlite3.connect(DB)) as db:
        db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS messages(
                id INTEGER PRIMARY KEY AUTOINCREMENT, thread TEXT NOT NULL, key TEXT NOT NULL,
                role TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL,
                created INTEGER NOT NULL, reply INTEGER, size INTEGER,
                UNIQUE(thread,key), UNIQUE(thread,reply)
            );
            CREATE INDEX IF NOT EXISTS timeline ON messages(thread,id);
            CREATE TABLE IF NOT EXISTS chunks(
                thread TEXT NOT NULL, key TEXT NOT NULL, idx INTEGER NOT NULL,
                data BLOB NOT NULL, created INTEGER NOT NULL,
                PRIMARY KEY(thread,key,idx)
            );
            CREATE INDEX IF NOT EXISTS expiration ON chunks(created);
        """)


def transact(action, *args):
    with closing(sqlite3.connect(DB, timeout=15)) as db, db:
        db.row_factory = sqlite3.Row
        if action != history:
            db.execute("BEGIN IMMEDIATE")
        return action(db, *args)


def cleanup(db):
    now = int(time.time())
    return db.execute(
        """
        DELETE FROM chunks WHERE rowid IN (
            SELECT c.rowid FROM chunks c LEFT JOIN messages m
            ON m.thread=c.thread AND m.key=c.key
            WHERE c.created < ? AND (m.id IS NULL OR m.created < ?) LIMIT 16
        )
    """,
        (now - DAY, now - 30 * DAY),
    ).rowcount


async def janitor(app):
    async def run():
        while True:
            try:
                removed = await asyncio.to_thread(transact, cleanup)
                app["health"]["cleanup"] = True
                await asyncio.sleep(1 if removed else 60)
            except sqlite3.Error:
                app["health"]["cleanup"] = False
                logging.getLogger(__name__).exception("Could not expire support logs")
                await asyncio.sleep(60)

    task = asyncio.create_task(run())
    yield
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


def conversation(authorization):
    if match := re.fullmatch(r"Bearer ([0-9a-f]{64})", authorization):
        return hashlib.sha256(match[1].encode()).hexdigest()

    proof = re.fullmatch(
        r"Peer ([0-9a-f]{64}):([0-9]{10}):([0-9a-f]{128})", authorization
    )
    if not proof or abs(time.time() - int(proof[2])) > 120:
        raise web.HTTPUnauthorized()
    key = bytes.fromhex(proof[1])
    if not crypto_core_ed25519_is_valid_point(key):
        raise web.HTTPUnauthorized()
    try:
        VerifyKey(key).verify(
            f"moksha-support.eigenwallet.org/chat/{proof[2]}".encode(),
            bytes.fromhex(proof[3]),
        )
    except BadSignatureError:
        raise web.HTTPUnauthorized() from None

    return b58encode(bytes.fromhex("002408011220") + key).decode()


@web.middleware
async def protect(request, handler):
    if request.path == "/health":
        return await handler(request)
    if request.headers.get("Content-Encoding", "identity") != "identity":
        raise web.HTTPUnsupportedMediaType()
    address = request.headers.get("CF-Connecting-IP", request.remote)
    minute = int(time.monotonic()) // 60
    bucket = (address, minute, request.method)
    count = rates.get(bucket, 0)
    if count >= (360 if request.method == "PUT" else 90) or slots.locked():
        raise web.HTTPTooManyRequests()
    rates[bucket] = count + 1
    if len(rates) > 8192:
        rates.popitem(last=False)
    request["thread"] = conversation(request.headers.get("Authorization", ""))
    async with slots:
        async with asyncio.timeout(45):
            response = await handler(request)
    response.headers["Cache-Control"] = "private, no-store"
    return response


@routes.get("/health")
async def health(request):
    if not request.app["health"]["cleanup"]:
        raise web.HTTPServiceUnavailable()
    return web.Response(text="ok")


def history(db, thread, after):
    return [
        dict(row)
        for row in db.execute(
            """
        SELECT id,role,kind,body,created,reply,size FROM messages
        WHERE thread=? AND id>? ORDER BY id LIMIT 50
    """,
            (thread, after),
        )
    ]


@routes.get("/messages")
async def messages(request):
    after = request.query.get("after", "0")
    if not re.fullmatch("[0-9]{1,16}", after):
        raise web.HTTPBadRequest()
    return web.json_response(
        await asyncio.to_thread(transact, history, request["thread"], int(after))
    )


async def payload(request):
    if (
        request.content_type != "application/json"
        or not 0 < (request.content_length or 0) <= 100000
    ):
        raise web.HTTPBadRequest()
    try:
        value = await request.json()
        if isinstance(value, dict):
            return value
    except (ValueError, RecursionError):
        pass
    raise web.HTTPBadRequest()


def valid_key(key):
    if not isinstance(key, str) or not re.fullmatch("[a-f0-9]{32}", key):
        raise web.HTTPBadRequest()
    return key


@routes.post("/messages")
async def post(request):
    msg = await payload(request)
    key = valid_key(msg.get("key"))
    kind, body, reply = msg.get("kind"), msg.get("body"), msg.get("reply")
    if kind not in ("text", "decline", "report"):
        raise web.HTTPBadRequest()
    if (
        not isinstance(body, str)
        or not body.strip()
        or len(body) > 16000
        or re.search(r"[\x00\ud800-\udfff]", body)
    ):
        raise web.HTTPBadRequest()
    if reply is not None and (type(reply) is not int or not 0 < reply < 2**53):
        raise web.HTTPBadRequest()
    if (kind == "decline" and reply is None) or (kind == "text" and reply is not None):
        raise web.HTTPBadRequest()
    await asyncio.to_thread(
        transact, save, request["thread"], key, kind, body, reply, None
    )
    return web.Response(status=204)


def save(db, thread, key, kind, body, reply, size):
    prior = db.execute(
        "SELECT kind,body,reply,size FROM messages WHERE thread=? AND key=?",
        (thread, key),
    ).fetchone()
    if prior:
        if tuple(prior) != (kind, body, reply, size):
            raise web.HTTPConflict()
        return
    if reply is not None:
        pending = db.execute(
            """
            SELECT id FROM messages WHERE thread=? AND id=? AND role='developer' AND kind='request'
            AND NOT EXISTS (SELECT 1 FROM messages WHERE thread=? AND reply=?)
        """,
            (thread, reply, thread, reply),
        ).fetchone()
        if not pending:
            raise web.HTTPConflict()
    count, total, last, smallest = db.execute(
        """
        SELECT count(*),sum(length(data)),max(idx),min(length(data)) FROM chunks WHERE thread=? AND key=?
    """,
        (thread, key),
    ).fetchone()
    if kind == "log":
        if (
            not count
            or total != size
            or last != count - 1
            or count != (size + CHUNK - 1) // CHUNK
        ):
            raise web.HTTPConflict()
        final = db.execute(
            "SELECT length(data) FROM chunks WHERE thread=? AND key=? AND idx=?",
            (thread, key, last),
        ).fetchone()[0]
        if final != smallest or final != size - last * CHUNK:
            raise web.HTTPConflict()
    elif count:
        raise web.HTTPConflict()
    capacity(db, reserve=0)
    db.execute(
        """
        INSERT INTO messages(thread,key,role,kind,body,created,reply,size)
        VALUES(?,?,'user',?,?,unixepoch(),?,?)
    """,
        (thread, key, kind, body, reply, size),
    )


def capacity(db, reserve=1024**3):
    pages = (
        db.execute("PRAGMA page_count").fetchone()[0]
        - db.execute("PRAGMA freelist_count").fetchone()[0]
    )
    if (
        pages * db.execute("PRAGMA page_size").fetchone()[0] >= MAX_TOTAL - reserve
        or shutil.disk_usage(DB.parent).free < MAX_FILE + reserve
    ):
        raise web.HTTPInsufficientStorage()


@routes.put("/logs/{key}/{index}")
async def upload(request):
    key = valid_key(request.match_info["key"])
    index = request.match_info["index"]
    if not re.fullmatch("[0-9]{1,4}", index) or int(index) >= MAX_FILE // CHUNK:
        raise web.HTTPBadRequest()
    if not 0 < (request.content_length or 0) <= CHUNK:
        raise web.HTTPBadRequest()
    await asyncio.to_thread(
        transact, store, request["thread"], key, int(index), await request.read()
    )
    return web.Response(status=204)


def store(db, thread, key, index, data):
    if db.execute(
        "SELECT 1 FROM messages WHERE thread=? AND key=?", (thread, key)
    ).fetchone():
        raise web.HTTPConflict()
    prior = db.execute(
        "SELECT data=? FROM chunks WHERE thread=? AND key=? AND idx=?",
        (data, thread, key, index),
    ).fetchone()
    if prior:
        if not prior[0]:
            raise web.HTTPConflict()
        return
    capacity(db)
    count, used = db.execute(
        "SELECT count(*),coalesce(sum(length(data)),0) FROM chunks WHERE thread=?",
        (thread,),
    ).fetchone()
    if used + len(data) > MAX_THREAD or count >= 4096:
        raise web.HTTPInsufficientStorage()
    db.execute(
        "INSERT INTO chunks VALUES(?,?,?,?,unixepoch())", (thread, key, index, data)
    )


@routes.post("/logs/{key}")
async def finish(request):
    key = valid_key(request.match_info["key"])
    size = (await payload(request)).get("size")
    if type(size) is not int or not 0 < size <= MAX_FILE:
        raise web.HTTPBadRequest()
    await asyncio.to_thread(
        transact, save, request["thread"], key, "log", "Log attachment", None, size
    )
    return web.Response(status=204)


if __name__ == "__main__":
    initialize()
    app = web.Application(middlewares=[protect], client_max_size=CHUNK + 1)
    app["health"] = {"cleanup": True}
    app.cleanup_ctx.append(janitor)
    app.add_routes(routes)
    web.run_app(
        app,
        host="0.0.0.0",
        port=int(os.environ.get("PORT", "8080")),
        access_log=None,
        handler_cancellation=True,
    )

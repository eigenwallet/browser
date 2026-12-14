"""Serve the private developer inbox on loopback using an operator-supplied SSH command."""

import argparse
import asyncio
import json
import re
import secrets
import time
from pathlib import Path

from aiohttp import web

routes = web.RouteTableDef()
ROOT = Path(__file__).parent / "web"
headers = {
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'",
}


class Bridge:
    def __init__(self, command):
        self.command = command
        self.lock = asyncio.Lock()
        self.process = None

    async def close(self):
        if self.process is not None:
            if self.process.returncode is None:
                self.process.kill()
            await self.process.wait()
            self.process = None

    async def call(self, data):
        async with asyncio.timeout(25), self.lock:
            try:
                if self.process is None or self.process.returncode is not None:
                    self.process = await asyncio.create_subprocess_exec(
                        self.command, "bridge", stdin=-1, stdout=-1, limit=16 * 1024**2
                    )
                proc = self.process
                proc.stdin.write(json.dumps(data).encode() + b"\n")
                await proc.stdin.drain()
                return json.loads(await proc.stdout.readline())
            except (OSError, ValueError, asyncio.CancelledError):
                await self.close()
                raise


@web.middleware
async def protect(request, handler):
    if request.host != request.app["host"]:
        raise web.HTTPForbidden()
    if request.method == "POST" and (
        request.headers.get("Origin") != "http://" + request.host
        or request.headers.get("X-Inbox") != "1"
        or request.content_type != "application/json"
    ):
        raise web.HTTPForbidden()
    private = request.path in ("/api", "/events") or request.path.startswith("/logs/")
    if private and not secrets.compare_digest(
        request.cookies.get("desk", "").encode(), request.app["secret"]
    ):
        raise web.HTTPUnauthorized()
    response = await handler(request)
    if not response.prepared:
        response.headers.update(headers)
    return response


@routes.post("/session")
async def session(request):
    ticket = request.app["ticket"]
    data = await request.json()
    token = data.get("token") if isinstance(data, dict) else None
    if not isinstance(token, str) or not ticket.is_file():
        raise web.HTTPForbidden()
    info = ticket.stat()
    if info.st_mode & 0o077 or time.time() - info.st_mtime > 60:
        raise web.HTTPForbidden()
    expected = ticket.read_bytes().strip()
    if len(expected) < 32 or not secrets.compare_digest(token.encode(), expected):
        raise web.HTTPForbidden()
    ticket.unlink()
    response = web.Response(status=204)
    response.set_cookie(
        "desk", request.app["secret"].decode(), httponly=True, samesite="Strict"
    )
    return response


@routes.post("/api")
async def api(request):
    try:
        data = await request.json()
        if not isinstance(data, dict) or data.get("action") not in (
            "threads",
            "history",
            "send",
            "read",
        ):
            raise web.HTTPBadRequest()
        return web.json_response(await request.app["bridge"].call(data))
    except (TimeoutError, ValueError, OSError):
        raise web.HTTPServiceUnavailable()


@routes.get("/events")
async def events(request):
    response = web.StreamResponse(
        headers={**headers, "Content-Type": "text/event-stream"}
    )
    await response.prepare(request)
    state = request.app["stream"]
    state["listeners"] += 1
    try:
        previous = -1
        while True:
            async with state["changed"]:
                try:
                    async with asyncio.timeout(12):
                        await state["changed"].wait_for(
                            lambda last=previous: state["revision"] != last
                        )
                except TimeoutError:
                    await response.write(b": alive\n\n")
                    continue
                previous = state["revision"]
            if previous is None:
                return response
            await response.write(f"data: {previous}\n\n".encode())
    except ConnectionError:
        pass
    finally:
        state["listeners"] -= 1


async def watch(app):
    state = app["stream"]
    while True:
        if state["listeners"]:
            try:
                value = (await app["bridge"].call({"action": "revision"}))["result"]
            except (ValueError, KeyError, OSError, TimeoutError):
                value = None
            if value != state["revision"]:
                async with state["changed"]:
                    state["revision"] = value
                    state["changed"].notify_all()
        await asyncio.sleep(0.8)


@routes.get("/logs/{id}")
async def download(request):
    log = request.match_info["id"]
    if not re.fullmatch("[1-9][0-9]{0,15}", log):
        raise web.HTTPBadRequest()
    proc = await asyncio.create_subprocess_exec(
        request.app["bridge"].command, "download", log, stdout=-1
    )
    response = web.StreamResponse(
        headers={
            **headers,
            "Content-Type": "application/octet-stream",
            "Content-Disposition": f'attachment; filename="diagnostic-{log}.log"',
        }
    )
    try:
        while chunk := await proc.stdout.read(65536):
            if not response.prepared:
                await response.prepare(request)
            await response.write(chunk)
        if await proc.wait() or not response.prepared:
            if response.prepared:
                request.transport.close()
                return response
            raise web.HTTPNotFound()
        return response
    finally:
        if proc.returncode is None:
            proc.kill()
            await proc.communicate()


@routes.get("/{asset:.*}")
async def asset(request):
    name = request.match_info["asset"] or "index.html"
    if name not in ("index.html", "style.css", "app.js", "client.js", "empty.svg"):
        raise web.HTTPNotFound()
    return web.FileResponse(ROOT / name)


async def lifetime(app):
    task = asyncio.create_task(watch(app))
    yield
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    await app["bridge"].close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--command", required=True)
    parser.add_argument("--ticket", required=True, type=Path)
    parser.add_argument("--port", type=int, default=48981)
    args = parser.parse_args()
    app = web.Application(middlewares=[protect], client_max_size=240000)
    app["host"] = f"127.0.0.1:{args.port}"
    app["secret"] = secrets.token_hex(32).encode()
    app["ticket"] = args.ticket
    app["bridge"] = Bridge(args.command)
    app["stream"] = {"changed": asyncio.Condition(), "listeners": 0, "revision": 0}
    app.cleanup_ctx.append(lifetime)
    app.add_routes(routes)
    web.run_app(
        app,
        host="127.0.0.1",
        port=args.port,
        access_log=None,
        handler_cancellation=True,
    )


if __name__ == "__main__":
    main()

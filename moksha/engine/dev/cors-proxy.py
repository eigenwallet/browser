#!/usr/bin/env -S uv run --script
"""A CORS-adding proxy in front of a Monero daemon, for development.

A browser will not call a daemon that does not send `Access-Control-Allow-Origin`.
monerod can send it (`--rpc-access-control-origins`), so in production the
answer is a node whose operator enabled it — not a proxy.

Stagenet is the exception: no public stagenet node appears to send those
headers, and stagenet is where the testnet maker lives. This bridges that gap
so the Monero side can be exercised end to end without running a full node.

    uv run dev/cors-proxy.py
    uv run dev/cors-proxy.py --upstream http://node.monerodevs.org:38089 --port 18089

Then point the page at http://127.0.0.1:18089.

This is a development tool. It binds to loopback and adds a header; it does
not authenticate, rate-limit or validate anything, so do not expose it.

Binary routes matter and do work. The Monero sweep needs `/get_outs.bin`,
`/get_o_indexes.bin` and `/get_output_distribution.bin` for decoy selection,
which are epee-encoded rather than JSON. Verified: the proxy forwards them,
attaches the CORS header, and answers the `content-type` preflight with 204 —
so a browser can complete a swap through it, not just read the chain height.
"""

from __future__ import annotations

import argparse
import asyncio
import sys

from aiohttp import ClientSession, ClientTimeout, web

UPSTREAM_TIMEOUT = ClientTimeout(total=60)

SKIP_RESPONSE_HEADERS = {
    "access-control-allow-origin",
    "access-control-allow-headers",
    "access-control-allow-methods",
    "connection",
    "content-encoding",
    "content-length",
    "keep-alive",
    "transfer-encoding",
}


def cors_headers() -> dict[str, str]:
    return {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "86400",
    }


async def preflight(_: web.Request) -> web.Response:
    return web.Response(status=204, headers=cors_headers())


async def proxy(request: web.Request) -> web.StreamResponse:
    upstream = request.app["upstream"]
    url = f"{upstream}/{request.match_info['path']}"

    body = await request.read()

    session: ClientSession = request.app["session"]
    try:
        async with session.request(
            request.method,
            url,
            data=body,
            headers={"Content-Type": request.headers.get("Content-Type", "application/json")},
        ) as upstream_response:
            payload = await upstream_response.read()
            headers = {
                key: value
                for key, value in upstream_response.headers.items()
                if key.lower() not in SKIP_RESPONSE_HEADERS
            }
            headers.update(cors_headers())

            print(
                f"{request.method} /{request.match_info['path']} "
                f"-> {upstream_response.status} ({len(payload)} bytes)",
                flush=True,
            )

            return web.Response(
                status=upstream_response.status, body=payload, headers=headers
            )
    except asyncio.TimeoutError:
        print(f"timeout talking to {url}", file=sys.stderr, flush=True)
        return web.Response(
            status=504, text=f"{upstream} did not answer in time", headers=cors_headers()
        )


async def make_app(upstream: str) -> web.Application:
    app = web.Application()
    app["upstream"] = upstream.rstrip("/")

    async def open_session(app: web.Application):
        async with ClientSession(timeout=UPSTREAM_TIMEOUT) as session:
            app["session"] = session
            yield

    app.cleanup_ctx.append(open_session)
    app.router.add_route("OPTIONS", "/{path:.*}", preflight)
    app.router.add_route("*", "/{path:.*}", proxy)

    return app


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--upstream",
        default="http://node.monerodevs.org:38089",
        help="the Monero daemon to forward to (default: a public stagenet node)",
    )
    parser.add_argument("--port", type=int, default=18089)
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()

    print(f"proxying http://{args.host}:{args.port} -> {args.upstream}", flush=True)

    web.run_app(
        make_app(args.upstream), host=args.host, port=args.port, print=None
    )


if __name__ == "__main__":
    main()

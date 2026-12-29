"""Serve the pinned Go2 web simulator and its same-origin speech endpoint."""

import argparse
import asyncio
import mimetypes
from http import HTTPStatus
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

import websockets

from gateway import handle

ROOT = Path(__file__).resolve().parents[1] / ".runtime"
HOME = "/?bridge=off&robot=go2&environment=scenesmith_house_186&dev=1&lang=zh-CN"


def asset(path):
    name = unquote(path).lstrip("/") or "index.html"
    parts = Path(name).parts
    if not parts or parts[0] not in {"src", "node_modules", "assets", "index.html"}:
        return None
    if any(part.startswith(".") for part in parts) or "\x00" in name:
        return None
    file = (ROOT / name).resolve()
    if not file.is_relative_to(ROOT) or not file.is_file():
        return None
    return file


async def request_handler(connection, request):
    port = connection.local_address[1]
    hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
    host = request.headers.get("Host")
    if host not in hosts:
        return connection.respond(HTTPStatus.FORBIDDEN, "Invalid host")
    url = urlsplit(request.path)
    if request.path == "/go2-voice":
        if request.headers.get("Origin") != f"http://{host}":
            return connection.respond(HTTPStatus.FORBIDDEN, "Invalid origin")
        if request.headers.get("Upgrade", "").lower() != "websocket":
            return connection.respond(HTTPStatus.BAD_REQUEST, "WebSocket required")
        return None
    if url.path == "/assets/favicon.png":
        # The pinned page declares an icon that isn't shipped upstream.
        return connection.respond(HTTPStatus.NO_CONTENT, "")
    file = asset(url.path)
    if file is None:
        return connection.respond(HTTPStatus.NOT_FOUND, "Not found")
    if file == ROOT / "index.html":
        query = parse_qs(url.query, keep_blank_values=True)
        if query.get("bridge") != ["off"] or "backend" in query or query.get("robot") != ["go2"]:
            response = connection.respond(HTTPStatus.FOUND, "Open the browser simulation")
            response.headers["Location"] = HOME
            return response

    data = await asyncio.to_thread(file.read_bytes)
    mime = mimetypes.guess_type(file.name)[0] or "application/octet-stream"
    response = connection.respond(HTTPStatus.OK, "")
    response.body = data
    for key, value in (("Content-Type", mime), ("Content-Length", str(len(data)))):
        del response.headers[key]
        response.headers[key] = value
    response.headers["Cache-Control"] = "no-cache"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Content-Security-Policy"] = "frame-ancestors 'none'"
    return response


async def serve(port, model):
    if not (ROOT / "src/go2Voice.js").is_file():
        raise SystemExit("Missing web runtime. Run bash prepare.sh first.")
    async with websockets.serve(
        lambda client: handle(client, model), "127.0.0.1", port,
        process_request=request_handler, compression=None, max_size=8192, close_timeout=1,
    ) as site:
        bound_port = site.sockets[0].getsockname()[1]
        print(f"Go2 simulation listening on local port {bound_port}", flush=True)
        await asyncio.Future()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=0, help="Local web port (default: automatically assigned)")
    parser.add_argument("--server", default="ws://127.0.0.1:8765")
    args = parser.parse_args()
    try:
        asyncio.run(serve(args.port, args.server))
    except KeyboardInterrupt:
        pass

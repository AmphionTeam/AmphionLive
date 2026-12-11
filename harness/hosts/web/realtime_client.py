"""AmphionLive-1.0 realtime audio example. Python 3.10+, websockets 15 and python-socks[asyncio] 2.x."""
import argparse
import asyncio
from contextlib import ExitStack
import json
import os
from pathlib import Path
import time
from urllib.parse import urlencode, urlsplit, urlunsplit
from urllib.request import Request
import wave

from websockets.asyncio.client import connect


class SessionError(RuntimeError):
    """A credential-free failure message suitable for the terminal."""


def connection_info(base_url, key, model):
    base = urlsplit(base_url.rstrip("/"))
    if base.scheme not in ("https", "http") or not base.netloc or base.query or base.fragment or base.username:
        raise ValueError("Invalid base URL")
    if base.scheme == "http" and base.hostname not in ("localhost", "127.0.0.1", "::1"):
        raise ValueError("HTTPS is required outside localhost")
    # Do not follow redirects carrying a credential to another host.
    from urllib.request import HTTPRedirectHandler, build_opener
    class NoRedirect(HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            return None
    request = Request(base_url.rstrip("/") + "/models", headers={"Authorization": f"Bearer {key}"})
    with build_opener(NoRedirect).open(request, timeout=15) as response:
        catalog = json.load(response)
    if not catalog["data"]:
        raise SessionError("No models available for this account")
    if model is not None and model not in [item["id"] for item in catalog["data"]]:
        raise SessionError("Unknown model ID; use an ID returned by GET /v1/models")
    return urlunsplit(("wss" if base.scheme == "https" else "ws", base.netloc,
                       base.path.rstrip("/") + "/realtime", urlencode({"model": model}) if model is not None else "", ""))


async def run(args):
    key = os.environ.get("AMPHIONLIVE_API_KEY", "").strip()
    if not key:
        raise ValueError("Set AMPHIONLIVE_API_KEY first")
    url = await asyncio.to_thread(connection_info, args.base_url, key, args.model)
    with wave.open(args.wav, "rb") as source:
        if (source.getframerate(), source.getnchannels(), source.getsampwidth()) != (16000, 1, 2):
            raise ValueError("Input must be a 16 kHz mono PCM16 WAV")
        if not 0 < source.getnframes() <= 16000 * 300:
            raise ValueError("Input must be between 0 and 300 seconds")
        pcm = source.readframes(source.getnframes())
    output = Path(args.output)
    # Never overwrite an existing recording; keep the generated audio private.
    with ExitStack() as files:
        def new_file(path, mode):
            return files.enter_context(open(path, mode, opener=lambda name, flags: os.open(name, flags, 0o600)))

        raw = new_file(output, "xb")
        try:
            timeline = new_file(args.timeline, "x") if args.timeline else None
        except OSError:
            raw.close()
            output.unlink()
            raise

        def record(kind, **fields):
            if timeline is not None:
                elapsed = round((time.monotonic() - start) * 1000, 3)
                print(json.dumps({"event": kind, "ms": elapsed, **fields}, ensure_ascii=False), file=timeline)

        with wave.open(raw, "wb") as sink:
            sink.setparams((1, 2, 48000, 0, "NONE", "not compressed"))
            async with connect(url, additional_headers={"Authorization": f"Bearer {key}"},
                               max_size=2**22, open_timeout=15) as ws:
                session = {"type": "session.start", "mode": "qa",
                           "greeting": False, "show_prompt": True}
                if args.system_prompt is not None:
                    session.update(instructions=args.system_prompt, base_prompt=False)
                await ws.send(json.dumps(session))
                deadline = time.monotonic() + 90
                while True:
                    frame = json.loads(await asyncio.wait_for(ws.recv(), max(.01, deadline - time.monotonic())))
                    if frame.get("type") == "error":
                        raise SessionError("Session rejected: " + str(frame.get("code")))
                    if frame.get("type") == "session.ready":
                        if (frame.get("input_sample_rate"), frame.get("output_sample_rate")) != (16000, 48000):
                            raise SessionError("Unexpected audio format")
                        if args.system_prompt is not None and frame.get("system_prompt") != args.system_prompt.strip():
                            raise SessionError("Effective system prompt differs from the requested one")
                        break
                print("Connected: 16 kHz input / 48 kHz output")
                metadata = {field: frame.get(field) for field in
                            ("model", "voice", "system_prompt", "tools", "input_sample_rate", "output_sample_rate")}
                print(json.dumps(metadata, ensure_ascii=False))
                start = time.monotonic()
                record("session.ready", **metadata, input_samples=len(pcm) // 2, tail_seconds=args.tail_seconds)

                async def receive():
                    async for message in ws:
                        if isinstance(message, bytes):
                            record("output.audio", wav_sample=sink.tell(), samples=len(message) // 2)
                            sink.writeframesraw(message)
                        else:
                            event = json.loads(message)
                            if event.get("type") in ("reply.started", "reply.done", "yield", "session.closed"):
                                record(event["type"])
                            if event.get("type") == "error":
                                raise SessionError("Session error: " + str(event.get("code")))
                            if event.get("type") == "reply.done":
                                print(event.get("text", ""))
                            if event.get("type") == "session.closed":
                                return

                receiver = asyncio.create_task(receive())
                try:
                    # Keep receiving while sending 20 ms PCM frames at real-time speed.
                    audio = pcm + bytes(32000 * args.tail_seconds)
                    for offset in range(0, len(audio), 640):
                        if receiver.done():
                            await receiver
                            raise SessionError("Session ended before input completed")
                        await asyncio.sleep(max(0, start + offset / 32000 - time.monotonic()))
                        chunk = audio[offset:offset + 640]
                        if timeline is not None:
                            record("input.audio", input_sample=offset // 2, samples=len(chunk) // 2)
                        await ws.send(chunk)
                    await ws.send(json.dumps({"type": "session.end"}))
                    await asyncio.wait_for(receiver, 15)
                finally:
                    receiver.cancel()
                    await asyncio.gather(receiver, return_exceptions=True)
    print(f"Saved: {output}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wav")
    parser.add_argument("--base-url", default=os.environ.get("AMPHIONLIVE_BASE_URL"),
                        help="The server's API base, e.g. https://your-server.example/v1 (default: $AMPHIONLIVE_BASE_URL)")
    parser.add_argument("--model", help="Optional API ID from GET /v1/models (default: the server's default model)")
    parser.add_argument("--output", default="reply.wav")
    parser.add_argument("--system-prompt", help="Use this text as the entire system prompt (default: server setting)")
    parser.add_argument("--timeline", help="Write packet times, WAV sample offsets and session settings to a new JSONL file")
    parser.add_argument("--tail-seconds", type=int, default=15, choices=range(61), metavar="0..60")
    args = parser.parse_args()
    if not args.base_url:
        parser.error("Set AMPHIONLIVE_BASE_URL or pass --base-url")
    if args.system_prompt is not None and not args.system_prompt.strip():
        parser.error("Omit --system-prompt to use the default, or supply nonempty text")
    try:
        asyncio.run(run(args))
    except SessionError as failure:
        parser.exit(1, f"{failure}\n")
    except Exception as failure:
        # Never print request headers or credentials.
        parser.exit(1, f"Request failed ({type(failure).__name__}); check input, credentials and service status.\n")

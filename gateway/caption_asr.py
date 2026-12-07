"""Optional caption-only ASR. Never sends text/control to the speech model.

Audio goes to a fixed loopback sidecar; a bounded, latest-snapshot queue prevents
slow captions from blocking duplex PCM. Energy segments captions only, not yield.
"""
import array
import asyncio
import contextlib
import json
import os
import sys
import time
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

MODEL = "qwen3-asr-0.6b"


class CaptionAsr:
    def __init__(self, base=None):
        self.base = (base if base is not None else os.environ.get("DUPLEX_CAPTION_ASR_URL", "")).rstrip("/")
        parts = urlsplit(self.base)
        if self.base and (parts.scheme != "http" or parts.hostname not in ("127.0.0.1", "localhost")
                          or parts.username or parts.password or parts.query or parts.fragment or parts.path):
            raise ValueError("Caption ASR must be a loopback origin")

    def _call(self, path, pcm=None):
        with urlopen(Request(self.base + path, data=pcm,
                     headers={"Content-Type": "application/octet-stream"}), timeout=20 if pcm is not None else 2) as r:
            return json.loads(r.read(65536))

    async def available(self):
        if not self.base:
            return False
        try:
            result = await asyncio.to_thread(self._call, "/healthz")
            return result.get("ready") is True and result.get("model") == MODEL
        except Exception:
            return False


class CaptionStream:
    def __init__(self, service, emit, log=lambda *a, **kw: None):
        self.service, self.emit, self.log = service, emit, log
        self.model = MODEL
        self.pending, self.audio = bytearray(), bytearray()
        self.silence = self.frames = self.turn = 0
        self.last_partial = 0
        self.queue = asyncio.Queue(4)
        self.live = True
        self.task = asyncio.create_task(self._run())

    def feed(self, pcm):
        if not self.live:
            return
        self.pending.extend(pcm)
        while len(self.pending) >= 640:
            chunk = bytes(self.pending[:640])
            del self.pending[:640]
            samples = array.array('h', chunk)
            if sys.byteorder != 'little':
                samples.byteswap()
            loud = sum(int(x) * int(x) for x in samples) / len(samples) > 120 ** 2
            if loud or self.audio:
                self.audio.extend(chunk)
                self.frames += 1
                self.silence = 0 if loud else self.silence + 1
                if self.silence >= 30 or self.frames >= 1000:
                    if self.frames - self.silence >= 8:
                        self._schedule(True)
                    self.audio.clear()
                    self.silence = self.frames = self.last_partial = 0
                    self.turn += 1
                elif self.frames - self.last_partial >= 100:
                    self._schedule(False)
                    self.last_partial = self.frames

    def _schedule(self, final):
        item = (self.turn, bytes(self.audio), final)
        # Supersede snapshots of this turn, preserve completed other turns.
        kept = []
        while not self.queue.empty():
            old = self.queue.get_nowait()
            if old[0] != self.turn:
                kept.append(old)
        for old in kept:
            self.queue.put_nowait(old)
        if self.queue.full():
            self.live = False
            self.log("caption_overload")
            return
        self.queue.put_nowait(item)

    async def _run(self):
        try:
            await self.emit({"type": "caption.state", "state": "on", "model": MODEL})
            while self.live:
                turn, pcm, final = await self.queue.get()
                started = time.monotonic()
                data = await asyncio.to_thread(self.service._call, "/transcribe", pcm)
                text = data.get("text")
                if not isinstance(text, str):
                    raise ValueError("Invalid ASR response")
                if not self.live:
                    break
                await self.emit({"type": "user.text", "text": text[:4000], "final": final,
                                 "snapshot": True, "turn": turn, "source": MODEL})
                self.log("caption_result", elapsed_ms=round((time.monotonic() - started) * 1000), final=final)
            if not self.live:
                await self.emit({"type": "caption.state", "state": "off", "reason": "overloaded"})
        except asyncio.CancelledError:
            raise
        except Exception as error:
            self.live = False
            self.log("caption_error", error=type(error).__name__)
            await self.emit({"type": "caption.state", "state": "off", "reason": "unavailable"})

    async def close(self):
        self.live = False
        self.task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await self.task

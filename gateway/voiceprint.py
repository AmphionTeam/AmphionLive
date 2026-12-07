"""Target-speaker captions (labs): voiceprints enrolled with the TS-ASR service, and a per-call stream that
captions only the selected voice.

Off unless DUPLEX_TSASR_URL (e.g. https://test-api.amphion.top) and DUPLEX_TSASR_KEY_FILE (JSON with "api_key",
0600) are set. The key never leaves the gateway: browsers enroll through /auth/voiceprints and calls get a
short-lived token per stream. Only captions change; the model hears the same audio as before.

To the client, during a call that sent "voiceprint" in session.start:
  {"type": "focus.state", "state": "on" | "off", "reason"?}   on once the stream is up; off when it ends early
  {"type": "user.focus", "turn": n, "text": "...", "final": bool}   the target speaker's words (a whole-turn
                                                                  snapshot, not a delta); other voices never appear
"""

import asyncio
import contextlib
import json
import os
import urllib.error
import urllib.parse
import urllib.request
import uuid

from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed

ENROLL_CLIPS = 3
QUEUE_LIMIT = 100           # ~10 s of 100 ms chunks; beyond that the stream is behind and drops audio
SEND_BYTES = 3200           # 100 ms of 16 kHz PCM16


class VoiceprintError(Exception):
    """``code`` is safe for the client; ``audio_index`` names the clip the service rejected."""

    def __init__(self, code, status=422, audio_index=None):
        super().__init__(code)
        self.code, self.status, self.audio_index = code, status, audio_index


class TsAsr:
    def __init__(self, base=None, key_file=None, model=None, timeout=30.0):
        self.base = (base if base is not None else os.environ.get("DUPLEX_TSASR_URL", "")).rstrip("/")
        self.key_file = key_file if key_file is not None else os.environ.get("DUPLEX_TSASR_KEY_FILE", "")
        self.model = model or os.environ.get("DUPLEX_TSASR_MODEL", "fourhz-focus")
        scheme, _, host = self.base.partition("://")
        self.ws_base = os.environ.get("DUPLEX_TSASR_WS_URL") or f"{'wss' if scheme == 'https' else 'ws'}://{host}"
        self.timeout = timeout

    @property
    def enabled(self):
        return bool(self.base and self.key_file and os.path.isfile(self.key_file))

    def _key(self):
        with open(self.key_file, encoding="utf-8") as handle:
            return json.load(handle)["api_key"]

    def _call(self, method, path, body=None, content_type=None):
        """Blocking HTTP to the service: (status, parsed JSON or {})."""
        headers = {"X-API-Key": self._key()}
        if content_type:
            headers["Content-Type"] = content_type
        request = urllib.request.Request(self.base + path, data=body, method=method, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                status, raw = response.status, response.read()
        except urllib.error.HTTPError as failure:
            status, raw = failure.code, failure.read()
        try:
            data = json.loads(raw) if raw else {}
        except ValueError:
            data = {}
        return status, data if isinstance(data, dict) else {}

    async def _run(self, *args):
        return await asyncio.get_running_loop().run_in_executor(None, self._call, *args)

    async def enroll(self, name, clips):
        """Three WAV clips of one voice -> enrollment id. Raises VoiceprintError with the service's reason."""
        boundary = uuid.uuid4().hex
        parts = []
        for index, clip in enumerate(clips):
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="audio"; filename="clip{index}.wav"'
                         f'\r\nContent-Type: audio/wav\r\n\r\n'.encode() + clip + b"\r\n")
        for field, value in (("name", name), ("scope", "api_key")):
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{field}"\r\n\r\n{value}\r\n'.encode())
        body = b"".join(parts) + f"--{boundary}--\r\n".encode()
        status, data = await self._run("POST", "/v1/speaker-enrollments", body,
                                       f"multipart/form-data; boundary={boundary}")
        if status == 200 and data.get("status") == "ready" and data.get("speaker_identity_available"):
            return data["enrollment_id"]
        if status == 200:   # stored, but no identity could be built (a clip under ~5 s of speech)
            with contextlib.suppress(Exception):
                await self.delete(data.get("enrollment_id"))
            raise VoiceprintError("insufficient_speech")
        # e.g. 422 {"audio_index": 0, "error_code": "speaker_samples_inconsistent", "message": "..."}
        code, index = str(data.get("error_code") or ""), data.get("audio_index")
        if status in (400, 422) and code:
            raise VoiceprintError(code, 422, index if isinstance(index, int) else None)
        raise VoiceprintError("voiceprint_unavailable", 503)

    async def delete(self, enrollment_id):
        if not enrollment_id:
            return
        status, _ = await self._run("DELETE", "/v1/speaker-enrollments/" + urllib.parse.quote(enrollment_id, safe=""))
        if status not in (200, 204, 404):
            raise VoiceprintError("voiceprint_unavailable", 503)

    async def stream_url(self, enrollment_id):
        body = json.dumps({"resource": "asr.clean_stream", "max_session_seconds": 1800}).encode()
        status, data = await self._run("POST", "/auth/v1/ephemeral-tokens", body, "application/json")
        token = data.get("access_token")
        if status != 200 or not token:
            raise VoiceprintError("voiceprint_unavailable", 503)
        query = urllib.parse.urlencode({"sample_rate": 16000, "encoding": "pcm_s16le", "speech_model": self.model,
                                        "fourhz_enrollment_id": enrollment_id, "fourhz_speaker_vad": "true",
                                        "token": token})
        return f"{self.ws_base}/v1/asr/realtime?{query}"


class FocusStream:
    """One call's target-speaker stream: ``feed`` the call's 16 kHz PCM16, ``send`` gets the client frames."""

    def __init__(self, tsasr, enrollment_id, send, log=lambda *a, **k: None):
        self.tsasr, self.enrollment_id, self.send, self.log = tsasr, enrollment_id, send, log
        self.queue = asyncio.Queue(QUEUE_LIMIT)
        self.pending = bytearray()
        self.dropped = 0
        self.live = True
        self.task = asyncio.get_running_loop().create_task(self._run())

    def feed(self, pcm):
        if not self.live:
            return
        self.pending += pcm
        while len(self.pending) >= SEND_BYTES:
            chunk, self.pending = bytes(self.pending[:SEND_BYTES]), self.pending[SEND_BYTES:]
            try:
                self.queue.put_nowait(chunk)
            except asyncio.QueueFull:
                self.dropped += 1

    async def close(self):
        self.live = False
        with contextlib.suppress(asyncio.QueueFull):
            self.queue.put_nowait(None)
        try:
            await asyncio.wait_for(asyncio.shield(self.task), 3)
        except (asyncio.TimeoutError, Exception):
            self.task.cancel()
            with contextlib.suppress(BaseException):
                await self.task

    async def _emit(self, frame):
        with contextlib.suppress(Exception):
            await self.send(json.dumps(frame, ensure_ascii=False))

    async def _run(self):
        reason = "closed"
        try:
            url = await self.tsasr.stream_url(self.enrollment_id)
            async with connect(url, max_size=2**20, open_timeout=10) as ws:
                reader = asyncio.ensure_future(self._read(ws))
                writer = asyncio.ensure_future(self._write(ws))
                done, _ = await asyncio.wait([reader, writer], return_when=asyncio.FIRST_COMPLETED)
                if writer in done and not reader.done():   # the call ended: let the last turn come back
                    with contextlib.suppress(asyncio.TimeoutError, Exception):
                        await asyncio.wait_for(reader, 3)
                for task in (reader, writer):
                    task.cancel()
                reason = reader.result() if reader.done() and not reader.cancelled() and not reader.exception() \
                    else reason
        except asyncio.CancelledError:
            raise
        except VoiceprintError as failure:
            reason = failure.code
        except Exception as failure:
            reason = "voiceprint_unavailable"
            self.log("focus_error", error=type(failure).__name__)
        self.live = False
        if reason != "closed":
            await self._emit({"type": "focus.state", "state": "off", "reason": reason})
        self.log("focus_end", reason=reason, dropped=self.dropped)

    async def _write(self, ws):
        while True:
            chunk = await self.queue.get()
            if chunk is None:
                with contextlib.suppress(ConnectionClosed):
                    await ws.send(json.dumps({"type": "Terminate"}))
                return
            await ws.send(chunk)

    async def _read(self, ws):
        """Returns why the stream ended: "closed" after Termination, else the service's reason."""
        try:
            async for message in ws:
                if not isinstance(message, str):
                    continue
                with contextlib.suppress(ValueError):
                    frame = json.loads(message)
                    if not isinstance(frame, dict):
                        continue
                    kind = frame.get("type")
                    if kind == "Begin":
                        await self._emit({"type": "focus.state", "state": "on"})
                    elif kind == "Turn":
                        await self._turn(frame)
                    elif kind == "Termination":
                        return "closed"
                    elif kind == "Error":
                        return "voiceprint_unavailable"
        except ConnectionClosed:
            pass
        return "closed" if not self.live else "voiceprint_unavailable"

    async def _turn(self, frame):
        final = bool(frame.get("end_of_turn"))
        text = frame.get("transcript") or frame.get("utterance") or ""
        if not isinstance(text, str) or not text.strip():
            return
        if final and str(frame.get("speaker_label", "")).upper() == "UNKNOWN":
            # A finished turn the service could not tie to the voiceprint: someone else, or a quiet / far
            # sound it may have made up. Tell the client to drop the partial it shows.
            await self._emit({"type": "user.focus", "turn": frame.get("turn_order"), "text": "", "final": True})
            return
        await self._emit({"type": "user.focus", "turn": frame.get("turn_order"), "text": text.strip(),
                          "final": final})

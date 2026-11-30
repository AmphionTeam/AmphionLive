"""Fast deterministic tests for the local FastAPI WebSocket server (/ws/amphionlive & /v1/realtime)."""

from __future__ import annotations

import base64
import json
import sys
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.engine import DuplexFrameOutput
from amphionlive_mlx.server import create_app
from amphionlive_mlx.spec import FRAME_SAMPLES, OUTPUT_SAMPLE_RATE_HZ
from amphionlive_mlx.thinker import ParsedToolCall


class _StubEngine:
    def __init__(self) -> None:
        self.model_dir = Path("/tmp/stub-amphionlive-mlx")
        self.talker_backend_kind = "dots"
        self.default_voice = "serena"
        self.output_sample_rate_hz = OUTPUT_SAMPLE_RATE_HZ
        self.voices = ("serena", "ryan")
        self.queued_inserts: list[tuple[str, str]] = []

    def open_session(self, session_id: str, **_kwargs: Any) -> dict[str, Any]:
        return {"id": session_id, "step": 0}

    def queue_text_insert(self, _session: dict[str, Any], role: str, text: str) -> None:
        self.queued_inserts.append((role, text))

    def step_pcm16_frame(
        self, session: dict[str, Any], _pcm16_bytes: bytes, *, eos: bool = False
    ) -> DuplexFrameOutput:
        fi = session["step"]
        session["step"] += 1
        if fi == 0:
            return DuplexFrameOutput(
                frame_index=fi,
                reply_id=1,
                reply_started=True,
                text_delta="Hello ",
                reply_text="Hello ",
                pcm_patches=[b"\x01\x00" * 160],
                total_ms=12.5,
            )
        if fi == 1:
            return DuplexFrameOutput(
                frame_index=fi,
                reply_id=1,
                text_delta="world!",
                reply_text="Hello world!",
                tool_calls=[ParsedToolCall(name="weather", arguments={"city": "Shenzhen"}, text="")],
                reply_finished=True,
                reply_done_reason="eos",
                total_ms=14.0,
            )
        if fi == 2:
            return DuplexFrameOutput(
                frame_index=fi,
                reply_id=2,
                reply_started=True,
                text_delta="Sure, ",
                reply_text="Sure, ",
                total_ms=11.0,
            )
        if fi == 3:
            return DuplexFrameOutput(
                frame_index=fi,
                reply_id=2,
                yield_fired=True,
                yield_prob=0.73,
                reply_finished=True,
                reply_done_reason="yield",
                reply_text="Sure, ",
                total_ms=10.5,
            )
        return DuplexFrameOutput(frame_index=fi, eos=eos, total_ms=8.0)


def test_amphionlive_ws_wire_protocol() -> None:
    stub = _StubEngine()
    app = create_app(stub)  # type: ignore[arg-type]
    client = TestClient(app)

    assert client.get("/healthz").json() == {"ok": True, "backend": "mlx", "talker": "dots"}
    st = client.get("/status").json()
    assert st["voices"] == ["serena", "ryan"] and st["output_sample_rate"] == 48000

    frame = bytes(FRAME_SAMPLES * 2)
    with client.websocket_connect("/ws/amphionlive") as ws:
        ws.send_text(json.dumps({"type": "session.start", "mode": "delegation", "voice": "serena"}))
        ready = json.loads(ws.receive_text())
        assert ready["type"] == "session.ready"
        assert ready["mode"] == "delegation"
        assert ready["frame_ms"] == 80

        # Frame 0: reply.started + reply.text + binary PCM patch
        ws.send_bytes(frame)
        m1 = json.loads(ws.receive_text())
        m2 = json.loads(ws.receive_text())
        pcm = ws.receive_bytes()
        assert m1["type"] == "reply.started"
        assert m2["type"] == "reply.text" and m2["delta"] == "Hello "
        assert len(pcm) == 320

        # Frame 1: reply.text + tool_call + reply.done
        ws.send_bytes(frame)
        m3 = json.loads(ws.receive_text())
        m4 = json.loads(ws.receive_text())
        m5 = json.loads(ws.receive_text())
        assert m3["type"] == "reply.text" and m3["delta"] == "world!"
        assert m4["type"] == "tool_call" and m4["name"] == "weather"
        assert m5["type"] == "reply.done" and m5["reason"] == "eos"

        # Text insert (tool result)
        ws.send_text(json.dumps({"type": "input.text", "role": "tool", "text": "26C sunny"}))

        # Frame 2 & 3: reply.started -> barge-in yield -> reply.done(yield)
        ws.send_bytes(frame)
        assert json.loads(ws.receive_text())["type"] == "reply.started"
        assert json.loads(ws.receive_text())["type"] == "reply.text"
        ws.send_bytes(frame)
        y_ev = json.loads(ws.receive_text())
        d_ev = json.loads(ws.receive_text())
        assert y_ev["type"] == "yield" and y_ev["prob"] == 0.73
        assert d_ev["type"] == "reply.done" and d_ev["reason"] == "yield"

        ws.send_text(json.dumps({"type": "session.end"}))

    assert stub.queued_inserts == [("tool", "26C sunny")]


def test_openai_realtime_ws_wire_protocol() -> None:
    stub = _StubEngine()
    app = create_app(stub)  # type: ignore[arg-type]
    client = TestClient(app)

    frame_b64 = base64.b64encode(bytes(FRAME_SAMPLES * 2)).decode("ascii")
    with client.websocket_connect("/v1/realtime") as ws:
        assert json.loads(ws.receive_text())["type"] == "session.created"
        ws.send_text(json.dumps({"type": "session.update", "session": {"voice": "ryan"}}))
        assert json.loads(ws.receive_text())["type"] == "session.updated"

        # Frame 0
        ws.send_text(json.dumps({"type": "input_audio_buffer.append", "audio": frame_b64}))
        assert json.loads(ws.receive_text())["type"] == "response.created"
        t0 = json.loads(ws.receive_text())
        a0 = json.loads(ws.receive_text())
        assert t0["type"] == "response.audio_transcript.delta" and t0["delta"] == "Hello "
        assert a0["type"] == "response.audio.delta" and len(base64.b64decode(a0["delta"])) == 320

        # Frame 1
        ws.send_text(json.dumps({"type": "input_audio_buffer.append", "audio": frame_b64}))
        assert json.loads(ws.receive_text())["type"] == "response.audio_transcript.delta"
        done1 = json.loads(ws.receive_text())
        assert done1["type"] == "response.done" and done1["response"]["status"] == "completed"

        # Frames 2 & 3 -> barge-in cancelled
        ws.send_text(json.dumps({"type": "input_audio_buffer.append", "audio": frame_b64}))
        assert json.loads(ws.receive_text())["type"] == "response.created"
        assert json.loads(ws.receive_text())["type"] == "response.audio_transcript.delta"
        ws.send_text(json.dumps({"type": "input_audio_buffer.append", "audio": frame_b64}))
        done2 = json.loads(ws.receive_text())
        assert done2["type"] == "response.done" and done2["response"]["status"] == "cancelled"

        ws.send_text(json.dumps({"type": "input_audio_buffer.commit"}))
        assert json.loads(ws.receive_text())["type"] == "input_audio_buffer.committed"

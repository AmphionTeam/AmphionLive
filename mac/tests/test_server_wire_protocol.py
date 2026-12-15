"""Fast deterministic tests for the local FastAPI WebSocket server (/ws/amphionlive & /v1/realtime)."""

from __future__ import annotations

import base64
import json
import sys
import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.engine import AmphionLiveMLXEngine, DuplexFrameOutput
from amphionlive_mlx.server import create_app
from amphionlive_mlx.spec import DEFAULT_VOICE, FRAME_SAMPLES, OUTPUT_SAMPLE_RATE_HZ
from amphionlive_mlx.thinker import ParsedToolCall


class _StubEngine:
    def __init__(self) -> None:
        self.model_dir = Path("/tmp/stub-amphionlive-mlx")
        self.talker_backend_kind = "dots"
        self.default_voice = DEFAULT_VOICE
        self.output_sample_rate_hz = OUTPUT_SAMPLE_RATE_HZ
        self.voices = ("serena", "ryan")
        self.queued_inserts: list[tuple[str, str]] = []

    def open_session(self, session_id: str, **_kwargs: Any) -> dict[str, Any]:
        return {"id": session_id, "step": 0}

    def queue_text_insert(self, _session: dict[str, Any], role: str, text: str) -> None:
        self.queued_inserts.append((role, text))

    def step_pcm16_frame(
        self, session: dict[str, Any], _pcm16_bytes: bytes, *, eos: bool = False, playback_pending=None
    ) -> DuplexFrameOutput:
        assert playback_pending is None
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
        assert ready["voice"] == "serena"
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


def test_websocket_delivers_audio_before_a_tool_frame_returns():
    received = threading.Event()

    class SlowTool(_StubEngine):
        def open_session(self, *args, on_audio, **kwargs):
            return SimpleNamespace(on_audio=on_audio, frame_counter=0, draining_reply_id=None)

        def step_pcm16_frame(self, session, pcm, *, eos=False, playback_pending=None):
            session.frame_counter += 1
            if session.frame_counter == 1:
                return DuplexFrameOutput(frame_index=0, reply_started=True, pcm_patches=[b"start!"])
            assert playback_pending
            session.on_audio(b"middle")
            assert received.wait(3), "tool decoding blocked delivery"
            session.on_audio(b"last")
            session.draining_reply_id = 1
            session.audio_samples, session.finish_samples = 8, 4
            call = ParsedToolCall(name="lookup", arguments={}, text="")
            return DuplexFrameOutput(frame_index=1, tool_calls=[call])

    with TestClient(create_app(SlowTool())).websocket_connect("/ws/amphionlive") as ws:
        ws.send_json({"type": "session.start", "mode": "delegation", "playback_feedback": True})
        assert ws.receive_json()["type"] == "session.ready"
        ws.send_bytes(bytes(2 * FRAME_SAMPLES * 2))
        assert ws.receive_json()["type"] == "reply.started"
        assert ws.receive_bytes() == b"start!"
        assert ws.receive_bytes() == b"middle"
        received.set()
        assert ws.receive_bytes() == b"last"
        assert ws.receive_json()["type"] == "tool_call"
        assert ws.receive_json() == {"type": "audio.end", "id": "1", "samples": 8, "finish_samples": 4}


@pytest.mark.parametrize("action", ["drain", "interrupt", "timeout"])
def test_feedback_orders_final_pcm_and_accepts_only_the_current_ack(action, monkeypatch):
    class Player(_StubEngine):
        finish_playback = AmphionLiveMLXEngine.finish_playback
        thinker = SimpleNamespace(finish_spoken_reply=lambda _: (7, "Hello"))

        def open_session(self, *args, **kwargs):
            return SimpleNamespace(frame_counter=0, draining_reply_id=None,
                                   thinker=SimpleNamespace(active_reply=SimpleNamespace(reply_id=7)))

        def step_pcm16_frame(self, session, pcm, *, eos=False, playback_pending=None):
            session.frame_counter += 1
            if session.frame_counter == 1:
                assert playback_pending is False
                session.draining_reply_id = 7
                session.audio_samples, session.finish_samples = 5, 4
                return DuplexFrameOutput(frame_index=0, reply_id=7, reply_started=True, text_delta="Hello",
                                         pcm_patches=[b"last patch"])
            assert playback_pending and session.draining_reply_id == 7
            session.draining_reply_id = None
            return DuplexFrameOutput(frame_index=1, reply_id=7, yield_fired=True,
                                     reply_finished=True, reply_done_reason="yield")

    if action == "timeout":
        monkeypatch.setattr("amphionlive_mlx.server.PLAYBACK_TIMEOUT_S", 0.05)
    frame = bytes(FRAME_SAMPLES * 2)
    with TestClient(create_app(Player())).websocket_connect("/ws/amphionlive") as ws:
        ws.send_json({"type": "session.start", "playback_feedback": True})
        assert ws.receive_json()["type"] == "session.ready"
        ws.send_bytes(frame)
        assert ws.receive_json()["type"] == "reply.started"
        assert ws.receive_json()["type"] == "reply.text"
        assert ws.receive_bytes() == b"last patch"
        assert ws.receive_json() == {"type": "audio.end", "id": "7", "samples": 5, "finish_samples": 4}
        ws.send_json({"type": "playback.drained", "id": "6"})
        if action == "interrupt":
            ws.send_bytes(frame)
            event = ws.receive_json()
            assert event["type"] == "yield" and event["audio_complete"]
        elif action == "drain":
            ws.send_json({"type": "playback.drained", "id": "7"})
        done = ws.receive_json()
        assert done["type"] == "reply.done" and done["text"] == "Hello"
        assert done["reason"] == ("yield" if action == "interrupt" else "eos")
        ws.send_json({"type": "playback.drained", "id": "7"})
        ws.send_json({"type": "probe"})
        assert ws.receive_json()["type"] == "error"  # no duplicate reply.done


def test_openai_realtime_ws_wire_protocol(caplog) -> None:
    stub = _StubEngine()
    app = create_app(stub)  # type: ignore[arg-type]
    client = TestClient(app)

    frame_b64 = base64.b64encode(bytes(FRAME_SAMPLES * 2)).decode("ascii")
    with client.websocket_connect("/v1/realtime") as ws:
        created = json.loads(ws.receive_text())
        assert created["type"] == "session.created"
        assert created["session"]["voice"] == "ryan"
        ws.send_text(json.dumps({"type": "session.update", "session": {"voice": "serena"}}))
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
        assert [m for m in caplog.messages if "no_tool_handler" in m] == [
            "Dropped generated tool call: frame=1 reason=no_tool_handler consumer=/v1/realtime"
        ]

        # Frames 2 & 3 -> barge-in cancelled
        ws.send_text(json.dumps({"type": "input_audio_buffer.append", "audio": frame_b64}))
        assert json.loads(ws.receive_text())["type"] == "response.created"
        assert json.loads(ws.receive_text())["type"] == "response.audio_transcript.delta"
        ws.send_text(json.dumps({"type": "input_audio_buffer.append", "audio": frame_b64}))
        done2 = json.loads(ws.receive_text())
        assert done2["type"] == "response.done" and done2["response"]["status"] == "cancelled"

        ws.send_text(json.dumps({"type": "input_audio_buffer.commit"}))
        assert json.loads(ws.receive_text())["type"] == "input_audio_buffer.committed"


def test_websocket_preserves_steer_and_typed_delegations():
    stub = _StubEngine()
    for mode in ("steer", None):
        call = ParsedToolCall(name="delegate", arguments={"kind": "cancel", "text": "Stop the task."},
                              text="<raw>", delegate_mode=mode)
        stub.step_pcm16_frame = lambda *a, **kw: DuplexFrameOutput(frame_index=0, tool_calls=[call])
        with TestClient(create_app(stub)).websocket_connect("/ws/amphionlive") as ws:
            ws.send_json({"type": "session.start", "mode": "delegation"})
            assert ws.receive_json()["type"] == "session.ready"
            ws.send_bytes(bytes(FRAME_SAMPLES * 2))
            assert ws.receive_json() == {"type": "tool_call", "frame": 0, **call.to_payload_dict()}


def test_mlx_keeps_model_task_text_even_if_client_requests_delegation_asr():
    stub = _StubEngine()
    call = ParsedToolCall(name="delegate", arguments={"kind": "task", "text": "Check order W4802."},
                          text="<raw>", delegate_mode="steer")
    stub.step_pcm16_frame = lambda *a, **kw: DuplexFrameOutput(frame_index=0, tool_calls=[call])
    with TestClient(create_app(stub)).websocket_connect("/ws/amphionlive") as ws:
        ws.send_json({"type": "session.start", "mode": "delegation", "delegation_asr": True})
        assert ws.receive_json()["type"] == "session.ready"
        ws.send_bytes(bytes(FRAME_SAMPLES * 2))
        assert ws.receive_json() == {"type": "tool_call", "frame": 0, **call.to_payload_dict()}


def test_memory_note_reaches_the_client_without_appearing_in_diagnostics(caplog):
    stub = _StubEngine()
    call = ParsedToolCall(name="memory", arguments={"op": "add", "text": "private note"},
                          text="<raw>private note</raw>")
    stub.step_pcm16_frame = lambda *a, **kw: DuplexFrameOutput(frame_index=0, tool_calls=[call])
    with caplog.at_level("INFO", logger="amphionlive_mlx.server"):
        with TestClient(create_app(stub)).websocket_connect("/ws/amphionlive") as ws:
            ws.send_json({"type": "session.start", "mode": "delegation"})
            assert ws.receive_json()["type"] == "session.ready"
            ws.send_bytes(bytes(FRAME_SAMPLES * 2))
            event = ws.receive_json()
            assert event["arguments"] == call.arguments and event["text"] == call.text
    assert "memory" in caplog.text and "private note" not in caplog.text


def test_session_prompt_options_reach_the_engine_and_effective_tools_are_returned():
    from types import SimpleNamespace

    stub = _StubEngine()
    tool = {"name": "lookup", "description": "Search", "parameters": {}}

    def open_session(sid, **kwargs):
        assert kwargs["without_tools"] == ["delegate", "memory"]
        assert kwargs["session_tools"] == [tool]
        return SimpleNamespace(thinker=SimpleNamespace(
            system_text="Use lookup", system_tools=[{"type": "function", "function": tool}]
        ))

    stub.open_session = open_session
    with TestClient(create_app(stub)).websocket_connect("/ws/amphionlive") as ws:
        ws.send_json({"type": "session.start", "mode": "delegation", "session_tools": [tool],
                      "without_tools": ["delegate", "memory"], "show_prompt": True})
        ready = ws.receive_json()
        assert ready["voice"] == "ryan"
        assert ready["system_prompt"] == "Use lookup"
        assert ready["tools"] == [tool]

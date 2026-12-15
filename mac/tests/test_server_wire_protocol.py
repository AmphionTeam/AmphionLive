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

from amphionlive_mlx.engine import AmphionLiveMLXEngine, DuplexFrameOutput, DuplexSession
from amphionlive_mlx.server import _SessionInputs, create_app
from amphionlive_mlx.spec import DEFAULT_VOICE, FRAME_SAMPLES, OUTPUT_SAMPLE_RATE_HZ, DECODE_PRESET_V4_1
from amphionlive_mlx.thinker import ParsedToolCall, ThinkerFrameResult, ThinkerSessionState


class _StubEngine:
    def __init__(self) -> None:
        self.model_dir = Path("/tmp/stub-amphionlive-mlx")
        self.talker_backend_kind = "dots"
        self.default_voice = DEFAULT_VOICE
        self.output_sample_rate_hz = OUTPUT_SAMPLE_RATE_HZ
        self.voices = ("serena", "ryan")
        self.queued_inserts: list[tuple[str, str]] = []

    def open_session(self, session_id: str, **kwargs: Any) -> DuplexSession:
        state = ThinkerSessionState(mode="delegation", decode_preset=DECODE_PRESET_V4_1,
                                    system_ids=[], prev_token_id=0, kv_cache=[])
        return DuplexSession(session_id, "delegation", "en", "ryan", None, state, None,
                             on_input=kwargs.get("on_input"))

    queue_text_insert = AmphionLiveMLXEngine.queue_text_insert

    @property
    def thinker(self):
        return SimpleNamespace(queue_insert=lambda state, role, text: self.queued_inserts.append((role, text)))

    def step_pcm16_frame(
        self, session: DuplexSession, _pcm16_bytes: bytes, *, eos: bool = False, playback_pending=None
    ) -> DuplexFrameOutput:
        assert playback_pending is None
        fi = session.thinker.frame_index
        if session.on_input and not eos:
            session.on_input(session, SimpleNamespace(encoder_frame=fi, is_listening_speech=False,
                                                      is_talking_over_speech=False))
        session.thinker.frame_index += 1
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


@pytest.mark.parametrize("first", ["/ws/amphionlive", "/v1/realtime"])
@pytest.mark.parametrize("second", ["/ws/amphionlive", "/v1/realtime"])
def test_decoder_has_one_slot_across_protocols_and_releases_on_disconnect(first, second):
    def open_call(ws, path):
        if path == "/ws/amphionlive":
            ws.send_json({"type": "session.start"})
        return ws.receive_json()

    with TestClient(create_app(_StubEngine())) as client:
        with client.websocket_connect(first) as active:
            assert open_call(active, first)["type"] in ("session.ready", "session.created")
            with client.websocket_connect(second) as other:
                assert open_call(other, second) == {"type": "error", "message": "another session is running"}
                assert other.receive()["code"] == 1013
            assert client.get("/status").json()["active_sessions"] == 1
        assert client.get("/status").json()["active_sessions"] == 0
        with client.websocket_connect(second) as next_call:
            assert open_call(next_call, second)["type"] in ("session.ready", "session.created")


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
        assert ready["agent_event_queue"] is True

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
        assert ws.receive_json() == {"type": "input.read", "role": "tool", "frame": 2}
        assert json.loads(ws.receive_text())["type"] == "reply.started"
        assert json.loads(ws.receive_text())["type"] == "reply.text"
        ws.send_bytes(frame)
        y_ev = json.loads(ws.receive_text())
        d_ev = json.loads(ws.receive_text())
        assert y_ev["type"] == "yield" and y_ev["prob"] == 0.73
        assert d_ev["type"] == "reply.done" and d_ev["reason"] == "yield"

        ws.send_text(json.dumps({"type": "session.end"}))

    assert stub.queued_inserts == [("tool", "26C sunny")]


def test_typed_request_waits_for_quiet_and_is_answered_once():
    engine = _StubEngine()
    session = engine.open_session("s")
    inputs = _SessionInputs(engine, {})
    state = session.thinker
    quiet = SimpleNamespace(encoder_frame=0, is_listening_speech=False, is_talking_over_speech=False)
    inputs.enqueue({"role": "user", "text": "context", "respond": False})
    inputs.before_frame(session, quiet)
    assert not state.should_force_reply(0, 0) and session.typed_turn == 0
    inputs.enqueue({"role": "user", "text": "question?", "respond": True})
    inputs.before_frame(session, quiet)
    state.block_listening = [True, False, False, False]
    assert session.typed_turn == 1 and not state.should_force_reply(0, 0)
    state.is_open = True
    assert not state.should_force_reply(1, 0)
    state.is_open = False
    assert state.should_force_reply(2, 0)
    state.mark_answered()
    assert not state.should_force_reply(3, 0)


def test_user_correction_precedes_older_result_and_supersedes_held_progress():
    class TwoAnswers(_StubEngine):
        def step_pcm16_frame(self, session, *args, **kwargs):
            out = super().step_pcm16_frame(session, *args, **kwargs)
            if out.frame_index == 3:
                out.yield_fired, out.reply_done_reason = False, "eos"
            return out

    engine = TwoAnswers()
    frame = bytes(FRAME_SAMPLES * 2)
    with TestClient(create_app(engine)).websocket_connect("/ws/amphionlive") as ws:
        ws.send_json({"type": "session.start", "mode": "delegation"})
        assert ws.receive_json()["type"] == "session.ready"
        ws.send_bytes(frame * 2)
        assert ws.receive_json()["type"] == "reply.started"
        assert ws.receive_json()["type"] == "reply.text"
        ws.receive_bytes()
        assert ws.receive_json()["type"] == "reply.text"
        assert ws.receive_json()["type"] == "tool_call"
        assert ws.receive_json()["type"] == "reply.done"
        ws.send_json({"type": "input.text", "role": "user", "text": "correction", "respond": True})
        progress = {"type": "input.text", "role": "tool", "text": "progress",
                    "agent_event": {"call_id": "one", "kind": "progress"}}
        ws.send_json(progress)
        ws.send_bytes(frame)
        assert ws.receive_json()["type"] == "tool.held"
        assert ws.receive_json()["role"] == "user"
        assert ws.receive_json()["type"] == "reply.started"
        assert ws.receive_json()["type"] == "reply.text"
        ws.send_json({**progress, "text": "result", "agent_event": {"call_id": "one", "kind": "result"}})
        ws.send_bytes(frame)
        assert ws.receive_json()["type"] == "reply.done"
        assert engine.queued_inserts == [("user", "correction")]
        ws.send_bytes(frame)
        assert ws.receive_json()["type"] == "tool.released"
        assert ws.receive_json()["role"] == "tool"
        assert engine.queued_inserts == [("user", "correction"), ("tool", "result")]


def test_tool_events_are_correlated_until_the_next_encoder_frame():
    engine = _StubEngine()
    inputs = _SessionInputs(engine, {})
    session = engine.open_session("s")
    for key, kind, label in (("a", "progress", "old"), ("b", "progress", "other"), ("a", "result", "final"),
                             ("a", "progress", "late"), ("a", "result", "duplicate")):
        inputs.enqueue({"role": "tool", "text": label, "agent_event": {"kind": kind, "call_id": key}})
    block = SimpleNamespace(encoder_frame=None, is_listening_speech=False, is_talking_over_speech=False)
    inputs.before_frame(session, block)
    assert not engine.queued_inserts
    block.encoder_frame = 0
    inputs.before_frame(session, block)
    assert engine.queued_inserts == [("tool", "other"), ("tool", "final")]
    assert inputs.events[0]["reason"] == "agent_progress_superseded"


def test_new_spoken_turn_supersedes_only_older_tagged_results(monkeypatch):
    stub = _StubEngine()
    engine = object.__new__(AmphionLiveMLXEngine)
    engine.output_sample_rate_hz = OUTPUT_SAMPLE_RATE_HZ
    engine.talker = None
    engine.thinker = stub.thinker
    engine.thinker.spec = SimpleNamespace(user_frame_lag=1)
    engine.thinker.step_frame = lambda state, *_a, **_kw: ThinkerFrameResult(frame_index=state.frame_index)
    inputs = _SessionInputs(engine, {})
    session = stub.open_session("s", on_input=inputs.before_frame)
    session.frame_counter = 9
    now = 0.0
    monkeypatch.setattr("amphionlive_mlx.server.time", SimpleNamespace(monotonic=lambda: now))
    inputs.hold.observe({"type": "tool_call"}, now)
    block = SimpleNamespace(encoder_frame=0, is_listening_speech=True, is_talking_over_speech=False,
                            speech_probability=1., block_rms=0.015, total_ms=0.)
    engine.perception = SimpleNamespace(step_block=lambda *_: block)
    frame = bytes(FRAME_SAMPLES * 2)
    for _ in range(8):
        now += 0.08
        engine.step_pcm16_frame(session, frame)
    assert session.spoken_turns.latest == 10
    assert inputs.hold.unanswered() and inputs.hold.speech is None
    inputs.enqueue({"role": "tool", "text": "old", "tool_call_frame": 9})
    inputs.enqueue({"role": "tool", "text": "same", "tool_call_frame": 10})
    inputs.enqueue({"role": "tool", "text": "untagged"})
    block.is_listening_speech = False
    block.block_rms = block.speech_probability = 0.
    now += 1
    engine.step_pcm16_frame(session, frame)
    assert not stub.queued_inserts
    inputs.hold.observe({"type": "reply.started"}, now)
    inputs.hold.observe({"type": "reply.done", "reason": "eos"}, now)
    engine.step_pcm16_frame(session, frame)
    assert stub.queued_inserts == [("tool", "same"), ("tool", "untagged")]
    assert [e["reason"] for e in inputs.events if e["type"] == "input.deferred"] == ["new_user_turn"]


def test_websocket_delivers_audio_before_a_tool_frame_returns():
    received = threading.Event()
    sessions = []

    class SlowTool(_StubEngine):
        def open_session(self, *args, on_audio, **kwargs):
            session = SimpleNamespace(on_audio=on_audio, frame_counter=0, draining_reply_id=None)
            sessions.append(session)
            return session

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
    assert sessions[0].on_audio is None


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


def test_websocket_steers_and_preserves_generated_kind():
    stub = _StubEngine()
    call = ParsedToolCall(name="delegate", arguments={"kind": "cancel", "text": "Stop the task."}, text="<raw>")
    stub.step_pcm16_frame = lambda *a, **kw: DuplexFrameOutput(frame_index=0, tool_calls=[call])
    with TestClient(create_app(stub)).websocket_connect("/ws/amphionlive") as ws:
        ws.send_json({"type": "session.start", "mode": "delegation"})
        assert ws.receive_json()["type"] == "session.ready"
        ws.send_bytes(bytes(FRAME_SAMPLES * 2))
        assert ws.receive_json() == {"type": "tool_call", "frame": 0, "name": "delegate",
                                     "arguments": call.arguments, "text": call.text, "delegate_mode": "steer"}


def test_mlx_keeps_model_task_text_even_if_client_requests_delegation_asr():
    stub = _StubEngine()
    call = ParsedToolCall(name="delegate", arguments={"kind": "task", "text": "Check order W4802."},
                          text="<raw>")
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
            assert "delegate_mode" not in event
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

"""Paced and backlogged microphone packets on the MLX WebSocket."""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from starlette.websockets import WebSocketState

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.engine import DuplexFrameOutput
from amphionlive_mlx.server import FRAME_BYTES, create_app


def _run(packets, *, paired=True, feedback=False):
    """Preload raw messages without a network or a model. None waits for the first response."""
    calls = []
    events = []
    first_output = asyncio.Event()
    session = SimpleNamespace(draining_reply_id=None, frame_counter=0, audio_samples=1, finish_samples=0)

    def step(session, pcm, *, eos=False, playback_pending=None, **kwargs):
        calls.append((pcm, kwargs, eos, playback_pending))
        i = session.frame_counter
        session.frame_counter += 1
        if feedback and i == 0:
            session.draining_reply_id = 7
            return DuplexFrameOutput(frame_index=i, reply_started=True, reply_id=7, pcm_patches=[b"\x01\x00"])
        return DuplexFrameOutput(frame_index=i, text_delta="." if not eos else "")

    def finish(session, rid):
        calls.append(("drained", rid))
        session.draining_reply_id = None
        return rid, "done"

    engine = SimpleNamespace(
        model_dir=MAC_DIR, default_voice="ryan", output_sample_rate_hz=48000, pair_listening=paired,
        open_session=lambda *args, **kwargs: session, step_pcm16_frame=step, finish_playback=finish,
    )
    messages = iter([{"type": "session.start", "playback_feedback": feedback}, *packets])

    async def receive():
        msg = next(messages)
        if msg is None:
            await first_output.wait()
            msg = next(messages)
        if msg == "disconnect":
            return {"type": "websocket.disconnect"}
        if isinstance(msg, bytes):
            return {"type": "websocket.receive", "bytes": msg}
        return {"type": "websocket.receive", "text": json.dumps(msg)}

    async def send_text(data):
        kind = json.loads(data)["type"]
        events.append(kind)
        if kind == "reply.text":
            first_output.set()

    async def run():
        ws = SimpleNamespace(
            accept=AsyncMock(), receive=receive, send_text=send_text, send_bytes=AsyncMock(),
            application_state=WebSocketState.CONNECTED,
        )
        route = next(r for r in create_app(engine).routes if r.path == "/ws/amphionlive")
        await asyncio.wait_for(route.endpoint(ws), timeout=3)
        assert not (asyncio.all_tasks() - {asyncio.current_task()})

    asyncio.run(run())
    return calls, events


@pytest.mark.parametrize("paired", [True, False, Mock()])
def test_queued_input_keeps_each_frame_once_and_caps_lookahead(paired):
    frames = [bytes([i]) * FRAME_BYTES for i in range(10)]
    calls, _ = _run([b"".join(frames) + b"xx", {"type": "session.end"}], paired=paired)
    assert [p for p, *_ in calls[:-1]] == frames
    for i, (_, kwargs, eos, _) in enumerate(calls[:-1]):
        expected = b"".join(frames[i + 1:i + 8])
        assert kwargs == ({"queued_pcm": expected} if paired is True and expected else {})
        assert not eos
    assert calls[-1] == (b"xx" + bytes(FRAME_BYTES - 2), {}, True, None)


def test_queued_input_stops_at_playback_ack_and_ignores_each_packets_odd_byte():
    a, b, c = (bytes([i]) * FRAME_BYTES for i in range(3))
    calls, events = _run([a + b[:8], b[8:] + b"x", {"type": "playback.drained", "id": "7"},
                          c, "disconnect"], feedback=True)
    assert calls == [
        (a, {"queued_pcm": b}, False, False), (b, {}, False, True),
        ("drained", 7), (c, {}, False, False),
    ]
    assert events == ["session.ready", "reply.started", "audio.end", "reply.text", "reply.done", "reply.text"]


def test_single_frame_does_not_wait_for_future_microphone_input():
    frame = bytes(FRAME_BYTES)
    calls, events = _run([frame, None, "disconnect"])
    assert calls == [(frame, {}, False, None)]
    assert events == ["session.ready", "reply.text"]

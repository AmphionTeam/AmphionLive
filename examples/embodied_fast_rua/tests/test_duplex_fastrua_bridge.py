"""Unit tests for the AmphionLive-1.0 x Fast-RUA embodied full-duplex WebSocket bridge."""

from __future__ import annotations

import json
import sys
from pathlib import Path

EXAMPLE_DIR = Path(__file__).resolve().parents[1]
if str(EXAMPLE_DIR) not in sys.path:
    sys.path.insert(0, str(EXAMPLE_DIR))

from duplex_fastrua_bridge import (
    BYTES_PER_FRAME,
    AmphionFastRuaSession,
    BargeInCommand,
    chunk_pcm16_frames,
    route_delegation,
)


def test_chunk_pcm16_frames_pads_80ms_boundary() -> None:
    frames = chunk_pcm16_frames(b"\x01\x00" * 1500)
    assert len(frames) == 2
    assert all(len(f) == BYTES_PER_FRAME for f in frames)


def test_streaming_asr_defers_backchannels_to_model_and_fires_safety_stop() -> None:
    emitted: list[BargeInCommand] = []
    session = AmphionFastRuaSession(emitted.append)
    session.digest.phase = "moving"
    session.digest.active_goal = "pick up the black bowl"

    # Streaming user.text never hardcodes conversational backchannels ("uh-huh", "mm-hmm") —
    # AmphionLive-1.0 suppresses those natively; negated stops ("don't stop") must not false-brake.
    for caption in ["uh-huh", "mm-hmm, yeah", "don't stop, keep moving"]:
        assert session.handle_ws_message(json.dumps({"type": "user.text", "delta": caption, "final": False})) is None
        assert session.handle_ws_message(json.dumps({"type": "user.text", "text": caption, "final": True})) is None
    assert emitted == []

    # Incremental BPE subwords from Nemotron --user-asr ('Sto' + 'p') fire the emergency brake reflex
    assert session.handle_ws_message(json.dumps({"type": "user.text", "delta": "Sto", "final": False})) is None
    cmd = session.handle_ws_message(json.dumps({"type": "user.text", "delta": "p", "final": False}))
    assert cmd is not None and cmd.kind == "HARD_ABORT"
    assert len(emitted) == 1 and emitted[0].source == "partial_asr_reflex"


def test_motion_continuation_delegation_guard_is_scoped_and_toggleable() -> None:
    # While the arm is already moving, steer-mode delegate(kind="task") on motion-continuation verbs
    # ("keep going", "don't stop") or an active-goal echo is coalesced so velocity stays continuous.
    for phrase in [
        "Ah, looks steady, keep going.",
        "Okay, carry on, don't stop.",
        "继续往前走，别停",
        "move gripper over wooden cabinet",
    ]:
        cmd = route_delegation(
            phrase,
            delegate_kind="task",
            robot_busy=True,
            active_goal="Move gripper over wooden cabinet.",
            filter_continuation_affirmations=True,
        )
        assert cmd.kind == "MOTION_CONTINUE", f"Unexpected brake/replan on {phrase!r}: {cmd}"

    # Researchers benchmarking raw model delegation can disable the continuation guard explicitly
    raw_cmd = route_delegation(
        "Ah, looks steady, keep going.",
        delegate_kind="task",
        robot_busy=True,
        filter_continuation_affirmations=False,
    )
    assert raw_cmd.kind == "HOT_PATCH"


def test_two_stage_speech_hold_to_delegate_hot_patch_and_yield_flush() -> None:
    emitted: list[BargeInCommand] = []
    flushed = [0]
    session = AmphionFastRuaSession(emitted.append, on_speaker_flush=lambda: flushed.__setitem__(0, flushed[0] + 1))
    session.digest.phase = "moving"
    session.digest.active_goal = "move over wooden cabinet"

    # Assistant streams 2 binary 48 kHz audio chunks, then user cuts in -> yield flushes queue
    session.handle_ws_message(b"\x00\x01" * 1920)
    session.handle_ws_message(b"\x00\x01" * 1920)
    assert len(session._speaker_buf) == 2
    session.handle_ws_message(json.dumps({"type": "yield"}))
    assert len(session._speaker_buf) == 0 and flushed[0] == 1

    # Stage 1: Partial subword "Wait" immediately triggers SPEECH_HOLD hover brake
    hold = session.handle_ws_message(json.dumps({"type": "user.text", "delta": "Wait", "final": False}))
    assert hold is not None and hold.kind == "SPEECH_HOLD"

    # Subsequent subwords during the same breath do not re-emit duplicate SPEECH_HOLD
    for sub in [",", " actually", " pick", " up", " the", " black", " bowl"]:
        session.handle_ws_message(json.dumps({"type": "user.text", "delta": sub, "final": False}))
    assert [c.kind for c in emitted] == ["SPEECH_HOLD"]

    # Stage 2: AmphionLive Thinker emits delegate(kind='interrupt') -> resolves HOT_PATCH
    hp = session.handle_ws_message(
        json.dumps(
            {
                "type": "tool_call",
                "name": "delegate",
                "frame": 144,
                "arguments": {
                    "kind": "interrupt",
                    "text": "Pick up the black bowl and place it on the plate instead.",
                },
            }
        )
    )
    assert hp is not None and hp.kind == "HOT_PATCH"
    assert [c.kind for c in emitted] == ["SPEECH_HOLD", "HOT_PATCH"]


def test_progress_notice_throttles_coordinate_only_jitter_and_queue_next() -> None:
    emitted: list[BargeInCommand] = []
    session = AmphionFastRuaSession(emitted.append)

    # Idle without goal -> no spam
    assert session.build_progress_payload_if_changed() is None

    session.digest.phase = "moving"
    session.digest.active_goal = "pick up the black bowl"
    session.digest.ee_xyz = (0.45, -0.10, 0.22)
    first = session.build_progress_payload_if_changed()
    assert first is not None and '"role": "tool"' in first

    # Coordinate change & thinking/moving sub-phase toggle on same goal -> suppressed
    session.digest.phase = "thinking"
    session.digest.ee_xyz = (0.48, -0.14, 0.19)
    assert session.build_progress_payload_if_changed() is None

    # Grasping object (holding=False -> True) IS a semantic transition -> emitted
    session.digest.holding = True
    second = session.build_progress_payload_if_changed()
    assert second is not None and "holding=yes" in second

    # Sequential follow-up -> QUEUE_NEXT
    q = session.handle_ws_message(
        json.dumps(
            {
                "type": "tool_call",
                "name": "delegate",
                "arguments": {"kind": "task", "text": "After you finish placing it, return home."},
            }
        )
    )
    assert q is not None and q.kind == "QUEUE_NEXT"


def test_continuation_tolerates_missing_s_but_preserves_a_new_goal():
    assert route_delegation("Ah, look steady, keep going.", delegate_kind="task", robot_busy=True).kind == "MOTION_CONTINUE"
    assert route_delegation("Look at the bowl instead.", delegate_kind="task", robot_busy=True).kind == "HOT_PATCH"


def test_model_disconnect_ends_unbounded_microphone_input():
    import asyncio

    import websockets

    async def exercise():
        async def disconnect(ws):
            assert json.loads(await ws.recv())["mode"] == "delegation"
            await ws.send(json.dumps({"type": "session.ready"}))
            assert len(await ws.recv()) == BYTES_PER_FRAME
            await ws.close()

        async def frames():
            yield bytes(BYTES_PER_FRAME)
            await asyncio.Event().wait()

        async with websockets.serve(disconnect, "127.0.0.1", 0) as server:
            port = server.sockets[0].getsockname()[1]
            session = AmphionFastRuaSession(lambda c: None, ws_url=f"ws://127.0.0.1:{port}")
            try:
                await asyncio.wait_for(session.run(frames(), asyncio.Event()), 3)
            except ConnectionError:
                return
            raise AssertionError("Unexpected normal exit after model disconnect")

    asyncio.run(exercise())

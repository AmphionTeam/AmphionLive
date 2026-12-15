"""Live reply identity and opt-in queue edits with simulated synthesis and players."""
from __future__ import annotations

import importlib.util
import sys
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest
from fastapi.testclient import TestClient

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.engine import AmphionLiveMLXEngine, DuplexFrameOutput, DuplexSession, _PlaybackHistory
from amphionlive_mlx.server import create_app, _wire_messages_for_frame
from amphionlive_mlx.spec import FRAME_SAMPLES
from amphionlive_mlx.talker import TalkerStepOutput
from amphionlive_mlx.thinker import ActiveReplyState, ThinkerFrameResult


def reply(rid, text="I checked.", start=True, complete=True, frame=None):
    return ThinkerFrameResult(
        frame_index=rid * 10 if frame is None else frame, reply_id=rid, reply_text=text, reply_started=start,
        reply_finished=complete, reply_done_reason="eos" if complete else None,
    )


def patch(rid, last=True):
    return TalkerStepOutput(audio_reply_id=rid, pcm_patches=[b"pcm!"],
                            spoken_text="spoken" if last else "", reply_done_reason="eos" if last else None)


def test_queued_mandarin_repeats_preserve_following_speech():
    history = _PlaybackHistory()
    history.observe(reply(1, "抱歉，没法查天气。"), 0, False)
    history.observe(reply(2, "抱歉，查不了天气。"), 0, False)
    assert not history.filter_audio(patch(1))
    for last in (False, True):
        audio = patch(2, last)
        assert history.filter_audio(audio) and audio.pcm_patches == []
    history.observe(reply(3, "抱歉，没法查天气。"), 0, False)
    assert history.filter_audio(patch(3))
    history.observe(reply(4, "还需要地址。"), 0, False)
    assert not history.filter_audio(patch(4))
    assert not history.replies


@pytest.mark.parametrize("reason", ["yield", "typed", "gap", "spoken", "capped"])
def test_repeated_text_after_a_new_turn_or_unfinished_audio_still_plays(reason):
    history = _PlaybackHistory()
    history.observe(reply(1), 0, False)
    first = patch(1)
    if reason == "capped":
        first.spoken_text = ""
    history.filter_audio(first)
    if reason == "yield":
        history.observe(ThinkerFrameResult(frame_index=11, yield_fired=True), 0, False)
    if reason == "spoken":
        for i in range(3):
            history.observe(ThinkerFrameResult(frame_index=11 + i), 0, True)
    history.observe(reply(2, frame=400 if reason == "gap" else 20), int(reason == "typed"), False)
    assert not history.filter_audio(patch(2))


@pytest.mark.parametrize("final,retract", [("I checked.", 2), ("I checked. It passed.", None)])
def test_prefix_keeps_playing_until_the_player_can_check_an_exact_match(final, retract):
    history = _PlaybackHistory()
    history.observe(reply(1), 0, False)
    history.filter_audio(patch(1))
    history.observe(reply(2, "I checked", complete=False), 0, False)
    assert not history.filter_audio(patch(2, False))
    assert history.observe(reply(2, final, start=False), 0, False) == retract
    assert not history.filter_audio(patch(2))  # A player already speaking must have the full line.


@pytest.mark.parametrize("live,quiet_user,replace", [
    (False, False, None), (True, False, None), (True, True, None),
    (True, False, True), (True, False, False),
])
def test_engine_suppression_keeps_eos_and_allows_an_answer_after_quiet_speech(live, quiet_user, replace):
    from test_mlx_generated_tool_calls import burst_stage, TOOL_CLOSE

    stage, state = burst_stage(TOOL_CLOSE, "I checked.")
    stage._decode_text = lambda *args: "I checked."
    player = DuplexSession("test", "qa", "en", "ryan", Mock(), state, {})
    player.on_audio = Mock() if live else None
    engine = SimpleNamespace(thinker=stage, spec=stage.spec, perception=Mock(), talker=Mock(), output_sample_rate_hz=48000)
    engine.perception.step_block.return_value = SimpleNamespace(
        encoder_frame=None, block_rms=0, speech_probability=0.0, is_listening_speech=False,
        is_talking_over_speech=False, total_ms=0,
    )
    state.frame_index = 0

    def frame(turn=None):
        n = state.frame_index
        state.block_listening.append(quiet_user and turn is None)
        state.block_talking_over.append(False)
        state.frame_index += 1
        if turn:
            state.active_reply = ActiveReplyState(turn, n, token_ids=[5], text_finished=True)
        result = reply(turn, frame=n) if turn else ThinkerFrameResult(frame_index=n)
        if turn == 2 and replace is not None:
            next_reply = state.active_reply
            state.active_reply = ActiveReplyState(1, 0, token_ids=[5], text_finished=True)
            player.draining_reply_id = 1
            player.drops_superseded_audio = replace
            result.previous_reply_done_reason = "next_reply"
            result.previous_reply_id = 1
            result.previous_reply_finished = True
            def advance(*args, **kwargs):
                state.active_reply = next_reply
                return result

            stage.step_frame = advance
        else:
            stage.step_frame = Mock(return_value=result)
        engine.talker.step_frame.return_value = patch(turn) if turn else TalkerStepOutput()
        return AmphionLiveMLXEngine.step_float32_frame(
            engine, player, np.zeros(FRAME_SAMPLES), playback_pending=True if player.draining_reply_id else None,
        )

    assert frame(1).pcm_patches
    for _ in range(4):
        frame()
    out = frame(2)
    if replace:
        assert out.pcm_patches and not out.audio_suppressed and player.draining_reply_id == 2
        return
    assert out.reply_finished and out.reply_done_reason == "eos" and out.reply_text == "I checked."
    assert out.audio_suppressed == (live and not quiet_user)
    events, pcm = _wire_messages_for_frame(out, {"active_text": ""})
    assert bool(pcm) == (not out.audio_suppressed)
    assert (events[-1].get("audio_suppressed") == "repeat") == out.audio_suppressed
    assert player.draining_reply_id is None


@pytest.mark.parametrize("edits", [True, False])
def test_web_segments_cover_early_pcm_and_only_retract_the_same_reply(edits):
    from test_server_wire_protocol import _StubEngine

    class Player(_StubEngine):
        def open_session(self, *args, on_audio, **kwargs):
            return SimpleNamespace(on_audio=on_audio, frame_counter=0, audio_reply_id=3, draining_reply_id=None)

        def step_pcm16_frame(self, session, pcm, **kwargs):
            session.frame_counter += 1
            if session.frame_counter == 1:
                session.on_audio(b"early")
                return DuplexFrameOutput(frame_index=0, pcm_patches=[b"more"], audio_reply_id=3)
            return DuplexFrameOutput(frame_index=1, retract_audio_id=3, pcm_patches=[b"fresh"], audio_reply_id=4)

    with TestClient(create_app(Player())).websocket_connect("/ws/amphionlive") as ws:
        ws.send_json({"type": "session.start", "playback_edits": edits})
        assert ws.receive_json()["type"] == "session.ready"
        ws.send_bytes(bytes(FRAME_SAMPLES * 4))
        if edits:
            assert ws.receive_json() == {"type": "audio.segment", "id": "3"}
        assert ws.receive_bytes() == b"early"
        assert ws.receive_bytes() == b"more"
        if edits:
            assert ws.receive_json() == {"type": "audio.retract", "id": "3"}
            assert ws.receive_json() == {"type": "audio.segment", "id": "4"}
        assert ws.receive_bytes() == b"fresh"


@pytest.mark.parametrize("started", [False, True])
def test_local_player_retracts_only_unheard_audio(monkeypatch, started):
    sd = Mock()
    sd.InputStream.return_value = sd.OutputStream.return_value = nullcontext()
    monkeypatch.setitem(sys.modules, "sounddevice", sd)
    spec = importlib.util.spec_from_file_location("live_cli", MAC_DIR / "live.py")
    live = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(live)
    monkeypatch.setattr(sys, "argv", ["live.py", "--no-aec"])
    engine = Mock()
    monkeypatch.setattr(live, "AmphionLiveMLXEngine", lambda *a, **kw: engine)

    def play(n):
        out = np.empty((n, 1), dtype=np.float32)
        sd.OutputStream.call_args.kwargs["callback"](out, n, None, None)
        return out[:, 0]

    def feed():
        block = np.zeros(320, dtype=np.float32)
        yield from [block] * 8
        if started:
            assert play(4).tolist() == [0.5, 0.5, 0.5, -0.5]
        yield from [block] * 8

    mic = Mock()
    mic.get.side_effect = feed()
    queues = iter([live.queue.Queue(), mic])
    live.queue = SimpleNamespace(Queue=lambda **kw: next(queues))
    engine.step_float32_frame.side_effect = [
        DuplexFrameOutput(frame_index=0, audio_reply_id=1, pcm_patches=[b"\x00\x40" * 3]),
        DuplexFrameOutput(frame_index=1, audio_reply_id=2, pcm_patches=[b"\x00\xc0" * 3]),
        DuplexFrameOutput(frame_index=2, audio_reply_id=2, pcm_patches=[b"\x00\xc0"], retract_audio_id=2),
        DuplexFrameOutput(frame_index=3, audio_reply_id=3, pcm_patches=[b"\x00\x20"]),
    ]
    with pytest.raises(StopIteration):
        live.main()
    assert play(4).tolist() == ([-0.5] if started else [0.5]) * 3 + [0.25]

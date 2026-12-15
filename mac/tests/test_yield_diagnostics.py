"""Run real MLX interruption decisions with scripted scores and no model weights."""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import mlx.core as mx
import numpy as np
import pytest

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.engine import AmphionLiveMLXEngine, DuplexSession
from amphionlive_mlx.perception import LISTENING_RMS_THRESHOLD, TALKING_OVER_RMS_THRESHOLD
from amphionlive_mlx.spec import DECODE_PRESET_V4_1, FRAME_SAMPLES, AmphionLiveSpec
from amphionlive_mlx.talker import TalkerStepOutput
from amphionlive_mlx.thinker import ActiveReplyState, MLXThinkerStage, ThinkerSessionState
from amphionlive_mlx.yield_diagnostics import YieldSnapshot


@pytest.fixture
def replay():
    # Released AmphionLive-1.0-4B-MLX-4bit, with a one-block lag and 3-frame confirmation.
    preset = DECODE_PRESET_V4_1.with_overrides({"yield_readout": "real"})
    spec = AmphionLiveSpec(model_dir=MAC_DIR, pad_token_id=0, decode_preset=preset)
    heads = Mock()
    heads.audio_proj.norm.weight = mx.zeros((1,))
    heads.yield_control_embedding.return_value = mx.zeros((1,))
    heads.project_user.side_effect = lambda frame: frame
    heads.fusion.side_effect = lambda text, user, mask, history: (text, user)
    stage = MLXThinkerStage(spec, Mock(), Mock(), heads, SimpleNamespace(header_ids=[1, 2]))
    stage._embed_ids = Mock(return_value=mx.zeros((1, 1, 1)))
    stage._forward_last = Mock(return_value=(None, mx.array([1.0])))
    stage._decode_text = Mock(return_value="private transcript")
    state = ThinkerSessionState(
        mode="qa", decode_preset=preset, system_ids=[], prev_token_id=0, kv_cache=[], position_count=1,
        active_reply=ActiveReplyState(reply_id=7, start_frame=0, speech_pending=False, text_finished=True),
    )
    engine = SimpleNamespace(thinker=stage, perception=Mock(), talker=Mock(), output_sample_rate_hz=48000)
    session = DuplexSession("test", "qa", "en", "ryan", Mock(), state, {})

    def step(rms=0.0, probability=0.0, *, finish=False, queued=0.0, speech_p=1.0):
        engine.perception.step_block.return_value = SimpleNamespace(
            encoder_frame=mx.zeros((1,)), block_rms=rms, speech_probability=speech_p,
            is_listening_speech=speech_p >= 0.5 and rms >= LISTENING_RMS_THRESHOLD,
            is_talking_over_speech=speech_p >= 0.5 and rms >= TALKING_OVER_RMS_THRESHOLD, total_ms=0,
        )
        logit = math.log(probability / (1 - probability)) if probability else -100.0
        heads.readout_yield_logits.return_value = SimpleNamespace(selected_logits=mx.array(logit), audio_history=None)
        engine.talker.step_frame.return_value = (
            TalkerStepOutput(reply_done_reason="eos", pcm_patches=[b"\x01\x00" * 3840]) if finish else TalkerStepOutput()
        )
        before = YieldSnapshot.before_step(state, queued)
        out = AmphionLiveMLXEngine.step_float32_frame(engine, session, np.zeros(FRAME_SAMPLES))
        if finish:
            assert out.reply_finished and out.reply_text == "private transcript"
        record = before.record(
            state, out, user_frame_lag=spec.user_frame_lag, queued_ms=80.0 if finish else 0.0,
            zero_fill_ms=0.0, mic_backlog_ms=0.0,
        )
        assert "private transcript" not in json.dumps(record)
        return record

    return state, step


def test_two_loud_blocks_then_quiet_speech_can_lose_high_peak(replay):
    state, step = replay
    step(0.03)
    step(0.03)
    peak = step(0.015, 0.945)
    assert peak["yield_prob"] == pytest.approx(0.945)
    assert peak["decision"] == "speech_gate" and peak["user_run"] == 2
    assert peak["yield_pending"] and peak["yields_held"] == 1
    # RMS 0.015 counts as speech when listening, but not when talking over a reply.
    tail = [step(0.015) for _ in range(4)]
    assert all(not row["yield_fired"] for row in [peak, *tail])
    assert not state.yield_pending and state.yields_held == 3


def test_trace_compares_quiet_speech_with_short_speech_without_relaxing_gate(replay):
    state, step = replay
    step(0.03)
    step(0.015)
    step(0.03)
    peak = step(0.0, 0.945)
    assert peak["decision"] == "speech_gate" and peak["user_run"] == 2
    assert peak["listening_run"] == 3
    assert peak["listening_rms_threshold"] == LISTENING_RMS_THRESHOLD
    assert state.decode_preset.min_user_speech_frames == 3
    assert not any(step()["yield_fired"] for _ in range(4))


def test_short_interrupt_can_be_confirmed_in_two_blocks(replay):
    state, step = replay
    state.decode_preset = state.decode_preset.with_overrides({"min_user_speech_frames": 2})
    step(0.03)
    step(0.03)
    peak = step(0.0, 0.945)
    assert peak["user_run"] == peak["min_user_speech_frames"] == 2
    assert peak["decision"] == "fired"
    assert peak["listening_run"] == 2
    assert peak["talk_over_rms_threshold"] == TALKING_OVER_RMS_THRESHOLD


def test_quiet_mic_can_confirm_the_third_block_after_the_peak(replay):
    state, step = replay
    state.talk_over_rms_threshold = 0.01
    step(0.03)
    step(0.03)
    assert step(0.015, 0.945)["decision"] == "speech_gate"
    fired = step()
    assert fired["decision"] == "fired" and fired["window_score"] == pytest.approx(0.945)
    assert fired["user_run"] == fired["min_user_speech_frames"] == 3
    assert fired["talk_over_rms_threshold"] == 0.01


@pytest.mark.parametrize("minimum,rms", [(2, None), (3, 0.01)])
@pytest.mark.parametrize("impulse", [0.0, 0.03])
def test_silence_or_single_loud_block_does_not_interrupt(replay, minimum, rms, impulse):
    state, step = replay
    state.decode_preset = state.decode_preset.with_overrides({"min_user_speech_frames": minimum})
    state.talk_over_rms_threshold = rms
    rows = [step(impulse), step(0, 0.945), *[step() for _ in range(4)]]
    assert not any(row["yield_fired"] for row in rows)
    assert not state.yield_pending


def test_calibration_changes_only_talk_over_detection(replay):
    state, step = replay
    state.talk_over_rms_threshold = 0.005
    rows = [step(0.008) for _ in range(5)]
    assert not any(state.block_listening) and all(state.block_talking_over)
    assert rows[-1]["user_run"] == 3
    assert not any(row["yield_fired"] for row in rows)


def test_lowering_mic_floor_still_requires_silero_and_trace_uses_aligned_block(replay):
    state, step = replay
    state.talk_over_rms_threshold = 0.005
    assert step(0.05, speech_p=0.0)["speech_probability"] is None
    assert step(0.05, speech_p=0.4)["speech_probability"] == 0.0
    step(0.05, speech_p=0.49)
    peak = step(0.05, 0.945, speech_p=0.0)
    assert peak["speech_probability"] == 0.49 and peak["decision"] == "speech_gate"
    assert not any(state.block_talking_over) and not any(state.block_listening)
    assert not peak["yield_fired"]


def test_confirmed_speech_fires_after_raw_peak_falls(replay):
    state, step = replay
    # A turn still writing text injects a consumed yield slot on the following step.
    state.active_reply.text_finished = False
    state.is_open = True
    step(0.03)
    step(0.03)
    assert step(0.03, 0.945)["decision"] == "speech_gate"
    fired = step()
    assert fired["decision"] == "fired" and fired["user_run"] == 3
    assert fired["yield_prob"] < 0.005 and fired["window_score"] == pytest.approx(0.945)
    assert step(0.03, 0.945)["decision"] == "consumed"


def test_last_patch_can_outlive_the_reply(replay):
    _, step = replay
    for _ in range(3):
        step(0.03)
    end = step(0.03, finish=True)
    assert end["reply_before"] == 7 and end["reply_after"] is None
    assert end["patch_ms"] == 80 and end["reply_done"] == "eos"
    peak = step(0.03, 0.945, queued=40.0)
    assert peak["queued_before_ms"] == 40 and peak["user_run"] == 3
    assert peak["decision"] == "no_active_reply" and not peak["yield_fired"]
    assert peak["window_score"] is None and peak["yields_held"] == 0

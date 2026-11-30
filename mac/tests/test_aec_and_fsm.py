"""Unit tests for WebRTC AEC3, Thinker FSM logic, XML tool calls, and Talker helpers."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.aec import EchoCanceller
from amphionlive_mlx.spec import DecodePresetSpec
from amphionlive_mlx.talker import LeadSilenceTrimmer, spoken_number_words, stable_text_length
from amphionlive_mlx.thinker import (
    ActiveReplyState,
    ThinkerSessionState,
    checked_tool_call,
)


def test_webrtc_aec3_cancels_echo_and_handles_large_delay() -> None:
    aec = EchoCanceller(delay_ms=40)
    assert aec.enabled
    rng = np.random.default_rng(0)
    far = (rng.standard_normal(1280) * 0.2).astype(np.float32)
    mic = far.copy()
    cleaned = aec.process(mic, far)
    assert cleaned.shape == mic.shape
    assert np.isfinite(cleaned).all()

    # >500ms Bluetooth delay clamping path
    aec_bt = EchoCanceller(delay_ms=620)
    assert aec_bt.delay_ms == 500 and aec_bt.extra_ms == 120
    out_bt = aec_bt.process(mic, far)
    assert out_bt.shape == mic.shape and np.isfinite(out_bt).all()


def test_checked_tool_call_xml_parser() -> None:
    raw = "<tool_call><function=track_order><parameter=order_id>ABC123</parameter></function></tool_call>"
    parsed = checked_tool_call(raw)
    assert parsed.name == "track_order"
    assert parsed.arguments == {"order_id": "ABC123"}


def test_thinker_yield_window_and_speech_gate() -> None:
    preset = DecodePresetSpec(
        yield_readout="null",
        yield_threshold=0.03,
        yield_window=3,
        min_user_speech_frames=3,
        yield_speech_grace_frames=3,
    )
    st = ThinkerSessionState(
        mode="qa",
        decode_preset=preset,
        system_ids=[1, 2],
        prev_token_id=0,
        kv_cache=[],
    )
    st.active_reply = ActiveReplyState(reply_id=1, start_frame=10, speech_pending=False)
    # High yield prob but user_run < 3 -> held pending!
    st.frame_index = 20
    fires, score = st.advance_yield_decision(0.05, speaking=True, consumed=False, user_run=1)
    assert not fires and score >= 0.03 and st.yield_pending
    # Once user_run reaches 3 -> fires immediately!
    st.frame_index = 21
    fires2, _ = st.advance_yield_decision(0.01, speaking=True, consumed=False, user_run=3)
    assert fires2 and not st.yield_pending

    # clear_spoken_reply only closes active_reply once text_finished is True
    st.active_reply = ActiveReplyState(reply_id=2, start_frame=25, token_ids=[10, 20], speech_pending=False)
    assert st.clear_spoken_reply() is None
    assert st.active_reply is not None
    st.active_reply.text_finished = True
    cleared = st.clear_spoken_reply()
    assert cleared == (2, [10, 20])
    assert st.active_reply is None


def test_talker_number_words_and_lead_trimmer() -> None:
    assert "twenty twenty-six" in spoken_number_words("In 2026, it costs $42.")
    assert "forty-two dollars" in spoken_number_words("In 2026, it costs $42.")
    assert stable_text_length("Order 12", finished=False) < len("Order 12")
    assert stable_text_length("Order 12", finished=True) == len("Order 12")

    trimmer = LeadSilenceTrimmer(budget_samples=7680, sample_rate_hz=48000)
    silent = np.zeros(3840, dtype=np.float32)
    assert trimmer.trim(silent) is None
    voiced = np.concatenate([np.zeros(2000, dtype=np.float32), np.ones(4000, dtype=np.float32) * 0.5])
    out = trimmer.trim(voiced)
    assert out is not None and out.size < voiced.size and trimmer.is_voiced

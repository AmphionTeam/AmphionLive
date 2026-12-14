"""MLX tool-burst diagnostics and offline events, without model weights."""

from __future__ import annotations

import logging
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import mlx.core as mx
import numpy as np
import pytest
import soundfile as sf

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.engine import AmphionLiveMLXEngine, DuplexFrameOutput
from amphionlive_mlx.spec import FRAME_SAMPLES, INPUT_SAMPLE_RATE_HZ, OUTPUT_SAMPLE_RATE_HZ, AmphionLiveSpec
from amphionlive_mlx.thinker import MLXThinkerStage, ThinkerSessionState

PAD, IM_START, IM_END, TOOL_OPEN, TOOL_CLOSE, BODY = range(6)


def run_burst(last_token: int, text: str, *, memory_disabled=False):
    """Run a real frame with scripted backbone predictions and a single-token tool body."""
    spec = AmphionLiveSpec(
        model_dir=MAC_DIR,
        pad_token_id=PAD,
        im_start_token_id=IM_START,
        im_end_token_id=IM_END,
        tool_open_token_id=TOOL_OPEN,
        tool_close_token_id=TOOL_CLOSE,
    )
    heads = Mock()
    heads.audio_proj.norm.weight = mx.zeros((1,))
    heads.project_user.side_effect = lambda frame: frame
    heads.fusion.side_effect = lambda text, user, mask, history: (text, user)
    heads.readout_yield_logits.return_value = SimpleNamespace(selected_logits=mx.array(-20.0), audio_history=None)
    layout = SimpleNamespace(header_ids=[IM_START, BODY], delegate_mode="steer",
                             native_layout=SimpleNamespace(memory_disabled=memory_disabled))
    tokenizer = Mock()
    tokenizer.decode.return_value = text
    stage = MLXThinkerStage(spec, Mock(), tokenizer, heads, layout)
    stage._embed_ids = Mock(return_value=mx.zeros((1, 1, 1)))
    logits = mx.eye(6)
    stage._forward_last = Mock(side_effect=[(None, logits[t]) for t in (TOOL_OPEN, BODY, last_token, IM_END)])
    state = ThinkerSessionState(
        mode="delegation",
        decode_preset=spec.decode_preset,
        system_ids=[],
        prev_token_id=PAD,
        kv_cache=[],
        position_count=1,
        frame_index=23,
        max_tool_tokens=3,
    )
    return stage.step_frame(state, mx.zeros((1,))), state


@pytest.mark.parametrize(("last", "diagnostic"), [
    (IM_END, "reason=control_boundary tokens=2 boundary=im_end"),
    (TOOL_OPEN, "reason=control_boundary tokens=2 boundary=tool_open"),
    (TOOL_CLOSE, "reason=malformed_envelope tokens=3"),
    (BODY, "reason=token_limit tokens=3"),
])
def test_dropped_call_warns_once_without_content(caplog, last, diagnostic):
    out, state = run_burst(last, '<tool_call>{"text":"private request"}</tool_call>')

    assert out.tool_calls == []
    assert state.frame_index == 24 and state.prev_token_id == PAD
    assert len(caplog.records) == 1 and caplog.records[0].levelno == logging.WARNING
    assert caplog.messages == [f"Dropped generated tool call: frame=23 {diagnostic}"]
    assert "private request" not in caplog.text


def test_valid_call_reaches_offline_report_without_warning(tmp_path, caplog):
    text = "<tool_call><function=delegate><parameter=text>sort the list</parameter></function></tool_call>"
    out, _ = run_burst(TOOL_CLOSE, text)
    assert not caplog.records

    wav = tmp_path / "input.wav"
    sf.write(wav, np.zeros(FRAME_SAMPLES, dtype=np.float32), INPUT_SAMPLE_RATE_HZ)
    engine = Mock(output_sample_rate_hz=OUTPUT_SAMPLE_RATE_HZ)
    engine.step_float32_frame.return_value = DuplexFrameOutput(frame_index=out.frame_index, tool_calls=out.tool_calls)
    report = AmphionLiveMLXEngine.run_wav_file(engine, wav, mode="delegation", tail_silence_s=0)
    assert report["events"] == [{
        "frame": 23,
        "type": "tool_call",
        "name": "delegate",
        "arguments": {"text": "sort the list"},
        "text": text,
        "delegate_mode": "steer",
    }]


def test_memory_definition_only_finishes_silently(caplog):
    text = "<tool_call><function=memory><parameter=op>add</parameter><parameter=text>private</parameter></function></tool_call>"
    result, state = run_burst(TOOL_CLOSE, text, memory_disabled=True)
    _, normal = run_burst(TOOL_CLOSE, text.replace("=memory>", "=delegate>"))
    assert not result.tool_calls and not caplog.records
    assert (state.frame_index, state.prev_token_id) == (normal.frame_index, normal.prev_token_id)


def test_training_profile_rejects_memory_if_not_offered(caplog):
    text = "<tool_call><function=memory><parameter=op>add</parameter><parameter=text>private</parameter></function></tool_call>"
    result, _ = run_burst(TOOL_CLOSE, text)
    assert result.tool_calls == []
    assert "reason=tool_unavailable" in caplog.text and "private" not in caplog.text

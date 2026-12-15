"""MLX tool-burst diagnostics and offline events, without model weights."""

from __future__ import annotations

import json
import logging
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import mlx.core as mx
import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.engine import AmphionLiveMLXEngine, DuplexFrameOutput, DuplexSession
from amphionlive_mlx.server import _wire_messages_for_frame, create_app
from amphionlive_mlx.spec import (FRAME_SAMPLES, INPUT_SAMPLE_RATE_HZ, OUTPUT_SAMPLE_RATE_HZ,
                                 AmphionLiveSpec, SessionPromptLayout)
from amphionlive_mlx.talker import MlxAudioTalkerBackend, TalkerStepOutput, _Qwen3TurnState
from amphionlive_mlx.thinker import ActiveReplyState, MLXThinkerStage, ThinkerSessionState

PAD, IM_START, IM_END, TOOL_OPEN, TOOL_CLOSE, BODY = range(6)


def burst_stage(last_token: int, text: str, *, memory_disabled=False):
    """Script backbone predictions with a single-token tool body."""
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
    layout = SimpleNamespace(header_ids=[IM_START, BODY], delegate_mode="steer", message_token_ids=Mock(return_value=[BODY]),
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
        system_tools=[{"function": {"name": "delegate"}}],
        prev_token_id=PAD,
        kv_cache=[],
        position_count=1,
        frame_index=23,
        max_tool_tokens=3,
    )
    return stage, state


def run_burst(last_token: int, text: str, *, memory_disabled=False):
    stage, state = burst_stage(last_token, text, memory_disabled=memory_disabled)
    return stage.step_frame(state, mx.zeros((1,))), state


@pytest.mark.parametrize("scenario", ["verified", "mismatch", "budget", "invalid"])
def test_verified_xml_keeps_tool_values_and_control_checks(scenario):
    text = "<tool_call><function=delegate><parameter=text>look up the bus</parameter></function></tool_call>"
    stage, state = burst_stage(TOOL_CLOSE, text)
    state.delegate_drafts = ([6, 7], [8], [9])
    state.max_tool_tokens = 3 if scenario == "budget" else 32
    stage._verify_tool_draft = Mock(return_value=None)
    if scenario in ("verified", "invalid"):
        end = TOOL_CLOSE if scenario == "verified" else IM_START
        stage._verify_tool_draft.side_effect = [[6, 7, BODY], [8, BODY], [9, end]]
        stage.tokenizer.decode.side_effect = lambda ids, **kw: ".</" if len(ids) == 1 else text
        logits = mx.eye(6)
        stage._forward_last = Mock(side_effect=[(None, logits[TOOL_OPEN]), (None, logits[IM_END])])
    refills = []
    out = stage.step_frame(state, mx.zeros((1,)), on_tool_wait=lambda _: refills.append(
        (stage._verify_tool_draft.call_count, stage._forward_last.call_count)))
    if scenario == "mismatch":
        assert refills[:2] == [(0, 1), (1, 1)]
    if scenario == "invalid":
        assert not out.tool_calls and out.tool_rejection.reason == "control_boundary"
        assert state.pending_inserts
    else:
        assert len(out.tool_calls) == 1 and out.tool_calls[0].arguments["text"] == "look up the bus"
    if scenario in ("verified", "invalid"):
        assert [call.args[2] for call in stage._verify_tool_draft.call_args_list] == [[6, 7], [8], [9]]
    else:
        assert stage._verify_tool_draft.call_count == int(scenario == "mismatch")


@pytest.mark.parametrize("first", [True, False])
@pytest.mark.parametrize("mode, tools", [("qa", None), ("delegation", [])])
def test_session_without_tools_continues_speaking(first, mode, tools):
    stage, state = burst_stage(TOOL_CLOSE, "Hi")
    state.mode, state.system_tools = mode, tools
    logits = mx.eye(6)
    # The model prefers a tool. Its best available word should still be emitted.
    preferred = logits[TOOL_OPEN] + 0.5 * logits[BODY]
    if first:
        stage._forward_last = Mock(side_effect=[(None, logits[IM_START]), (None, preferred)])
    else:
        state.active_reply = ActiveReplyState(1, 0, token_ids=[BODY], speech_pending=False)
        state.is_open = True
        state.prev_token_id = BODY
        stage._forward_last = Mock(side_effect=[(None, preferred)])
    result = stage.step_frame(state, mx.zeros((1,)))
    assert result.reply_started == first and result.reply_token_id == state.prev_token_id == BODY
    assert not result.tool_calls and result.tool_rejection is None and not state.pending_inserts
    assert stage._forward_last.call_count == 1 + first


@pytest.mark.parametrize("with_word", [False, True])
def test_forced_header_is_one_backbone_pass_with_the_same_token_order(with_word):
    stage, state = burst_stage(TOOL_CLOSE, "Hello")
    stage.header_tail = [4, 5, 4]
    stage.decision_with_word = with_word
    stage._embed_ids = lambda ids: mx.array(ids, dtype=mx.float32).reshape(1, -1, 1)
    logits = mx.eye(6)
    stage._forward_last = Mock(side_effect=[(None, logits[IM_START]), (None, logits[BODY])])
    result = stage.step_frame(state, mx.zeros((1,)))
    header = [IM_START, 4, 5] + ([4] if with_word else [])
    assert stage._forward_last.call_count == 2
    assert stage._forward_last.call_args.args[0].reshape(-1).tolist() == header
    assert result.tokens_generated == 1 + len(header)
    assert state.position_count == 2 + len(header)
    assert state.in_header == (not with_word)
    assert state.prev_token_id == (BODY if with_word else 4)


def test_queued_pcm_is_encoded_once_and_delivered_in_order_even_after_retry():
    stage, state = burst_stage(TOOL_CLOSE, "")
    state.frame_index = 0
    stage._forward_last = Mock(return_value=(None, mx.eye(6)[PAD]))
    engine = object.__new__(AmphionLiveMLXEngine)
    engine.pair_listening = True
    engine.thinker, engine.talker, engine.output_sample_rate_hz = stage, None, OUTPUT_SAMPLE_RATE_HZ
    engine.perception = Mock()
    seen = []
    session = DuplexSession("test", "qa", "en", "ryan", SimpleNamespace(ready_frames=[]), state, None,
                            on_input=lambda s, result: seen.append(result.frame_index))
    engine.perception.step_block.side_effect = [
        SimpleNamespace(
            frame_index=i, encoder_frame=mx.zeros((1,)), block_rms=0, speech_probability=0.0,
            is_listening_speech=i == 2, is_talking_over_speech=False, total_ms=1,
        ) for i in range(4)
    ]
    pcm = [np.full(FRAME_SAMPLES, i, dtype="<i2").tobytes() for i in range(4)]
    first = engine.step_pcm16_frame(session, pcm[0], queued_pcm=b"".join(pcm[1:]))
    assert first.perception_ms == 3 and seen == [0]  # Stop prefetch at speech.
    with pytest.raises(ValueError, match="consumed in order"):
        engine.step_pcm16_frame(session, pcm[2])
    assert seen == [0] and state.frame_index == 1
    for i in range(1, 4):
        engine.step_pcm16_frame(session, pcm[i])
        assert seen == list(range(i + 1))
    assert engine.perception.step_block.call_count == 4
    assert state.block_listening == [False, False, True, False]
    assert not session.prefetched


@pytest.mark.parametrize("mode", ["live", "slow", "before_header", "offline", "buffered", "replaced"])
def test_speech_during_tool_decode(monkeypatch, mode):
    text = "<tool_call><function=delegate><parameter=text>sort the list</parameter></function></tool_call>"
    stage, state = burst_stage(TOOL_CLOSE, text)
    state.active_reply = ActiveReplyState(7, 0, token_ids=[BODY], text_finished=True, speech_pending=False)
    turn = _Qwen3TurnState(reply_id=7, voice="ryan", next_patch_frame=24, patch_count=1,
                           clause_active=True, text_finished=True, spoken_clauses=["word " * 15])
    talker = object.__new__(MlxAudioTalkerBackend)
    talker._is_qwen3_tts = True
    pieces = [b"\x00\x40" * 7680, b"\x00\xc0" * 3840]
    if mode == "slow":
        pieces[1:1] = [b"\x00\x20" * 7680] * 5
    if mode == "before_header":
        # The Thinker finishes its text before opening the delegation header.
        stage._forward_last = Mock(return_value=(None, mx.eye(6)[IM_END]))
        state.active_reply.text_finished = turn.text_finished = False
        state.prev_token_id, state.is_open = BODY, True
        turn.text = text
    elapsed = 0.0

    def patch(active, output):
        nonlocal elapsed
        if mode == "slow":
            elapsed += 0.180  # Each 160 ms patch takes longer to produce than to play.
        output.pcm_patches.append(pieces[active.patch_count - 1])
        active.patch_count += 1
        return active.patch_count > len(pieces)

    talker._q3_run_patch = patch
    engine = object.__new__(AmphionLiveMLXEngine)
    engine.thinker, engine.talker, engine.output_sample_rate_hz = stage, talker, OUTPUT_SAMPLE_RATE_HZ
    engine.perception = Mock()
    engine.perception.step_block.return_value = SimpleNamespace(
        encoder_frame=mx.zeros((1,)), block_rms=0, speech_probability=0.0,
        is_listening_speech=False, is_talking_over_speech=False, total_ms=0,
    )
    session = DuplexSession("test", "delegation", "en", "ryan", Mock(), state,
                            {"active_turn": turn, "waiting_replies": []})
    # Exactly 100 ms of audio remains when the tool opens. Each tool token takes 160 ms.
    sent = []
    if mode != "offline":
        session.on_audio = lambda pcm: sent.append((stage._forward_last.call_count, pcm))
    session.audio_reply_id = 6 if mode == "replaced" else 7
    session.audio_until = {"buffered": 2.0, "before_header": 1.04}.get(mode, 1.1)
    session.audio_samples = 4800
    clock = SimpleNamespace(perf_counter=lambda: 1.0 + elapsed + 0.16 * (stage._forward_last.call_count - 1))
    monkeypatch.setattr("amphionlive_mlx.engine.time", clock)

    out = engine.step_float32_frame(
        session, np.zeros(FRAME_SAMPLES), playback_pending=None if mode == "offline" else False,
    )
    assert out.frame_index == 23 and state.frame_index == 24
    assert [call.name for call in out.tool_calls] == ([] if mode == "before_header" else ["delegate"])
    assert not out.pcm_patches and not out.reply_finished
    if mode not in ("live", "slow", "before_header"):
        assert not sent and turn.patch_count == 1 and session.draining_reply_id is None
        return
    assert [pcm for _, pcm in sent] == pieces
    assert out.streamed_bytes == sum(map(len, pieces)) and out.streamed_patches == len(pieces)
    # Leave room for tool tokens even when the Talker cannot keep up.
    expected = {"live": [1, 2], "slow": [1] * 6 + [2], "before_header": [1, 1]}
    assert [token for token, _ in sent] == expected[mode]
    assert session.draining_reply_id == 7
    samples = 4800 + sum(len(pcm) // 2 for pcm in pieces)
    assert (session.audio_samples, session.finish_samples) == (samples, samples // 2)
    assert engine.finish_playback(session, 6) is None
    assert engine.finish_playback(session, 7)[0] == 7
    assert engine.finish_playback(session, 7) is None


@pytest.mark.parametrize("mode", [
    "low", "last", "listening", "talking_over", "buffered", "replenished",
    "fallback", "disabled", "offline", "superseded", "eos", "first", "subsequent", "queued_speech",
    "kokoro_unpaired",
])
def test_live_speech_refill_between_thinker_frames(monkeypatch, mode):
    stage, state = burst_stage(TOOL_CLOSE, "More words")
    state.mode, state.system_tools = "qa", None
    closed = mode in ("last", "queued_speech")
    state.active_reply = ActiveReplyState(7, 0, token_ids=[BODY], text_finished=closed, speech_pending=False)
    state.prev_token_id, state.is_open = (PAD, False) if closed else (BODY, True)
    stage._forward_last = Mock(return_value=(None, mx.eye(6)[state.prev_token_id]))
    engine = object.__new__(AmphionLiveMLXEngine)
    engine.pair_listening = mode not in ("disabled", "kokoro_unpaired")
    engine.thinker, engine.output_sample_rate_hz = stage, OUTPUT_SAMPLE_RATE_HZ
    engine.perception = Mock()
    engine.perception.step_block.return_value = SimpleNamespace(
        encoder_frame=mx.zeros((1,)), block_rms=0, speech_probability=0.0,
        is_listening_speech=mode == "listening", is_talking_over_speech=mode == "talking_over", total_ms=0,
    )
    first, extra = b"\x00\x40" * 7680, b"\x00\xc0" * 7680
    talker = engine.talker = Mock(_is_qwen3_tts=mode not in ("fallback", "kokoro_unpaired"))
    talker.step_frame.side_effect = [
        TalkerStepOutput(audio_reply_id=7, pcm_patches=[first], total_ms=10),
        TalkerStepOutput(audio_reply_id=7, pcm_patches=[extra], total_ms=15,
                         reply_done_reason="eos" if mode == "last" else None),
    ]
    session = DuplexSession("test", "qa", "en", "ryan", SimpleNamespace(ready_frames=[]), state, {})
    sent = []
    if mode == "kokoro_unpaired":
        session.talker["pending_pcm"] = bytearray()
    if mode != "offline":
        session.on_audio = lambda pcm: sent.append((talker.step_frame.call_count, pcm))
    session.audio_reply_id = 6 if mode == "superseded" else 7
    session.audio_until = {"buffered": 2.0, "replenished": 1.12}.get(mode, 1.04)
    if mode in ("first", "subsequent"):
        session.audio_reply_id = None if mode == "first" else 6
        session.audio_until = 0.0 if mode == "first" else 0.8
    queued = None
    if mode == "queued_speech":
        current = engine.perception.step_block.return_value
        engine.perception.step_block.side_effect = [
            current, SimpleNamespace(**{**vars(current), "is_listening_speech": True}),
        ]
        queued = np.ones(FRAME_SAMPLES)
    # The low case remains behind even after a second patch. Return to the microphone anyway.
    delay = 0.18 if mode == "low" else 0
    clock = SimpleNamespace(perf_counter=lambda: 1.0 + delay * talker.step_frame.call_count)
    monkeypatch.setattr("amphionlive_mlx.engine.time", clock)

    out = engine.step_float32_frame(
        session, np.zeros(FRAME_SAMPLES), playback_pending=None if mode == "offline" else True, eos=mode == "eos",
        queued_pcm=queued,
    )
    assert stage._forward_last.call_count == 1 and state.frame_index == 24
    if mode == "kokoro_unpaired":
        assert talker.step_frame.call_args.args[1].ready_patches == 8
    if mode not in ("low", "last", "first", "subsequent"):
        assert talker.step_frame.call_count == 1
        assert not sent and out.pcm_patches == [first] and out.streamed_patches == 0
        return
    assert talker.step_frame.call_count == 2 and out.talker_ms == 25
    refill = talker.step_frame.call_args.args[1]
    assert (refill.frame_index, refill.catch_up_reply, refill.reply_text_delta) == (23, 7, "")
    assert sent == [(1, first), (2, extra)] and not out.pcm_patches
    assert out.streamed_patches == 2 and out.streamed_bytes == len(first) + len(extra)
    assert session.audio_samples == 15360 and not out.reply_finished
    assert session.draining_reply_id == (7 if mode == "last" else None)
    if mode == "last":
        assert engine.finish_playback(session, 7) == (7, "More words")
        assert engine.finish_playback(session, 7) is None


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
    assert out.tool_rejection is not None
    assert state.pending_inserts == [[TOOL_CLOSE, IM_END, BODY]]


def test_rejected_call_repairs_context_before_next_mic_frame():
    stage, state = burst_stage(TOOL_CLOSE, "invalid envelope")
    stage._embed_ids = lambda ids: mx.array(ids, dtype=mx.float32).reshape(1, -1, 1)
    logits = mx.eye(6)
    stage._forward_last = Mock(side_effect=[
        (None, logits[t]) for t in (IM_START, TOOL_OPEN, BODY, TOOL_CLOSE, PAD)
    ])
    result = stage.step_frame(state, mx.zeros((1,)))
    assert not result.reply_started and not result.reply_finished
    assert not state.is_open and not state.in_header and not state.recent_users
    role, failure = stage.layout.message_token_ids.call_args.args
    assert role == "tool" and failure.startswith("result failed\n") and "invalid envelope" not in failure
    clean = stage.step_frame(state, mx.zeros((1,)))
    assert clean.frame_index == 24 and not state.pending_inserts
    assert stage._forward_last.call_args.args[0].reshape(-1).tolist() == [TOOL_CLOSE, IM_END, BODY, PAD]


def test_typed_request_is_consumed_by_a_standalone_tool_call():
    text = "<tool_call><function=delegate><parameter=text>sort the list</parameter></function></tool_call>"
    stage, state = burst_stage(TOOL_CLOSE, text)
    state.typed_reply_pending = True
    logits = mx.eye(6)
    stage._forward_last = Mock(side_effect=[
        (None, logits[t]) for t in (PAD, TOOL_OPEN, BODY, TOOL_CLOSE, IM_END, PAD)
    ])
    call = stage.step_frame(state, mx.zeros((1,)))
    assert len(call.tool_calls) == 1 and not call.reply_started
    assert not state.typed_reply_pending and not state.is_open
    quiet = stage.step_frame(state, mx.zeros((1,)))
    assert not quiet.reply_started and not quiet.tool_calls and state.prev_token_id == PAD


@pytest.mark.parametrize("draining", [False, True])
def test_rejection_finishes_only_the_failed_message_and_reports_metadata(draining):
    stage, state = burst_stage(IM_END, "private tool request")
    state.is_open = True
    state.active_reply = ActiveReplyState(7, 0, token_ids=[BODY], text_finished=draining, speech_pending=False)
    stage._decode_text = Mock(return_value="Hi")
    engine = object.__new__(AmphionLiveMLXEngine)
    engine.thinker, engine.talker, engine.output_sample_rate_hz = stage, None, OUTPUT_SAMPLE_RATE_HZ
    engine.perception = Mock()
    engine.perception.step_block.return_value = SimpleNamespace(
        encoder_frame=mx.zeros((1,)), block_rms=0, speech_probability=0.0,
        is_listening_speech=False, is_talking_over_speech=False, total_ms=0,
    )
    older = SimpleNamespace(reply_id=6)
    waiting = [] if draining else [SimpleNamespace(reply_id=7)]
    synthesis = {"active_turn": older, "waiting_replies": waiting}
    engine.talker = Mock()
    engine.talker.step_frame.return_value = TalkerStepOutput()
    session = DuplexSession("test", "delegation", "en", "ryan", Mock(), state, synthesis,
                            draining_reply_id=7 if draining else None)
    out = engine.step_float32_frame(session, np.zeros(FRAME_SAMPLES), playback_pending=draining)
    events, patches = _wire_messages_for_frame(out, {"is_speaking": True, "active_text": "Hi"})
    assert not patches
    assert events.pop() == {"type": "tool_call.rejected", "frame": 23, "reason": "control_boundary", "tokens": 2}
    if draining:
        assert not events and engine.finish_playback(session, 7) == (7, "Hi")
    else:
        assert events == [{"type": "reply.done", "frame": 23, "reason": "tool_rejected", "text": "Hi"}]
        assert state.active_reply is None
        assert session.talker["active_turn"] is older and not session.talker["waiting_replies"]


def test_offline_backlog_counts_overruns_and_recovery(tmp_path):
    wav = tmp_path / "input.wav"
    sf.write(wav, np.zeros(4 * FRAME_SAMPLES, dtype=np.float32), INPUT_SAMPLE_RATE_HZ)
    engine = Mock(output_sample_rate_hz=OUTPUT_SAMPLE_RATE_HZ)
    engine.step_float32_frame.side_effect = [
        DuplexFrameOutput(frame_index=i, total_ms=ms) for i, ms in enumerate([10, 150, 120, 20])
    ]
    report = AmphionLiveMLXEngine.run_wav_file(engine, wav, tail_silence_s=0)
    assert report["estimated_peak_backlog_ms"] == 110
    assert report["estimated_final_backlog_ms"] == 50
    assert report["session_start_ms"] >= 0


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
    assert not result.tool_calls and not caplog.records and not state.pending_inserts and result.tool_rejection is None
    assert (state.frame_index, state.prev_token_id) == (normal.frame_index, normal.prev_token_id)


@pytest.mark.parametrize("memory", [None, False, True])
def test_9b_memory_definition_and_generated_call_follow_session_policy(tmp_path, caplog, memory):
    contract = MAC_DIR.parent / "model_serving/config/frontend_contract_v5_1.json"
    (tmp_path / "frontend_contract.json").write_bytes(contract.read_bytes())
    (tmp_path / "config.json").write_text(json.dumps(dict(
        model_type="qwen3_5", hidden_size=4096, vocab_size=248320, num_hidden_layers=32, intermediate_size=12288)))
    spec = AmphionLiveSpec(model_dir=tmp_path, model_type="qwen3_5_text", hidden_size=4096, vocab_size=248320)
    text = "<tool_call><function=memory><parameter=op>add</parameter><parameter=text>private</parameter></function></tool_call>"
    stage, state = burst_stage(TOOL_CLOSE, text)
    stage.tokenizer.apply_chat_template.return_value = (
        "<|im_start|>user\nU<|im_end|><|im_start|>assistant\nA<|im_end|>")
    stage.tokenizer.return_value.input_ids = [IM_START, BODY]
    stage.layout = SessionPromptLayout.from_spec(stage.tokenizer, spec, memory_tool=memory)

    def open_session(sid, **kwargs):
        assert kwargs["memories"] == (["private"] if memory else [])
        state.system_text, state.system_tools = stage.layout.session_prompt(
            kwargs["mode"], kwargs["language"], kwargs["memories"], "", True)
        return SimpleNamespace(thinker=state)

    engine = SimpleNamespace(thinker=stage, open_session=open_session, model_dir=tmp_path,
                             default_voice="ryan", output_sample_rate_hz=OUTPUT_SAMPLE_RATE_HZ)
    caplog.set_level(logging.INFO, logger="amphionlive_mlx")
    with TestClient(create_app(engine)).websocket_connect("/ws/amphionlive") as ws:
        ws.send_json({"type": "session.start", "mode": "delegation", "memories": ["private"], "show_prompt": True})
        ready = ws.receive_json()
        assert ready["type"] == "session.ready"
        assert ready.get("memory_enabled", True) is (memory is True)
        assert ("private" in ready["system_prompt"]) == bool(memory)
        assert [tool["name"] for tool in ready["tools"]] == (
            ["delegate"] if memory is False else ["delegate", "memory"])

    result = stage.step_frame(state, mx.zeros((1,)))
    assert [tool.name for tool in result.tool_calls] == (["memory"] if memory else [])
    assert not result.tool_rejection and not state.pending_inserts
    assert "private" not in caplog.text and "memory" not in caplog.text


def test_training_profile_rejects_memory_if_not_offered(caplog):
    text = "<tool_call><function=memory><parameter=op>add</parameter><parameter=text>private</parameter></function></tool_call>"
    result, _ = run_burst(TOOL_CLOSE, text)
    assert result.tool_calls == []
    assert "reason=tool_unavailable" in caplog.text and "private" not in caplog.text

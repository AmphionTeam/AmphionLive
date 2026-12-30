"""Lightweight synthetic unit tests for convert.py helpers and MLX DuplexHeads/Spec contracts."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from unittest.mock import Mock

import mlx.core as mx
import numpy as np
import pytest

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

import convert as convert_mod
from amphionlive_mlx.spec import AmphionLiveSpec, YieldAudioSpec
from amphionlive_mlx.thinker import DuplexHeadsMLX


def test_convert_constants_and_flatten() -> None:
    assert "amphionlive.json" in convert_mod.ROOT_COPY_FILES
    assert "duplex_heads.safetensors" in convert_mod.ROOT_COPY_FILES
    assert "chat_template.jinja" in convert_mod.TOKENIZER_FILES

    # Tiny synthetic DuplexHeadsMLX roundtrip (no checkpoint weights required)
    heads = DuplexHeadsMLX(
        hidden_size=32,
        encoder_dim=16,
        fusion_dim=16,
        fusion_window_frames=5,
        open_user_norm=False,
        yield_audio=YieldAudioSpec(
            audio_dim=16,
            dim=16,
            window_frames=5,
            num_layers=2,
            num_heads=2,
            ffn_mult=2,
            banded=True,
            null_hidden=True,
        ),
    )
    flat = convert_mod._flatten_params(heads)
    assert len(flat) > 20
    enc = mx.zeros((1, 2, 16), dtype=mx.float32)
    u = heads.project_user(enc)
    t_emb = mx.zeros((1, 2, 32), dtype=mx.float32)
    fused, proj = heads.fusion(t_emb, u, mx.ones((1, 2), dtype=mx.bool_))
    mx.eval(fused, proj)
    assert fused.shape == (1, 2, 32)
    assert proj.shape == (1, 2, 16)

    yr = heads.readout_yield_logits(
        mx.zeros((32,), dtype=mx.float32),
        mx.zeros((16,), dtype=mx.float32),
        readout="null",
    )
    mx.eval(yr.selected_logits)
    assert np.isfinite(float(yr.selected_logits.item()))


def test_spec_parses_17b_4b_and_9b_manifests(tmp_path: Path) -> None:
    cases = (
        ("qwen3", 2048, 151936, 151643, 151644, 151645, 151657, 151658, False),
        ("qwen3", 2560, 151936, 151643, 151644, 151645, 151657, 151658, True),
        ("qwen3_5_text", 4096, 248320, 248044, 248045, 248046, 248058, 248059, True),
    )
    for mt, hs, vs, pad_id, im_s, im_e, t_o, t_c, has_trained in cases:
        bdir = tmp_path / f"bundle_{mt}_{hs}"
        bdir.mkdir()
        (bdir / "frontend_contract.json").write_text("{}", encoding="utf-8")
        (bdir / "amphionlive.json").write_text(
            json.dumps(
                {
                    "format": "amphionlive_export_v1",
                    "model_type": mt,
                    "hidden_size": hs,
                    "vocab_size": vs,
                    "pad_id": pad_id,
                    "im_start_id": im_s,
                    "im_end_id": im_e,
                    "tool_open_id": t_o,
                    "tool_close_id": t_c,
                    "encoder_dim": 1024,
                    "fusion_dim": 1024,
                    "fusion_window_frames": 37,
                    "talker_has_trained_weights": has_trained,
                    "decode_preset": {
                        "yield_readout": "null",
                        "yield_threshold": 0.005,
                        "yield_window": 3,
                        "min_user_speech_frames": 3,
                    },
                }
            ),
            encoding="utf-8",
        )
        spec = AmphionLiveSpec.from_model_dir(bdir)
        assert spec.model_type == mt
        assert spec.hidden_size == hs
        assert spec.vocab_size == vs
        assert spec.decode_preset.yield_threshold == 0.005
        assert spec.decode_preset.yield_window == 3


def _tiny_hybrid_config():
    return {
        "model_type": "qwen3_5",
        "hidden_size": 128,
        "intermediate_size": 256,
        "num_hidden_layers": 4,
        "num_attention_heads": 4,
        "num_key_value_heads": 2,
        "head_dim": 32,
        "max_position_embeddings": 1024,
        "full_attention_interval": 4,
        "linear_conv_kernel_dim": 4,
        "linear_key_head_dim": 32,
        "linear_num_key_heads": 2,
        "linear_num_value_heads": 4,
        "linear_value_head_dim": 32,
        "rms_norm_eps": 1e-6,
        "vocab_size": 256,
        "tie_word_embeddings": False,
        "rope_parameters": {
            "mrope_interleaved": True,
            "mrope_section": [11, 11, 10],
            "partial_rotary_factor": 0.25,
            "rope_theta": 10000000,
            "rope_type": "default",
        },
    }


@pytest.mark.parametrize("tied", [True, False], ids=["qwen3", "qwen3_5"])
@pytest.mark.parametrize("bits,output_bits", [(4, None), (4, 8), (4, 16), (8, None), (8, 16)])
def test_output_precision_roundtrip(tmp_path: Path, tied: bool, bits: int, output_bits: int | None) -> None:
    """Export a local model and exercise the same MLX loader used by the Mac runtime."""
    import mlx_lm
    from mlx_lm.models import qwen3, qwen3_5
    from tokenizers import Tokenizer, models

    src = tmp_path / "source"
    cfg = _tiny_hybrid_config()
    if tied:
        cfg.update(model_type="qwen3", tie_word_embeddings=True, rope_theta=10000.0)
        cfg.pop("rope_parameters")
    arch = qwen3 if tied else qwen3_5
    model = arch.Model(arch.ModelArgs.from_dict(cfg))
    model.set_dtype(mx.bfloat16)
    mlx_lm.utils.save_model(src, model)
    if not tied:
        cfg["model_type"] = "qwen3_5_text"
    (src / "config.json").write_text(json.dumps(cfg))
    Tokenizer(models.WordLevel({"[UNK]": 0}, unk_token="[UNK]")).save(str(src / "tokenizer.json"))
    (src / "tokenizer_config.json").write_text('{"tokenizer_class": "PreTrainedTokenizerFast"}')

    convert_mod.convert_thinker(src, tmp_path, bits=bits, group_size=32, output_bits=output_bits)
    loaded, _ = mlx_lm.load(str(tmp_path / "thinker_mlx"))
    lm = loaded if tied else loaded.language_model
    assert lm.model.layers[-1].self_attn.q_proj.bits == bits
    if tied:
        assert not hasattr(lm, "lm_head")
        projection = lm.model.embed_tokens
    else:
        assert lm.model.embed_tokens.bits == bits
        projection = lm.lm_head
    if output_bits == 16:
        original = model.model.embed_tokens if tied else model.language_model.lm_head
        assert projection.weight.dtype == mx.bfloat16
        assert mx.array_equal(projection.weight, original.weight).item()
    else:
        assert projection.bits == (output_bits or bits)
        assert projection.group_size == 32
    assert mx.all(mx.isfinite(loaded(mx.array([[1, 2]])))).item()


def test_invalid_output_precision_preserves_existing_export(tmp_path: Path) -> None:
    dst = tmp_path / "thinker_mlx"
    dst.mkdir()
    with pytest.raises(ValueError, match="at least"):
        convert_mod.convert_thinker(tmp_path, tmp_path, bits=8, group_size=64, output_bits=4)
    (tmp_path / "config.json").write_text('{"quantization": {"bits": 4}}')
    with pytest.raises(ValueError, match="unquantized"):
        convert_mod.convert_thinker(tmp_path, tmp_path, bits=4, group_size=64, output_bits=8)
    assert dst.is_dir()


def _tiny_hybrid_thinker():
    from mlx_lm.models import qwen3_5
    from mlx_lm.utils import quantize_model

    from amphionlive_mlx.thinker import MLXThinkerStage

    cfg9 = _tiny_hybrid_config()
    m = qwen3_5.Model(qwen3_5.ModelArgs.from_dict(cfg9))
    quantize_model(m, cfg9, group_size=64, bits=4)
    m.eval()

    class _DummyLayout:
        header_ids = [1, 2]

    spec = AmphionLiveSpec(model_dir=Path("."), model_type="qwen3_5_text", hidden_size=128, vocab_size=256,
                           pad_token_id=0, im_start_token_id=1, im_end_token_id=2, tool_open_token_id=3,
                           tool_close_token_id=4, encoder_dim=16, fusion_window_frames=5, fusion_dim=16)
    heads = DuplexHeadsMLX(
        hidden_size=128, encoder_dim=16, fusion_dim=16, fusion_window_frames=5, open_user_norm=False,
        yield_audio=YieldAudioSpec(audio_dim=16, dim=16, window_frames=3, num_layers=2, num_heads=2,
                                  ffn_mult=2, banded=True, null_hidden=True),
    )
    heads.fusion.residual_scale = mx.array(0.3)
    return MLXThinkerStage(spec, m, Mock(), heads, _DummyLayout(), embed_dtype=mx.float32)


def test_qwen3_5_hybrid_thinker_forward_and_cache() -> None:
    """Verify MLXThinkerStage._forward_last and hybrid ArraysCache+KVCache on 4-bit qwen3_5."""
    from mlx_lm.models.cache import ArraysCache, KVCache, make_prompt_cache

    stage = _tiny_hybrid_thinker()
    cache = make_prompt_cache(stage.lm)
    assert [type(c) for c in cache] == [ArraysCache, ArraysCache, ArraysCache, KVCache]

    # Step 1 (prefill 3 tokens) and Step 2 (1-token extend)
    h1, l1 = stage._forward_last(mx.zeros((1, 3, 128), dtype=mx.float32), cache)
    h2, l2 = stage._forward_last(mx.ones((1, 1, 128), dtype=mx.float32) * 0.1, cache)
    assert h1.shape == (128,) and l1.shape == (256,)
    assert h2.shape == (128,) and l2.shape == (256,)
    assert np.isfinite(np.array(l2)).all()


def test_prompt_prefill_has_no_microphone_or_reply_side_effects():
    from mlx_lm.models.cache import make_prompt_cache
    from amphionlive_mlx.thinker import ThinkerSessionState

    stage = _tiny_hybrid_thinker()
    state = ThinkerSessionState(mode="qa", decode_preset=stage.spec.decode_preset,
                                system_ids=[6, 7, 8], prev_token_id=0, kv_cache=make_prompt_cache(stage.lm))
    stage.prepare_live(state)
    stage.prepare_live(state)
    assert state.position_count == state.kv_cache[-1].offset == len(state.system_ids)
    assert not state.recent_users and state.frame_index == state.reply_counter == 0
    assert state.fusion_history.shape[1] == 3
    assert not state.pending_inserts and state.delegate_drafts is None


@pytest.mark.parametrize("scenario", [
    "quiet", "insert", "changed_frame", "forced", "unsupported", "draining", "interrupt",
])
def test_paired_listening_matches_serial_cache_and_frame_clock(scenario):
    from dataclasses import replace

    from mlx_lm.models.cache import make_prompt_cache
    from amphionlive_mlx.thinker import ActiveReplyState, ThinkerSessionState, _fork_cache

    if scenario == "unsupported":
        assert _fork_cache([object()]) is None
        return
    mx.random.seed(78)
    stage = _tiny_hybrid_thinker()
    spec = stage.spec
    frames = [mx.random.normal((16,)) for _ in range(4)]
    alternate = mx.random.normal((16,))
    results = []
    for paired in [False, True]:
        state = ThinkerSessionState(
            mode="qa", decode_preset=spec.decode_preset, system_ids=[6, 7],
            prev_token_id=spec.pad_token_id, kv_cache=make_prompt_cache(stage.lm),
        )
        draining = scenario in ("draining", "interrupt")
        if scenario == "interrupt":
            # Make the yield head always eligible. With one frame of input
            # lag, speech at i=1 must interrupt only on the cached frame.
            state.decode_preset = replace(spec.decode_preset, min_user_speech_frames=1, yield_threshold=0.0)
        # Script decisions only. Project, fuse and decode with real quantized weights.
        decisions = iter([0, 0, 2, 0, 0] if scenario == "forced" else [0, 0, 0, 0])
        raw = []
        def pick(state, logits):
            raw.append(np.asarray(logits))
            return mx.eye(256)[next(decisions)]

        stage._reply_logits = pick
        forward = stage._forward_slots
        stage._forward_slots = Mock(wraps=forward)
        output = []
        probs = []
        windows = []
        for i, frame in enumerate(frames):
            if draining and i == 1:
                state.active_reply = ActiveReplyState(1, 0, token_ids=[7], speech_pending=False, text_finished=True)
            if scenario == "insert" and i == 2:
                state.pending_inserts.append([9, 10, 11])
            if scenario == "forced" and i == 1:
                state.typed_reply_pending = True
            lookahead = alternate if scenario == "changed_frame" else frames[2]
            out = stage.step_frame(state, frame, following_frames=[lookahead] if paired and i == 1 else (),
                                   has_talker=draining, is_talking_over_speech=scenario == "interrupt" and i == 1)
            if scenario == "interrupt":
                assert out.yield_fired == out.reply_finished == (i == 2)
                assert out.reply_done_reason == ("yield" if i == 2 else None)
                assert not state.yield_consumed
            output.append((out.frame_index, out.reply_started, out.reply_finished, out.reply_forced))
            probs.append(out.yield_prob)
            windows.append(np.asarray(state.yield_audio_history))
            assert len(state.block_listening) == len(state.recent_users) == state.frame_index == i + 1
            assert bool(state.preview) == (paired and i == 1 and scenario != "forced")
        assert not state.preview
        assert state.position_count == state.kv_cache[-1].offset
        # A rejected prediction can share the next prefill. No extra pass.
        saved_pass = paired and (scenario == "quiet" or draining)
        assert stage._forward_slots.call_count == 4 + (scenario == "forced") - saved_pass
        stage._forward_slots = forward
        results.append((output, np.stack(raw), state, probs, windows))

    (a, logits_a, serial, p, histories), (b, logits_b, fast, q, paired_histories) = results
    assert a == b
    assert a[1][-1] == (scenario == "forced")
    np.testing.assert_allclose(p, q, atol=2e-5)
    for x, y in zip(histories, paired_histories):
        np.testing.assert_allclose(x, y, atol=2e-5)
    np.testing.assert_allclose(logits_a, logits_b, rtol=2e-4, atol=2e-4)
    np.testing.assert_allclose(np.asarray(serial.fusion_history), np.asarray(fast.fusion_history), atol=2e-5)
    for left, right in zip(serial.kv_cache[:-1], fast.kv_cache[:-1]):
        for x, y in zip(left.cache, right.cache):
            np.testing.assert_allclose(np.asarray(x), np.asarray(y), rtol=2e-4, atol=2e-4)
    for x, y in zip(serial.kv_cache[-1].keys_and_values(), fast.kv_cache[-1].keys_and_values()):
        np.testing.assert_allclose(np.asarray(x), np.asarray(y), rtol=2e-4, atol=2e-4)


@pytest.mark.parametrize("scenario", ["quiet", "insert", "changed_frame", "forced", "interrupt"])
def test_queued_microphone_frames_commit_only_the_accepted_prefix(scenario):
    from dataclasses import replace

    from mlx_lm.models.cache import make_prompt_cache
    from amphionlive_mlx.thinker import ActiveReplyState, ThinkerSessionState

    mx.random.seed(82)
    stage = _tiny_hybrid_thinker()
    frames = [mx.random.normal((16,)) for _ in range(10)]
    following = frames[2:9]
    if scenario == "changed_frame":
        following[4] = mx.random.normal((16,))
    results = []
    for batched in (False, True):
        state = ThinkerSessionState(
            mode="qa", decode_preset=replace(stage.spec.decode_preset, min_user_speech_frames=1, yield_threshold=0.0),
            system_ids=[6, 7], prev_token_id=0, kv_cache=make_prompt_cache(stage.lm),
        )
        predictions = [0] * len(frames)
        if scenario == "forced":
            predictions.insert(7, 2)  # close the forced response at its header
        stage._reply_logits = Mock(side_effect=[mx.eye(256)[t] for t in predictions])
        events = []
        for i, frame in enumerate(frames):
            if i == 1 and scenario == "interrupt":
                state.active_reply = ActiveReplyState(1, 0, token_ids=[7], speech_pending=False, text_finished=True)
            if i == 6:
                if scenario == "insert":
                    state.pending_inserts.append([10, 11])
                elif scenario == "forced":
                    state.typed_reply_pending = True
            out = stage.step_frame(
                state, frame, following_frames=following if batched and i == 1 else (),
                has_talker=True, is_talking_over_speech=scenario == "interrupt" and i == 5,
            )
            assert out.yield_fired == (scenario == "interrupt" and i == 6)
            assert out.reply_forced == (scenario == "forced" and i == 6)
            assert state.frame_index == i + 1
            if batched and i == 4:
                assert state.preview.accepted == 4
            events.append((out.yield_prob, np.asarray(state.yield_audio_history), np.asarray(state.fusion_history)))
        assert state.preview is None
        assert state.position_count == state.kv_cache[-1].offset
        results.append((state, events))
    (serial, a), (fast, b) = results
    for step, other in zip(a, b):
        for x, y in zip(step, other):
            np.testing.assert_allclose(x, y, rtol=2e-4, atol=2e-4)
    for left, right in zip(serial.kv_cache[:-1], fast.kv_cache[:-1]):
        for x, y in zip(left.cache, right.cache):
            np.testing.assert_allclose(np.asarray(x), np.asarray(y), rtol=2e-4, atol=2e-4)
    for x, y in zip(serial.kv_cache[-1].keys_and_values(), fast.kv_cache[-1].keys_and_values()):
        np.testing.assert_allclose(np.asarray(x), np.asarray(y), rtol=2e-4, atol=2e-4)


@pytest.mark.parametrize("match", [True, False])
def test_tool_speculation_commits_only_verified_tokens(match):
    from mlx_lm.models.cache import make_prompt_cache
    from amphionlive_mlx.thinker import ThinkerSessionState

    stage = _tiny_hybrid_thinker()
    state = ThinkerSessionState(mode="delegation", decode_preset=stage.spec.decode_preset,
                                system_ids=[10, 11], prev_token_id=0, kv_cache=make_prompt_cache(stage.lm))
    stage.prepare_live(state)
    before = state.kv_cache
    recurrent = tuple(before[0].cache)
    history = state.fusion_history
    real = stage._forward_slots

    def forward(embeddings, cache, count):
        hidden, _ = real(embeddings, cache, count)
        return hidden, mx.eye(256)[mx.array([13, 14 if match else 15, 16])]

    stage._forward_slots = forward
    result = stage._verify_tool_draft(state, 3, [13, 14])
    assert state.position_count == state.kv_cache[-1].offset == (5 if match else 2)
    if match:
        assert result == [13, 14, 16] and state.kv_cache is not before
        assert state.fusion_history is not history
    else:
        assert result is None and state.kv_cache is before and state.fusion_history is history
        assert all(a is b for a, b in zip(recurrent, state.kv_cache[0].cache))


@pytest.mark.parametrize("history_len", [0, 2, 4])
def test_fusion_omits_only_unreachable_left_padding(history_len):
    from amphionlive_mlx.thinker import UserChannelFusionMLX

    fusion = UserChannelFusionMLX(32, dim=16, window_frames=5)
    fusion.window_pad = mx.random.normal((16,))
    inputs = mx.random.normal((1, history_len + 2, 16))
    expected = fusion.run_window(inputs)[:, history_len:]
    actual = fusion.run_window(inputs, history_len=history_len)
    np.testing.assert_allclose(np.asarray(actual), np.asarray(expected), atol=2e-5)

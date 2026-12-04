"""Lightweight synthetic unit tests for convert.py helpers and MLX DuplexHeads/Spec contracts."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import mlx.core as mx
import numpy as np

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


def test_qwen3_5_hybrid_thinker_forward_and_cache() -> None:
    """Verify MLXThinkerStage._forward_last and hybrid ArraysCache+KVCache on 4-bit qwen3_5."""
    from mlx_lm.models import qwen3_5
    from mlx_lm.models.cache import ArraysCache, KVCache, make_prompt_cache
    from mlx_lm.utils import quantize_model

    from amphionlive_mlx.thinker import MLXThinkerStage

    cfg9 = {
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
    m = qwen3_5.Model(qwen3_5.ModelArgs.from_dict(cfg9))
    quantize_model(m, cfg9, group_size=64, bits=4)

    class _DummyLayout:
        header_ids = [1, 2]

    spec = AmphionLiveSpec(model_dir=Path("."), model_type="qwen3_5_text", hidden_size=128, vocab_size=256)
    stage = MLXThinkerStage(spec, m, None, None, _DummyLayout(), embed_dtype=mx.float32)  # type: ignore[arg-type]
    cache = make_prompt_cache(m)
    assert [type(c) for c in cache] == [ArraysCache, ArraysCache, ArraysCache, KVCache]

    # Step 1 (prefill 3 tokens) and Step 2 (1-token extend)
    h1, l1 = stage._forward_last(mx.zeros((1, 3, 128), dtype=mx.float32), cache)
    h2, l2 = stage._forward_last(mx.ones((1, 1, 128), dtype=mx.float32) * 0.1, cache)
    assert h1.shape == (128,) and l1.shape == (256,)
    assert h2.shape == (128,) and l2.shape == (256,)
    assert np.isfinite(np.array(l2)).all()

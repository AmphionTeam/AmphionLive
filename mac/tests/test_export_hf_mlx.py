"""Unit tests for mac/export_hf_mlx.py (LoRA merge, Qwen3.5 VLM extraction, duplex heads, manifest)."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import mlx.core as mx
import numpy as np
import pytest
from safetensors.numpy import save_file as np_save_safetensors

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

import export_hf_mlx as exp
from amphionlive_mlx.spec import AmphionLiveSpec


def test_build_duplex_heads_combines_audio_proj_and_reads_metadata(tmp_path: Path) -> None:
    adapter = tmp_path / "adapter"
    adapter.mkdir()
    np_save_safetensors(
        {"fc1.weight": np.ones((4, 2), dtype=np.float32), "norm.weight": np.ones((2,), dtype=np.float32)},
        str(adapter / "audio_proj.safetensors"),
    )
    ycfg = {
        "audio_dim": 1024,
        "dim": 1024,
        "window_frames": 37,
        "num_layers": 4,
        "num_heads": 8,
        "ffn_mult": 4,
        "null_hidden": True,
    }
    np_save_safetensors(
        {"control_head.weight": np.zeros((5, 4), dtype=np.float32)},
        str(adapter / "heads.safetensors"),
        metadata={"yield_audio_config": json.dumps(ycfg)},
    )

    out_path = tmp_path / "duplex_heads.safetensors"
    n_tensors, parsed_cfg = exp.build_duplex_heads(adapter, out_path)
    assert n_tensors == 3
    assert parsed_cfg == ycfg
    loaded = mx.load(str(out_path))
    assert set(loaded.keys()) == {"audio_proj.fc1.weight", "audio_proj.norm.weight", "control_head.weight"}


@pytest.mark.parametrize("legacy", [False, True], ids=["current", "v1.0.0"])
def test_merge_base_and_lora_dense_qwen3_math(tmp_path: Path, legacy: bool) -> None:
    base_dir = tmp_path / "base"
    base_dir.mkdir()
    (base_dir / "config.json").write_text(json.dumps({"model_type": "qwen3", "hidden_size": 4}), encoding="utf-8")
    (base_dir / "tokenizer.json").write_text("{}", encoding="utf-8")

    rng = np.random.default_rng(42)
    w0 = rng.standard_normal((6, 4)).astype(np.float32)
    a = rng.standard_normal((2, 4)).astype(np.float32)
    b = rng.standard_normal((6, 2)).astype(np.float32)

    mx.save_safetensors(str(base_dir / "model.safetensors"), {"model.layers.0.self_attn.q_proj.weight": mx.array(w0)})
    lora_path = tmp_path / "lora.safetensors"
    mx.save_safetensors(
        str(lora_path),
        {
            "base_model.model.model.layers.0.self_attn.q_proj.lora_A.weight": mx.array(a),
            "base_model.model.model.layers.0.self_attn.q_proj.lora_B.weight": mx.array(b),
        },
    )

    out_dir = tmp_path / "merged"
    tokenizer = {"flexislm_tok_dir": exp.FLEXISLM_TOK_DIR} if legacy else {"qwen3_tok_dir": exp.QWEN3_TOK_DIR}
    merged_count = exp.merge_base_and_lora(
        base_dir,
        lora_path,
        out_dir,
        lora_scale=0.5,
        extract_qwen35_text=False,
        **tokenizer,
    )
    assert merged_count == 1
    assert (out_dir / "chat_template.jinja").is_file()
    assert (out_dir / "tokenizer_config.json").is_file()

    merged = mx.load(str(out_dir / "model.safetensors"))
    got = np.array(merged["model.layers.0.self_attn.q_proj.weight"])
    expected = w0 + 0.5 * (b @ a)
    np.testing.assert_allclose(got, expected, rtol=1e-5, atol=1e-5)


def test_merge_base_and_lora_extracts_qwen35_text_and_strips_visual(tmp_path: Path) -> None:
    base_dir = tmp_path / "mimo_9b"
    base_dir.mkdir()
    (base_dir / "config.json").write_text(
        json.dumps(
            {
                "model_type": "qwen3_5",
                "tie_word_embeddings": False,
                "text_config": {"hidden_size": 8, "vocab_size": 32, "dtype": "bfloat16"},
                "vision_config": {"depth": 4},
            }
        ),
        encoding="utf-8",
    )

    w_q = np.ones((8, 8), dtype=np.float32)
    a = np.full((2, 8), 0.25, dtype=np.float32)
    b = np.full((8, 2), 2.0, dtype=np.float32)

    mx.save_safetensors(
        str(base_dir / "model-00001-of-00001.safetensors"),
        {
            "model.visual.blocks.0.norm1.weight": mx.ones((8,), dtype=mx.float32),
            "model.language_model.layers.0.mlp.gate_proj.weight": mx.array(w_q),
            "lm_head.weight": mx.zeros((32, 8), dtype=mx.float32),
        },
    )
    (base_dir / "model.safetensors.index.json").write_text(
        json.dumps(
            {
                "metadata": {"total_size": 1},
                "weight_map": {
                    "model.visual.blocks.0.norm1.weight": "model-00001-of-00001.safetensors",
                    "model.language_model.layers.0.mlp.gate_proj.weight": "model-00001-of-00001.safetensors",
                    "lm_head.weight": "model-00001-of-00001.safetensors",
                },
            }
        ),
        encoding="utf-8",
    )

    lora_path = tmp_path / "lora.safetensors"
    mx.save_safetensors(
        str(lora_path),
        {
            "base_model.model.model.layers.0.mlp.gate_proj.lora_A.weight": mx.array(a),
            "base_model.model.model.layers.0.mlp.gate_proj.lora_B.weight": mx.array(b),
        },
    )

    out_dir = tmp_path / "merged_9b"
    merged_count = exp.merge_base_and_lora(
        base_dir,
        lora_path,
        out_dir,
        lora_scale=0.5,
        extract_qwen35_text=True,
    )
    assert merged_count == 1

    out_cfg = json.loads((out_dir / "config.json").read_text(encoding="utf-8"))
    assert out_cfg["model_type"] == "qwen3_5_text"
    assert out_cfg["architectures"] == ["Qwen3_5ForCausalLM"]
    assert out_cfg["tie_word_embeddings"] is False

    merged = mx.load(str(out_dir / "model-00001-of-00001.safetensors"))
    assert set(merged.keys()) == {"model.layers.0.mlp.gate_proj.weight", "lm_head.weight"}
    # w_q (1.0) + 0.5 * (2.0 * 0.25 * 2) = 1.5
    np.testing.assert_allclose(np.array(merged["model.layers.0.mlp.gate_proj.weight"]), 1.5, atol=1e-5)


def test_merge_rejects_unmatched_lora_keys(tmp_path: Path) -> None:
    base_dir = tmp_path / "base"
    base_dir.mkdir()
    (base_dir / "config.json").write_text(json.dumps({"model_type": "qwen3"}), encoding="utf-8")
    mx.save_safetensors(str(base_dir / "model.safetensors"), {"model.embed_tokens.weight": mx.zeros((4, 4))})
    lora_path = tmp_path / "lora.safetensors"
    mx.save_safetensors(
        str(lora_path),
        {
            "base_model.model.model.layers.99.self_attn.q_proj.lora_A.weight": mx.zeros((2, 4)),
            "base_model.model.model.layers.99.self_attn.q_proj.lora_B.weight": mx.zeros((4, 2)),
        },
    )
    with pytest.raises(RuntimeError, match="Unmatched LoRA"):
        exp.merge_base_and_lora(base_dir, lora_path, tmp_path / "out", lora_scale=0.5)


def test_presets_produce_valid_amphionlive_specs(tmp_path: Path) -> None:
    for name, preset in exp.PRESETS.items():
        assert preset.use_qwen3_tok == preset.use_flexislm_tok == (name in {"1.7b", "4b"})
        bdir = tmp_path / f"bundle_{name}"
        bdir.mkdir()
        (bdir / "frontend_contract.json").write_text("{}", encoding="utf-8")
        manifest = exp.build_manifest(
            preset,
            source_checkpoint=f"AmphionLive/test-{name}",
            source_base_model=preset.default_base_model,
            talker_source="AmphionLive/AmphionLive-1.0-Talker",
            yield_audio_config=exp.DEFAULT_YIELD_AUDIO_CONFIG,
            frontend_contract_sha256="deadbeef",
        )
        (bdir / "amphionlive.json").write_text(json.dumps(manifest), encoding="utf-8")
        spec = AmphionLiveSpec.from_model_dir(bdir)
        assert spec.model_type == preset.model_type
        assert spec.hidden_size == preset.hidden_size
        assert spec.vocab_size == preset.vocab_size
        assert spec.decode_preset.yield_readout == "null"


def test_contract_sha256_matches_frontend_contract_loader() -> None:
    from amphionlive_mlx.spec import FrontendContract

    sha = exp._contract_sha256(exp.DEFAULT_FRONTEND_CONTRACT)
    contract = FrontendContract.from_file(exp.DEFAULT_FRONTEND_CONTRACT, expected_sha256=sha)
    assert contract.sha256 == sha


@pytest.mark.parametrize("merged", [True, False], ids=["published", "lora"])
def test_export_thinker_precision(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, merged: bool) -> None:
    import convert

    source = tmp_path / "published"
    source.mkdir()
    if merged:
        (source / "model.safetensors.index.json").write_text("{}", encoding="utf-8")
    else:
        (source / "lora.safetensors").touch()
        monkeypatch.setattr(exp, "merge_base_and_lora", lambda *args, **kwargs: 1)
    (source / "duplex_config.json").write_text(json.dumps({
        "frontend_contract_sha256": exp._contract_sha256(exp.DEFAULT_FRONTEND_CONTRACT),
        "header_frames": 1,
    }), encoding="utf-8")

    shared = tmp_path / "shared"
    (shared / "encoder").mkdir(parents=True)
    (shared / "talker_mlx").mkdir()
    output = tmp_path / "mlx"
    calls = []

    def quantize(src: Path, dst: Path, *, bits: int, group_size: int, output_bits: int) -> None:
        calls.append((src, dst, bits, group_size, output_bits))

    monkeypatch.setattr(convert, "convert_thinker", quantize)
    monkeypatch.setattr(exp, "build_duplex_heads", lambda *_: (0, exp.DEFAULT_YIELD_AUDIO_CONFIG))
    args = exp.build_arg_parser().parse_args([
        "--preset", "4b",
        "--checkpoint-repo", "AmphionLive/AmphionLive-1.0-4B",
        "--checkpoint-dir", str(source),
        "--checkpoint-revision", "pinned-source",
        "--output-bits", "8",
        *([] if merged else ["--base-model", str(source), "--keep-merged-hf", str(tmp_path / "merged")]),
        "--reuse-from", str(shared),
        "--cache-dir", str(tmp_path / "cache"),
        "--output", str(output),
    ])

    exp.run_full_or_incremental(args)

    assert calls == [(source if merged else tmp_path / "merged", output, 4, 64, 8)]
    manifest = json.loads((output / "amphionlive.json").read_text(encoding="utf-8"))
    assert manifest["source_checkpoint"] == "AmphionLive/AmphionLive-1.0-4B"
    assert manifest["source_checkpoint_revision"] == "pinned-source"
    assert manifest["header_frames"] == 1

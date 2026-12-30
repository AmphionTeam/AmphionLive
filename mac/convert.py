#!/usr/bin/env python3
"""Convert an exported AmphionLive-1.0 bundle (1.7B, 4B, or 9B) into Apple Silicon MLX layout.

Produces a self-contained MLX bundle under DST_DIR:
  - thinker_mlx/           : 4-bit / 8-bit / bf16 Qwen3 Thinker via mlx_lm
  - duplex_heads.safetensors : AudioProjector + UserChannelFusion + CausalAudioYieldHead
  - encoder/               : decoder-stripped MLX Nemotron-3.5-0.6B FastConformer + mel_filters.npy
  - talker_mlx/            : pure-MLX dots.tts (quantized/fp16 LLM, fp16 DiT/PatchEncoder/Projections,
                             weight-norm-folded decoder-only 48 kHz AudioVAE, latent_stats.npz,
                             precomputed initial_silence_patches.npy, precomputed voices/*_cond.npy)
  - amphionlive.json, frontend_contract.json, voices/

Usage:
  python mac/convert.py SRC_BUNDLE DST_MLX [--bits 4|8|16] [--output-bits 4|8|16] [--talker-llm-bits 4|8|16] [--skip-talker]
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import tempfile
import time
from collections.abc import Callable
from pathlib import Path

import mlx.core as mx
import mlx.nn as nn
import numpy as np

MAC_DIR = Path(__file__).resolve().parent
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.perception import NemotronFastConformerMLX, StreamingMelExtractor
from amphionlive_mlx.spec import AmphionLiveSpec
from amphionlive_mlx.talker import (
    DEFAULT_INITIAL_SILENCE_PATCHES,
    DEFAULT_SPEAKER_SCALE,
    DOTS_SAMPLE_RATE_HZ,
    SPEAKER_SAMPLE_RATE_HZ,
    AudioVaeDecoderMLX,
    DotsCoreProjectionsMLX,
    DotsQwen2MLX,
    DiTMLX,
    PatchEncoderMLX,
)

ROOT_COPY_FILES = (
    "amphionlive.json",
    "frontend_contract.json",
    "duplex_heads.safetensors",
    "system_prompts_zh.json",
    "serving_delegation_prompts_v5_1.json",
)
TOKENIZER_FILES = (
    "tokenizer.json",
    "tokenizer_config.json",
    "vocab.json",
    "merges.txt",
    "special_tokens_map.json",
    "added_tokens.json",
    "chat_template.jinja",
    "generation_config.json",
)
THINKER_EXCLUDED_FILES = (
    *ROOT_COPY_FILES,
    "audio_proj.safetensors",
    "heads.safetensors",
    "lora.safetensors",
)


def _flatten_params(module: nn.Module) -> dict[str, mx.array]:
    from mlx.utils import tree_flatten

    return dict(tree_flatten(module.parameters()))


def add_thinker_args(ap: argparse.ArgumentParser) -> None:
    ap.add_argument("--bits", type=int, default=4, choices=(4, 8, 16), help="Thinker quantization bits (default: 4)")
    ap.add_argument("--group-size", type=int, default=64, help="Thinker quantization group size (default: 64)")
    ap.add_argument(
        "--output-bits",
        type=int,
        choices=(4, 8, 16),
        help=(
            "Thinker vocabulary projection precision (default: same as --bits). "
            "Also affects the input embedding when tied. Use 16 to keep the source weights."
        ),
    )


def validate_output_bits(bits: int, output_bits: int | None) -> None:
    if output_bits is not None and output_bits < bits:
        raise ValueError("--output-bits must be at least --bits")


def _output_predicate(
    src: Path, output_bits: int, group_size: int
) -> Callable[[str, nn.Module], bool | dict]:
    config = json.loads((src / "config.json").read_text(encoding="utf-8"))
    text = config.get("text_config") or config
    if any(cfg.get(k) for cfg in (config, text) for k in ("quantization", "quantization_config")):
        raise ValueError("--output-bits requires an unquantized source checkpoint")
    # Match the projection used in MLXThinkerStage._forward_slots, including
    # Qwen3.5's language_model prefix. Tied Qwen3 models have no lm_head.
    tied = text.get("tie_word_embeddings", config.get("tie_word_embeddings", False))
    projection = "embed_tokens" if tied else "lm_head"

    def predicate(path: str, _module: nn.Module) -> bool | dict:
        if path.rsplit(".", 1)[-1] != projection:
            return True
        if output_bits == 16:
            return False
        return {"bits": output_bits, "group_size": group_size, "mode": "affine"}

    return predicate


def convert_thinker(
    src: Path, dst: Path, *, bits: int, group_size: int, output_bits: int | None = None
) -> None:
    """Convert the Thinker, optionally keeping its output projection at higher precision."""
    validate_output_bits(bits, output_bits)
    output_bits = bits if output_bits is None else output_bits
    predicate = _output_predicate(src, output_bits, group_size) if output_bits > bits else None
    t_dir = dst / "thinker_mlx"
    if t_dir.exists():
        shutil.rmtree(t_dir)

    if bits in (4, 8):
        import mlx_lm.utils as _mlx_lm_utils
        from mlx_lm import convert as lm_convert

        _mlx_lm_utils.MODEL_REMAPPING.setdefault("qwen3_5_text", "qwen3_5")

        # mlx_lm.convert expects only HF model files (avoid copying encoder/talker symlinks)
        with tempfile.TemporaryDirectory(prefix="am_thinker_hf_") as tmp:
            tmp_p = Path(tmp)
            for p in src.iterdir():
                if p.is_file() and p.name not in THINKER_EXCLUDED_FILES:
                    os.symlink(p.resolve(), tmp_p / p.name)
            print(
                f"[convert] Quantizing Thinker -> {bits}-bit (output={output_bits}, group_size={group_size})...",
                flush=True,
            )
            lm_convert(
                hf_path=str(tmp_p),
                mlx_path=str(t_dir),
                quantize=True,
                q_bits=bits,
                q_group_size=group_size,
                quant_predicate=predicate,
            )
            # Normalize qwen3_5_text -> qwen3_5 in saved config.json for stock mlx_lm compatibility
            cfg_p = t_dir / "config.json"
            if cfg_p.is_file():
                cfg_d = json.loads(cfg_p.read_text(encoding="utf-8"))
                if cfg_d.get("model_type") == "qwen3_5_text":
                    cfg_d["model_type"] = "qwen3_5"
                    cfg_p.write_text(json.dumps(cfg_d, indent=2), encoding="utf-8")
    else:
        print("[convert] Copying bf16 Thinker (no quantization)...", flush=True)
        t_dir.mkdir(parents=True, exist_ok=True)
        for p in src.iterdir():
            if p.is_file() and p.name not in THINKER_EXCLUDED_FILES:
                shutil.copy2(p.resolve(), t_dir / p.name)

    # Always preserve exact tokenizer / chat_template files from exported bundle
    for fname in TOKENIZER_FILES:
        fp = src / fname
        if fp.is_file():
            shutil.copy2(fp.resolve(), t_dir / fname)
    print(f"[convert] Thinker ready at {t_dir}", flush=True)


def convert_encoder(src_enc: Path, dst: Path) -> None:
    """Strip RNNT decoder weights and save pure-MLX float32 Nemotron FastConformer + mel_filters."""
    e_dir = dst / "encoder"
    e_dir.mkdir(parents=True, exist_ok=True)
    for fname in ("config.json", "processor_config.json", "preprocessor_config.json"):
        fp = src_enc / fname
        if fp.is_file():
            shutil.copy2(fp.resolve(), e_dir / fname)

    print("[convert] Converting Nemotron-3.5-0.6B FastConformer encoder to MLX layout...", flush=True)
    enc = NemotronFastConformerMLX.from_pretrained(src_enc)
    weights = _flatten_params(enc)
    mx.save_safetensors(str(e_dir / "encoder_mlx.safetensors"), weights)

    mel = StreamingMelExtractor.from_encoder_dir(src_enc)
    np.save(e_dir / "mel_filters.npy", mel.mel_filters)
    size_mb = (e_dir / "encoder_mlx.safetensors").stat().st_size / (1024**2)
    print(f"[convert] Encoder ready at {e_dir} ({size_mb:.1f} MB, {len(weights)} tensors)", flush=True)


def _precompute_silence_and_voices(
    dots_base: Path,
    voices_dir: Path | None,
    xvec_proj: list[nn.Module],
    out_dir: Path,
) -> None:
    """Compute exact initial_silence_patches and CAM++ voice embeddings once using PyTorch CPU."""
    # Load latent stats
    stats_json = dots_base / "latent_stats.json"
    if stats_json.is_file():
        raw_stats = json.loads(stats_json.read_text(encoding="utf-8"))
    else:
        import torch

        raw_stats = torch.load(dots_base / "latent_stats.pt", map_location="cpu", weights_only=False)
    mean = np.asarray(raw_stats["mean"], dtype=np.float32)
    std = np.sqrt(np.asarray(raw_stats["var"], dtype=np.float32))
    np.savez(out_dir / "latent_stats.npz", mean=mean, std=std)

    # Check if reference dots_native is available to compute exact initial_silence_patches & CAM++ xvecs
    ref_candidates = [
        Path.home() / ".cache" / "amphionlive-mlx" / "refs" / "sglang-amphionlive",
    ]
    if os.environ.get("AMPHIONLIVE_REFS_DIR"):
        ref_candidates.insert(0, Path(os.environ["AMPHIONLIVE_REFS_DIR"]) / "sglang-amphionlive")
    dots_native_dir: Path | None = None
    for cand in ref_candidates:
        if (cand / "dots_native" / "vocoder.py").is_file():
            dots_native_dir = cand / "dots_native"
            break

    has_sglang_pkg = False
    try:
        import sglang_omni.models.amphionlive.dots_native.vocoder  # noqa: F401

        has_sglang_pkg = True
    except Exception:
        pass

    if has_sglang_pkg or dots_native_dir is not None:
        import torch

        if not has_sglang_pkg and dots_native_dir is not None:
            import types

            pkg = types.ModuleType("sglang_omni")
            pkg_m = types.ModuleType("sglang_omni.models")
            pkg_a = types.ModuleType("sglang_omni.models.amphionlive")
            pkg_d = types.ModuleType("sglang_omni.models.amphionlive.dots_native")
            pkg_d.__path__ = [str(dots_native_dir)]  # type: ignore[attr-defined]
            sys.modules.setdefault("sglang_omni", pkg)
            sys.modules.setdefault("sglang_omni.models", pkg_m)
            sys.modules.setdefault("sglang_omni.models.amphionlive", pkg_a)
            sys.modules["sglang_omni.models.amphionlive.dots_native"] = pkg_d

        from sglang_omni.models.amphionlive.dots_native.config import load_dots_model_config
        from sglang_omni.models.amphionlive.dots_native.speaker import (
            high_quality_resample,
            load_reference_waveform_16k,
            load_speaker_encoder,
        )
        from sglang_omni.models.amphionlive.dots_native.vocoder import (
            compute_initial_silence_patches,
            load_audio_vae,
        )

        dcfg = load_dots_model_config(dots_base)
        print("[convert] Precomputing initial_silence_patches via AudioVAE encoder...", flush=True)
        vae_pt = load_audio_vae(dcfg.vocoder, dots_base / "vocoder.safetensors", torch.device("cpu"))
        sil_patches = compute_initial_silence_patches(
            vae_pt,
            torch.from_numpy(mean),
            torch.from_numpy(std),
            dcfg.patch_size,
            DEFAULT_INITIAL_SILENCE_PATCHES,
        )
        sil_np = np.concatenate([p.numpy() for p in sil_patches], axis=0).astype(np.float32)
        np.save(out_dir / "initial_silence_patches.npy", sil_np)
        del vae_pt

        if voices_dir is not None and voices_dir.is_dir():
            print("[convert] Precomputing CAM++ speaker embeddings for packaged voices...", flush=True)
            spk_enc = load_speaker_encoder(
                dots_base / "speaker_encoder.safetensors",
                sample_rate=DOTS_SAMPLE_RATE_HZ,
                embedding_size=dcfg.campplus_embedding_size,
                max_audio_seconds=dcfg.xvec_max_audio_seconds,
                device=torch.device("cpu"),
            )
            v_out = out_dir / "voices"
            v_out.mkdir(parents=True, exist_ok=True)
            for wav_p in sorted(voices_dir.glob("*.wav")):
                stem = wav_p.stem
                for suf in ("_en_ref_16k", "_zh_ref_16k", "_ref_16k", "_ref"):
                    if stem.endswith(suf):
                        stem = stem[: -len(suf)]
                        break
                w16 = load_reference_waveform_16k(wav_p)
                w48 = high_quality_resample(w16.unsqueeze(0), SPEAKER_SAMPLE_RATE_HZ, DOTS_SAMPLE_RATE_HZ)
                xvec = spk_enc(w48).numpy().astype(np.float32)  # [1, 512]
                np.save(v_out / f"{stem}_xvec.npy", xvec)
                xv_mx = mx.array(xvec).astype(xvec_proj[0].weight.dtype) * DEFAULT_SPEAKER_SCALE
                cond_mx = xvec_proj[1](xvec_proj[0](xv_mx))
                mx.eval(cond_mx)
                np.save(v_out / f"{stem}_cond.npy", np.array(cond_mx.astype(mx.float32)))
                print(f"  voice {stem}: xvec={xvec.shape}, cond={cond_mx.shape}", flush=True)
            del spk_enc
    else:
        print("[convert] Warning: reference dots_native not found; saving zero initial silence patches.", flush=True)
        np.save(
            out_dir / "initial_silence_patches.npy",
            np.zeros((DEFAULT_INITIAL_SILENCE_PATCHES, 4, 128), dtype=np.float32),
        )


def convert_talker(
    src: Path,
    dst: Path,
    *,
    llm_bits: int = 4,
    llm_group_size: int = 64,
    core_dtype: mx.Dtype = mx.float16,
    vocoder_dtype: mx.Dtype = mx.float32,
    dots_base_override: Path | None = None,
) -> None:
    """Convert dots.tts Talker weights into pure-MLX layout with optional 4/8-bit LLM quantization."""
    t_src = src / "talker"
    if dots_base_override is not None:
        dots_base = dots_base_override.expanduser().resolve()
    else:
        dots_base = (t_src / "dots_base").resolve() if (t_src / "dots_base").is_dir() else t_src.resolve()
    trained_core = t_src / "dots_core.safetensors"
    core_path = trained_core.resolve() if trained_core.is_file() else (dots_base / "model.safetensors")

    out_dir = dst / "talker_mlx"
    out_dir.mkdir(parents=True, exist_ok=True)
    base_out = dst / "talker" / "dots_base"
    base_out.mkdir(parents=True, exist_ok=True)
    for fname in ("config.json", "llm_config.json", *TOKENIZER_FILES):
        fp = dots_base / fname
        if fp.is_file():
            shutil.copy2(fp, base_out / fname)

    cfg = json.loads((dots_base / "config.json").read_text(encoding="utf-8"))
    llm_cfg = json.loads((dots_base / "llm_config.json").read_text(encoding="utf-8"))

    from transformers import AddedToken, AutoTokenizer

    tok = AutoTokenizer.from_pretrained(str(dots_base), local_files_only=True)
    if "<|audio_gen_yield|>" not in tok.get_vocab():
        tok.add_tokens([AddedToken("<|audio_gen_yield|>", special=True, normalized=False)], special_tokens=True)
    vocab_size = max(len(tok), int(llm_cfg["vocab_size"]))

    print(f"[convert] Loading dots.tts core weights from {core_path.name}...", flush=True)
    raw = mx.load(str(core_path))
    if "llm.model.embed_tokens.weight" in raw:
        vocab_size = max(vocab_size, int(raw["llm.model.embed_tokens.weight"].shape[0]))
    llm = DotsQwen2MLX(llm_cfg, vocab_size=vocab_size)
    projections = DotsCoreProjectionsMLX(
        llm_hidden=int(llm_cfg["hidden_size"]),
        dit_hidden=int(cfg["DiT"]["hidden_size"]),
        latent_dim=int(cfg.get("latent_dim", 128)),
        spk_dim=int(cfg.get("campplus_embedding_size", 512)),
    )
    patch_enc = PatchEncoderMLX(cfg, llm_hidden=int(llm_cfg["hidden_size"]))
    dit = DiTMLX(cfg)

    llm_w, proj_w, pe_w, dit_w = [], [], [], []
    for k, v in raw.items():
        vt = v.astype(core_dtype)
        if k.startswith("llm.model."):
            sk = k[len("llm.model.") :]
            if sk == "embed_tokens.weight":
                target_v = llm.embed_tokens.weight.shape[0]
                if vt.shape[0] < target_v:
                    vt = mx.concatenate(
                        [vt, mx.zeros((target_v - vt.shape[0], vt.shape[1]), dtype=vt.dtype)], axis=0
                    )
            llm_w.append((sk, vt))
        elif k == "llm.lm_head.weight":
            continue
        elif k.startswith(("hidden_proj.", "latent_proj.", "coordinate_proj.", "xvec_proj.", "eos_proj.")):
            proj_w.append((k, vt))
        elif k.startswith("patch_encoder."):
            sk = k[len("patch_encoder.") :]
            if sk == "ds_proj.weight":
                pe_w.append(("ds_weight", mx.transpose(vt, (0, 2, 1))))
            elif sk == "ds_proj.bias":
                pe_w.append(("ds_bias", vt))
            elif sk.startswith("encoder.layers."):
                pe_w.append((sk[len("encoder.") :].replace(".attn.", ".").replace(".ffn.", "."), vt))
            else:
                pe_w.append((sk, vt))
        elif k.startswith("velocity_field_predictor."):
            sk = k[len("velocity_field_predictor.") :]
            if sk.startswith("time_embedder.mlp.0."):
                dit_w.append((sk.replace("time_embedder.mlp.0.", "time_embedder.fc1."), vt))
            elif sk.startswith("time_embedder.mlp.2."):
                dit_w.append((sk.replace("time_embedder.mlp.2.", "time_embedder.fc2."), vt))
            elif sk.startswith("output_layer.adaLN_modulation.1."):
                dit_w.append((sk.replace("output_layer.adaLN_modulation.1.", "final_adaln."), vt))
            elif sk.startswith("output_layer.linear."):
                dit_w.append((sk.replace("output_layer.linear.", "output_linear."), vt))
            elif sk.startswith("blocks."):
                dit_w.append(
                    (
                        sk.replace(".attn.", ".")
                        .replace(".ffn.", ".")
                        .replace(".adaLN_modulation.1.", ".adaln."),
                        vt,
                    )
                )
            else:
                dit_w.append((sk, vt))

    llm.load_weights(llm_w, strict=True)
    projections.load_weights(proj_w, strict=True)
    patch_enc.load_weights(pe_w, strict=True)
    dit.load_weights(dit_w, strict=True)
    del raw, llm_w, proj_w, pe_w, dit_w

    if llm_bits in (4, 8):
        print(f"[convert] Quantizing dots.tts DotsQwen2 LLM -> {llm_bits}-bit (group_size={llm_group_size})...", flush=True)
        nn.quantize(llm, group_size=llm_group_size, bits=llm_bits)
    mx.eval(llm.parameters(), projections.parameters(), patch_enc.parameters(), dit.parameters())

    mx.save_safetensors(str(out_dir / "llm.safetensors"), _flatten_params(llm))
    mx.save_safetensors(str(out_dir / "projections.safetensors"), _flatten_params(projections))
    mx.save_safetensors(str(out_dir / "patch_encoder.safetensors"), _flatten_params(patch_enc))
    mx.save_safetensors(str(out_dir / "dit.safetensors"), _flatten_params(dit))

    print("[convert] Folding weight_norm & stripping encoder from 48 kHz AudioVAE vocoder...", flush=True)
    voc = AudioVaeDecoderMLX(cfg["vocoder"])
    voc.load_from_vocoder_safetensors(mx.load(str(dots_base / "vocoder.safetensors")), dtype=vocoder_dtype)
    mx.eval(voc.parameters())
    mx.save_safetensors(str(out_dir / "vocoder.safetensors"), _flatten_params(voc))

    voices_src = (src / "voices").resolve() if (src / "voices").is_dir() else None
    _precompute_silence_and_voices(dots_base, voices_src, projections.xvec_proj, out_dir)

    meta = {
        "source_core": core_path.name,
        "llm_bits": llm_bits if llm_bits in (4, 8) else 16,
        "llm_group_size": llm_group_size,
        "core_dtype": "float16" if core_dtype == mx.float16 else "bfloat16",
        "vocoder_dtype": "float32" if vocoder_dtype == mx.float32 else "float16",
    }
    (out_dir / "dots_core_meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print(f"[convert] Talker ready at {out_dir}", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser(description="Convert exported AmphionLive bundle to Apple Silicon MLX.")
    ap.add_argument("src", help="Source exported bundle dir (e.g. amphionlive-v4.3-1.7b or 4b)")
    ap.add_argument("dst", help="Destination MLX bundle dir")
    add_thinker_args(ap)
    ap.add_argument(
        "--talker-llm-bits",
        type=int,
        default=4,
        choices=(4, 8, 16),
        help="dots.tts LLM quantization bits (default: 4)",
    )
    ap.add_argument("--dots-base", default=None, help="Optional override path to the standalone Talker directory")
    ap.add_argument("--skip-thinker", action="store_true")
    ap.add_argument("--skip-encoder", action="store_true")
    ap.add_argument("--skip-talker", action="store_true")
    args = ap.parse_args()
    if not args.skip_thinker:
        validate_output_bits(args.bits, args.output_bits)

    t0 = time.perf_counter()
    src = Path(args.src).expanduser().resolve()
    dst = Path(args.dst).expanduser().resolve()
    dst.mkdir(parents=True, exist_ok=True)

    # Copy manifests, duplex_heads, and voices
    for fname in ROOT_COPY_FILES:
        fp = src / fname
        if fp.is_file():
            shutil.copy2(fp.resolve(), dst / fname)
    if (src / "voices").is_dir():
        v_dst = dst / "voices"
        if v_dst.exists():
            shutil.rmtree(v_dst)
        shutil.copytree((src / "voices").resolve(), v_dst)

    if not args.skip_thinker:
        convert_thinker(src, dst, bits=args.bits, group_size=args.group_size, output_bits=args.output_bits)
    if not args.skip_encoder:
        convert_encoder((src / "encoder").resolve(), dst)
    if not args.skip_talker:
        convert_talker(
            src,
            dst,
            llm_bits=args.talker_llm_bits,
            dots_base_override=Path(args.dots_base) if args.dots_base else None,
        )

    print(f"\nCONVERT_DONE {dst} in {time.perf_counter() - t0:.1f}s", flush=True)


if __name__ == "__main__":
    main()

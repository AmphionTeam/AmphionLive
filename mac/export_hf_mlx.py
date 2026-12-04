#!/usr/bin/env python3
"""Export and quantize AmphionLive-1.0 Hugging Face checkpoints (LoRA + heads) to Apple Silicon MLX.

Supports Scenario A (Hugging Face LoRA + duplex heads repos without full base weights):
  - 1.7B preset: Qwen/Qwen3-1.7B + AmphionLive/AmphionLive-1.0-1.7B-* (r=64, alpha=32)
  - 4B   preset: Qwen/Qwen3-4B   + AmphionLive/AmphionLive-1.0-4B-*   (r=64, alpha=32)
  - 9B   preset: XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B (VLM -> text-only qwen3_5)
                 + AmphionLive/AmphionLive-1.0-9B-* (r=64, alpha=32)
  - Talker     : AmphionLive/AmphionLive-1.0-Talker (4-bit DotsQwen2 LLM + fp16 DiT/PE + fp32 Vocoder)

Examples:
  # 1) One-command first-time export directly from Hugging Face (zero local paths needed)
  python mac/export_hf_mlx.py \
    --preset 1.7b \
    --adapter-repo AmphionLive/AmphionLive-1.0-1.7B-16ksteps

  # 2) Build 4B / 9B or update a new Thinker checkpoint (~10-35s, reuses encoder/talker/voices)
  python mac/export_hf_mlx.py \
    --preset 4b \
    --adapter-repo AmphionLive/AmphionLive-1.0-4B-10ksteps \
    --reuse-from ~/.cache/amphionlive-mlx/mlx-v4.3-1.7b

  # 3) Fast Talker-only update synced across 1.7B / 4B / 9B
  python mac/export_hf_mlx.py \
    --talker-only \
    --talker-repo AmphionLive/AmphionLive-1.0-Talker \
    --sync-to ~/.cache/amphionlive-mlx/mlx-v4.3-1.7b \
              ~/.cache/amphionlive-mlx/mlx-v4.3-4b \
              ~/.cache/amphionlive-mlx/mlx-v4.3-9b
"""

from __future__ import annotations

import argparse
import gc
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import mlx.core as mx
from safetensors import safe_open

MAC_DIR = Path(__file__).resolve().parent
REPO_ROOT = MAC_DIR.parent
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

DEFAULT_FRONTEND_CONTRACT = REPO_ROOT / "model_serving" / "config" / "frontend_contract_v5_1.json"
DEFAULT_VOICES_DIR = REPO_ROOT / "model_serving" / "voices"
FLEXISLM_TOK_DIR = MAC_DIR / "assets" / "qwen3_flexislm_tok"
DEFAULT_TALKER_REPO = "AmphionLive/AmphionLive-1.0-Talker"
DEFAULT_ENCODER_REPO = "nvidia/nemotron-3.5-asr-streaming-0.6b"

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


@dataclass(frozen=True)
class ModelPreset:
    name: str
    default_base_model: str
    model_type: str
    hidden_size: int
    vocab_size: int
    pad_id: int
    im_start_id: int
    im_end_id: int
    tool_open_id: int
    tool_close_id: int
    lora_rank: int = 64
    lora_alpha: float = 32.0
    extract_qwen35_text: bool = False
    use_flexislm_tok: bool = False


PRESETS: dict[str, ModelPreset] = {
    "1.7b": ModelPreset(
        name="1.7b",
        default_base_model="Qwen/Qwen3-1.7B",
        model_type="qwen3",
        hidden_size=2048,
        vocab_size=151936,
        pad_id=151643,
        im_start_id=151644,
        im_end_id=151645,
        tool_open_id=151657,
        tool_close_id=151658,
        extract_qwen35_text=False,
        use_flexislm_tok=True,
    ),
    "4b": ModelPreset(
        name="4b",
        default_base_model="Qwen/Qwen3-4B",
        model_type="qwen3",
        hidden_size=2560,
        vocab_size=151936,
        pad_id=151643,
        im_start_id=151644,
        im_end_id=151645,
        tool_open_id=151657,
        tool_close_id=151658,
        extract_qwen35_text=False,
        use_flexislm_tok=True,
    ),
    "9b": ModelPreset(
        name="9b",
        default_base_model="XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B",
        model_type="qwen3_5_text",
        hidden_size=4096,
        vocab_size=248320,
        pad_id=248044,
        im_start_id=248045,
        im_end_id=248046,
        tool_open_id=248058,
        tool_close_id=248059,
        extract_qwen35_text=True,
        use_flexislm_tok=False,
    ),
}

DEFAULT_YIELD_AUDIO_CONFIG: dict[str, Any] = {
    "audio_dim": 1024,
    "dim": 1024,
    "window_frames": 37,
    "num_layers": 4,
    "num_heads": 8,
    "ffn_mult": 4,
    "null_hidden": True,
}


def clone_or_copy_dir(src: Path, dst: Path) -> None:
    """Copy a directory, using instant zero-extra-space APFS clonefile on macOS when available."""
    src = src.resolve()
    dst = dst.resolve()
    if src == dst:
        return
    if dst.exists():
        shutil.rmtree(dst)
    dst.parent.mkdir(parents=True, exist_ok=True)
    if platform.system() == "Darwin":
        res = subprocess.run(["cp", "-cR", str(src), str(dst)], capture_output=True)
        if res.returncode == 0:
            return
    shutil.copytree(src, dst)


def _download_modelscope_repo(repo_id: str, dst_dir: Path) -> Path:
    """Download a public repository from ModelScope (modelscope.cn) without extra SDK dependencies."""
    dst_dir.mkdir(parents=True, exist_ok=True)
    api_url = f"https://modelscope.cn/api/v1/models/{repo_id}/repo/files?Revision=master&Recursive=True"
    req = urllib.request.Request(api_url, headers={"User-Agent": "amphionlive-export-hf-mlx/1.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    files = [f for f in data.get("Data", {}).get("Files", []) if f.get("Type") == "blob"]
    if not files:
        raise RuntimeError(f"No files returned from ModelScope for {repo_id}")

    print(f"[download] ModelScope {repo_id} ({len(files)} files) -> {dst_dir}", flush=True)
    for it in files:
        rel = it["Path"]
        if rel.startswith(".git"):
            continue
        expected = int(it.get("Size") or 0)
        out_p = dst_dir / rel
        out_p.parent.mkdir(parents=True, exist_ok=True)
        if out_p.is_file() and expected > 0 and out_p.stat().st_size == expected:
            continue
        quoted = urllib.parse.quote(rel, safe="/")
        url = f"https://modelscope.cn/models/{repo_id}/resolve/master/{quoted}"
        tmp_p = out_p.with_suffix(out_p.suffix + ".part")
        t0 = time.perf_counter()
        dreq = urllib.request.Request(url, headers={"User-Agent": "amphionlive-export-hf-mlx/1.0"})
        with urllib.request.urlopen(dreq, timeout=180) as dresp, open(tmp_p, "wb") as f:
            while True:
                buf = dresp.read(1024 * 1024)
                if not buf:
                    break
                f.write(buf)
        os.replace(tmp_p, out_p)
        dt = max(time.perf_counter() - t0, 1e-6)
        sz = out_p.stat().st_size
        if sz >= 10_000_000:
            print(f"  [done] {rel}: {sz / 1e6:.1f} MB ({sz / 1e6 / dt:.2f} MB/s)", flush=True)
    return dst_dir


def resolve_repo_or_dir(
    repo_or_path: str,
    *,
    cache_dir: Path,
    source: str = "hf",
    revision: str | None = None,
    ignore_patterns: list[str] | None = None,
) -> Path:
    """Resolve either an existing local directory or download a HF / ModelScope repo."""
    cand = Path(repo_or_path).expanduser()
    if cand.is_dir():
        return cand.resolve()

    safe_name = repo_or_path.replace("/", "__")
    if revision is not None:
        safe_name += "@" + urllib.parse.quote(revision, safe="")
    local_dir = cache_dir / safe_name
    if source == "modelscope":
        return _download_modelscope_repo(repo_or_path, local_dir)

    from huggingface_hub import snapshot_download

    print(f"[download] Hugging Face {repo_or_path} -> {local_dir}", flush=True)
    path = snapshot_download(
        repo_id=repo_or_path,
        revision=revision,
        local_dir=str(local_dir),
        ignore_patterns=ignore_patterns,
    )
    return Path(path).resolve()


def read_yield_audio_config(heads_path: Path) -> dict[str, Any]:
    """Read yield_audio_config from heads.safetensors metadata if available."""
    with safe_open(str(heads_path), framework="numpy") as f:
        meta = f.metadata() or {}
    raw = meta.get("yield_audio_config")
    if isinstance(raw, str) and raw.strip():
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            return parsed
    return dict(DEFAULT_YIELD_AUDIO_CONFIG)


def build_duplex_heads(adapter_dir: Path, dst_path: Path) -> tuple[int, dict[str, Any]]:
    """Combine audio_proj.safetensors + heads.safetensors into duplex_heads.safetensors."""
    audio_proj_path = adapter_dir / "audio_proj.safetensors"
    heads_path = adapter_dir / "heads.safetensors"
    if not audio_proj_path.is_file():
        raise FileNotFoundError(f"Missing {audio_proj_path}")
    if not heads_path.is_file():
        raise FileNotFoundError(f"Missing {heads_path}")

    yield_cfg = read_yield_audio_config(heads_path)
    audio_proj = mx.load(str(audio_proj_path))
    heads = mx.load(str(heads_path))

    merged: dict[str, mx.array] = {}
    for k, v in audio_proj.items():
        merged[f"audio_proj.{k}"] = v
    for k, v in heads.items():
        merged[k] = v

    dst_path.parent.mkdir(parents=True, exist_ok=True)
    mx.save_safetensors(str(dst_path), merged)
    print(f"[heads] Wrote {dst_path} ({len(merged)} tensors)", flush=True)
    return len(merged), yield_cfg


def load_lora_pairs(lora_path: Path) -> dict[str, dict[str, mx.array]]:
    """Load peft-formatted LoRA A/B tensor pairs keyed by normalized module stem."""
    if not lora_path.is_file():
        raise FileNotFoundError(f"Missing {lora_path}")
    raw = mx.load(str(lora_path))
    pairs: dict[str, dict[str, mx.array]] = {}
    for key, val in raw.items():
        stem = key.removeprefix("base_model.model.")
        if ".lora_" not in stem:
            raise ValueError(f"Unexpected LoRA key (missing .lora_): {key}")
        stem, which = stem.rsplit(".lora_", 1)
        if which not in ("A.weight", "B.weight"):
            raise ValueError(f"Unexpected LoRA suffix for key: {key}")
        # Normalize multimodal language_model prefix so adapters match text-only shards
        if stem.startswith("model.language_model."):
            stem = "model." + stem[len("model.language_model.") :]
        elif stem.startswith("language_model.model."):
            stem = "model." + stem[len("language_model.model.") :]
        elif stem.startswith("layers."):
            stem = "model." + stem
        pairs.setdefault(stem, {})[which[0]] = val

    incomplete = [s for s, ab in pairs.items() if set(ab.keys()) != {"A", "B"}]
    if incomplete:
        raise ValueError(f"Incomplete LoRA A/B pairs: {incomplete[:5]}")
    return pairs


def extract_qwen35_text_config(base_cfg: dict[str, Any]) -> dict[str, Any]:
    """Extract a standalone Qwen3_5ForCausalLM config.json from a multimodal Qwen3.5 VLM config."""
    text_cfg = dict(base_cfg["text_config"]) if isinstance(base_cfg.get("text_config"), dict) else dict(base_cfg)
    text_cfg["model_type"] = "qwen3_5_text"
    text_cfg["architectures"] = ["Qwen3_5ForCausalLM"]
    if "tie_word_embeddings" not in text_cfg and "tie_word_embeddings" in base_cfg:
        text_cfg["tie_word_embeddings"] = base_cfg["tie_word_embeddings"]
    if "dtype" not in text_cfg:
        text_cfg["dtype"] = text_cfg.get("torch_dtype", "bfloat16")
    return text_cfg


def merge_base_and_lora(
    base_dir: Path,
    lora_path: Path,
    out_hf_dir: Path,
    *,
    lora_scale: float,
    extract_qwen35_text: bool = False,
    flexislm_tok_dir: Path | None = None,
) -> int:
    """Stream base safetensors shards, merge LoRA in fp32 -> native dtype using MLX, and save HF layout."""
    out_hf_dir.mkdir(parents=True, exist_ok=True)
    pairs = load_lora_pairs(lora_path)
    print(f"[lora] Loaded {len(pairs)} A/B pairs (scale={lora_scale}) from {lora_path.name}", flush=True)

    base_cfg_path = base_dir / "config.json"
    if not base_cfg_path.is_file():
        raise FileNotFoundError(f"Missing base model config.json in {base_dir}")
    base_cfg = json.loads(base_cfg_path.read_text(encoding="utf-8"))
    if extract_qwen35_text:
        out_cfg = extract_qwen35_text_config(base_cfg)
        (out_hf_dir / "config.json").write_text(json.dumps(out_cfg, indent=2) + "\n", encoding="utf-8")
    else:
        shutil.copy2(base_cfg_path, out_hf_dir / "config.json")

    for fn in TOKENIZER_FILES:
        fp = base_dir / fn
        if fp.is_file():
            shutil.copy2(fp, out_hf_dir / fn)
    if flexislm_tok_dir is not None and flexislm_tok_dir.is_dir():
        for fn in ("chat_template.jinja", "tokenizer_config.json"):
            fp = flexislm_tok_dir / fn
            if fp.is_file():
                shutil.copy2(fp, out_hf_dir / fn)

    idx_path = base_dir / "model.safetensors.index.json"
    if idx_path.is_file():
        idx = json.loads(idx_path.read_text(encoding="utf-8"))
        shard_names = sorted(set(idx["weight_map"].values()))
    else:
        shard_names = sorted(p.name for p in base_dir.glob("*.safetensors"))
    if not shard_names:
        raise FileNotFoundError(f"No .safetensors shards found in {base_dir}")

    new_weight_map: dict[str, str] = {}
    total_size = 0
    merged_stems: set[str] = set()

    for s_idx, sname in enumerate(shard_names, 1):
        t0 = time.perf_counter()
        shard_tensors = mx.load(str(base_dir / sname))
        out_tensors: dict[str, mx.array] = {}

        for k, w in shard_tensors.items():
            if extract_qwen35_text:
                if k.startswith("model.visual.") or k.startswith("visual."):
                    continue
                norm_k = (
                    "model." + k[len("model.language_model.") :]
                    if k.startswith("model.language_model.")
                    else k
                )
            else:
                norm_k = k

            if norm_k.endswith(".weight"):
                stem = norm_k[: -len(".weight")]
                if stem in pairs:
                    ab = pairs[stem]
                    a = ab["A"].astype(mx.float32)
                    b = ab["B"].astype(mx.float32)
                    w = (w.astype(mx.float32) + lora_scale * (b @ a)).astype(w.dtype)
                    merged_stems.add(stem)
            out_tensors[norm_k] = w

        if out_tensors:
            mx.eval(*out_tensors.values())
            mx.save_safetensors(str(out_hf_dir / sname), out_tensors)
            for nk, arr in out_tensors.items():
                new_weight_map[nk] = sname
                total_size += arr.nbytes

        print(
            f"[merge] Shard {s_idx}/{len(shard_names)} ({sname}): "
            f"{len(out_tensors)} tensors, {len(merged_stems)}/{len(pairs)} LoRA merged "
            f"in {time.perf_counter() - t0:.1f}s",
            flush=True,
        )
        del shard_tensors, out_tensors
        gc.collect()

    missing = sorted(set(pairs.keys()) - merged_stems)
    if missing:
        raise RuntimeError(f"Unmatched LoRA adapters ({len(missing)}): {missing[:10]}")
    print(f"[merge] Merged all {len(merged_stems)}/{len(pairs)} LoRA pairs cleanly.", flush=True)

    if len(shard_names) > 1 or idx_path.is_file():
        (out_hf_dir / "model.safetensors.index.json").write_text(
            json.dumps({"metadata": {"total_size": total_size}, "weight_map": new_weight_map}, indent=2) + "\n",
            encoding="utf-8",
        )
    return len(merged_stems)


def build_manifest(
    preset: ModelPreset,
    *,
    source_checkpoint: str,
    source_base_model: str,
    talker_source: str,
    yield_audio_config: dict[str, Any],
    frontend_contract_sha256: str,
    yield_readout: str = "real",
) -> dict[str, Any]:
    return {
        "format": "amphionlive_export_v1",
        "source_checkpoint": source_checkpoint,
        "source_base_model": source_base_model,
        "model_type": preset.model_type,
        "hidden_size": preset.hidden_size,
        "vocab_size": preset.vocab_size,
        "pad_id": preset.pad_id,
        "im_start_id": preset.im_start_id,
        "im_end_id": preset.im_end_id,
        "tool_open_id": preset.tool_open_id,
        "tool_close_id": preset.tool_close_id,
        "speech_delay_frames": 1,
        "user_frame_lag": 1,
        "encoder_prime_frames": 76,
        "att_context_size": [56, 1],
        "encoder_dim": 1024,
        "fusion_dim": 1024,
        "fusion_window_frames": 37,
        "open_user_norm": False,
        "yield_audio_config": yield_audio_config,
        "yield_audio_banded": True,
        "fused_call_after_reply": True,
        "header_frames": 0,
        "talker_number_words": True,
        "dots_yield_token": "<|audio_gen_yield|>",
        "talker_has_trained_weights": False,
        "talker_resolution_tier": "released",
        "talker_source": talker_source,
        "talker_bridge_enabled": False,
        "talker_bridge_text_scale": 0.0,
        "decode_preset": {
            "yield_readout": yield_readout,
            "yield_threshold": 0.005,
            "yield_window": 3,
            "min_user_speech_frames": 3,
            "start_pad_bias": -1.5,
            "bias_window": [10, 38],
        },
        "frontend_contract_sha256": frontend_contract_sha256,
    }


def _contract_sha256(path: Path) -> str:
    """Return the validated FrontendContract sha256 (prompt+tools hash, NOT raw file bytes)."""
    from amphionlive_mlx.spec import FrontendContract

    return FrontendContract.from_file(path).sha256


def run_talker_only(args: argparse.Namespace) -> None:
    import convert as mac_convert

    talker_repo = args.talker_repo or DEFAULT_TALKER_REPO
    cache_dir = Path(args.cache_dir).expanduser().resolve()
    talker_raw = (
        Path(args.talker_dir).expanduser().resolve()
        if args.talker_dir
        else resolve_repo_or_dir(talker_repo, cache_dir=cache_dir, source="hf")
    )

    voices_dir: Path | None = None
    if args.voices_dir:
        voices_dir = Path(args.voices_dir).expanduser().resolve()
    elif args.sync_to and (Path(args.sync_to[0]).expanduser().resolve() / "voices").is_dir():
        voices_dir = Path(args.sync_to[0]).expanduser().resolve() / "voices"
    elif DEFAULT_VOICES_DIR.is_dir():
        voices_dir = DEFAULT_VOICES_DIR

    with tempfile.TemporaryDirectory(prefix="am_talker_build_") as tmp_build:
        build_p = Path(tmp_build)
        src_p = build_p / "src"
        out_p = build_p / "out"
        src_p.mkdir()
        out_p.mkdir()
        if voices_dir is not None and voices_dir.is_dir():
            os.symlink(voices_dir, src_p / "voices")

        mac_convert.convert_talker(
            src_p,
            out_p,
            llm_bits=args.talker_llm_bits,
            dots_base_override=talker_raw,
        )

        targets: list[Path] = []
        if args.output:
            targets.append(Path(args.output).expanduser().resolve())
        for t in args.sync_to or []:
            p = Path(t).expanduser().resolve()
            if p not in targets:
                targets.append(p)
        if not targets:
            raise ValueError("--talker-only requires --output and/or --sync-to")

        for dst in targets:
            dst.mkdir(parents=True, exist_ok=True)
            clone_or_copy_dir(out_p / "talker_mlx", dst / "talker_mlx")
            clone_or_copy_dir(out_p / "talker", dst / "talker")
            print(f"[talker-only] Synced talker_mlx/ + talker/ -> {dst}", flush=True)


def run_full_or_incremental(args: argparse.Namespace) -> None:
    import convert as mac_convert

    if not args.preset:
        raise ValueError("--preset (1.7b|4b|9b) is required unless --talker-only is set")
    if not args.adapter_repo and not args.adapter_dir:
        raise ValueError("Provide --checkpoint-repo (HF repo ID) or --checkpoint-dir (local path)")

    t0 = time.perf_counter()
    preset = PRESETS[args.preset]
    cache_dir = Path(args.cache_dir).expanduser().resolve()
    cache_dir.mkdir(parents=True, exist_ok=True)
    default_out = Path.home() / ".cache" / "amphionlive-mlx" / f"mlx-v4.3-{preset.name}"
    dst = Path(args.output).expanduser().resolve() if args.output else default_out.resolve()
    reuse = Path(args.reuse_from).expanduser().resolve() if args.reuse_from else None

    lora_rank = args.lora_rank if args.lora_rank is not None else preset.lora_rank
    lora_alpha = args.lora_alpha if args.lora_alpha is not None else preset.lora_alpha
    lora_scale = float(lora_alpha) / float(lora_rank)

    adapter_label = args.adapter_repo or str(Path(args.adapter_dir).expanduser().resolve())
    adapter_dir = (
        Path(args.adapter_dir).expanduser().resolve()
        if args.adapter_dir
        else resolve_repo_or_dir(
            args.adapter_repo, cache_dir=cache_dir, revision=args.checkpoint_revision,
        )
    )

    base_spec = args.base_model or preset.default_base_model
    merged = any((adapter_dir / name).is_file() for name in ("model.safetensors", "model.safetensors.index.json"))
    if merged and args.keep_merged_hf:
        raise ValueError("--keep-merged-hf applies only to LoRA inputs")
    if not merged and not (adapter_dir / "lora.safetensors").is_file():
        raise FileNotFoundError(f"No merged Thinker or LoRA weights found in {adapter_dir}")

    # Resolve frontend_contract.json
    duplex_cfg_path = adapter_dir / "duplex_config.json"
    duplex_cfg = json.loads(duplex_cfg_path.read_text(encoding="utf-8")) if duplex_cfg_path.is_file() else {}
    contract_name = duplex_cfg.get("frontend_contract")
    if args.frontend_contract:
        contract_src = Path(args.frontend_contract).expanduser().resolve()
    elif contract_name:
        contract_src = DEFAULT_FRONTEND_CONTRACT.with_name(Path(contract_name).name)
    elif reuse is not None and (reuse / "frontend_contract.json").is_file():
        contract_src = reuse / "frontend_contract.json"
    else:
        contract_src = DEFAULT_FRONTEND_CONTRACT
    if not contract_src.is_file():
        raise FileNotFoundError("Could not locate frontend_contract.json; pass --frontend-contract")
    contract_sha = _contract_sha256(contract_src)
    trained_contract_sha = duplex_cfg.get("frontend_contract_sha256")
    if trained_contract_sha and contract_sha != trained_contract_sha:
        raise ValueError(f"{contract_src} does not match checkpoint frontend contract {trained_contract_sha}")

    dst.mkdir(parents=True, exist_ok=True)
    if contract_src.resolve() != (dst / "frontend_contract.json").resolve():
        shutil.copy2(contract_src, dst / "frontend_contract.json")
    for name in ("system_prompts_zh.json", "serving_delegation_prompts_v5_1.json"):
        path = DEFAULT_FRONTEND_CONTRACT.with_name(name)
        if path.is_file():
            shutil.copy2(path, dst / name)

    # Voices (default to repo's model_serving/voices/)
    voices_src: Path | None = None
    if args.voices_dir:
        voices_src = Path(args.voices_dir).expanduser().resolve()
    elif reuse is not None and (reuse / "voices").is_dir():
        voices_src = reuse / "voices"
    elif DEFAULT_VOICES_DIR.is_dir():
        voices_src = DEFAULT_VOICES_DIR
    if voices_src is not None and voices_src.is_dir():
        clone_or_copy_dir(voices_src, dst / "voices")

    # 1. Assemble duplex_heads.safetensors
    _, yield_cfg = build_duplex_heads(adapter_dir, dst / "duplex_heads.safetensors")

    # 2. Quantize the released Thinker, or merge a LoRA checkpoint first.
    if merged:
        mac_convert.convert_thinker(adapter_dir, dst, bits=args.bits, group_size=args.group_size)
    else:
        base_dir = resolve_repo_or_dir(base_spec, cache_dir=cache_dir, source=args.base_source)
        flexislm_tok = FLEXISLM_TOK_DIR if preset.use_flexislm_tok and FLEXISLM_TOK_DIR.is_dir() else None
        with tempfile.TemporaryDirectory(prefix=f"am_merged_{preset.name}_", dir=str(cache_dir)) as tmp_hf:
            merged_dir = Path(args.keep_merged_hf).expanduser().resolve() if args.keep_merged_hf else Path(tmp_hf)
            merge_base_and_lora(
                base_dir,
                adapter_dir / "lora.safetensors",
                merged_dir,
                lora_scale=lora_scale,
                extract_qwen35_text=preset.extract_qwen35_text,
                flexislm_tok_dir=flexislm_tok,
            )
            mac_convert.convert_thinker(merged_dir, dst, bits=args.bits, group_size=args.group_size)

    # 3. Encoder (reuse from --reuse-from, or convert from HF nvidia/nemotron-3.5-asr-streaming-0.6b)
    if args.encoder_dir or args.encoder_repo:
        enc_src = (
            Path(args.encoder_dir).expanduser().resolve()
            if args.encoder_dir
            else resolve_repo_or_dir(
                args.encoder_repo,
                cache_dir=cache_dir,
                source="hf",
                ignore_patterns=["*.nemo", "*.gguf", "*.png"],
            )
        )
        if (enc_src / "encoder_mlx.safetensors").is_file():
            clone_or_copy_dir(enc_src, dst / "encoder")
            print(f"[encoder] Reused pure-MLX encoder from {enc_src}", flush=True)
        else:
            mac_convert.convert_encoder(enc_src, dst)
    elif reuse is not None and (reuse / "encoder").is_dir():
        clone_or_copy_dir(reuse / "encoder", dst / "encoder")
        print(f"[encoder] Reused encoder from {reuse / 'encoder'}", flush=True)
    elif not (dst / "encoder" / "encoder_mlx.safetensors").is_file():
        enc_src = resolve_repo_or_dir(
            DEFAULT_ENCODER_REPO,
            cache_dir=cache_dir,
            source="hf",
            ignore_patterns=["*.nemo", "*.gguf", "*.png"],
        )
        mac_convert.convert_encoder(enc_src, dst)

    # 4. Talker (reuse from --reuse-from, or convert from HF AmphionLive/AmphionLive-1.0-Talker)
    talker_label = args.talker_repo or args.talker_dir or ("reused" if reuse is not None else DEFAULT_TALKER_REPO)
    if args.talker_dir or args.talker_repo:
        talker_raw = (
            Path(args.talker_dir).expanduser().resolve()
            if args.talker_dir
            else resolve_repo_or_dir(args.talker_repo, cache_dir=cache_dir, source="hf")
        )
        mac_convert.convert_talker(
            dst,
            dst,
            llm_bits=args.talker_llm_bits,
            dots_base_override=talker_raw,
        )
    elif reuse is not None and (reuse / "talker_mlx").is_dir():
        clone_or_copy_dir(reuse / "talker_mlx", dst / "talker_mlx")
        if (reuse / "talker").is_dir():
            clone_or_copy_dir(reuse / "talker", dst / "talker")
        print(f"[talker] Reused talker_mlx/ from {reuse}", flush=True)
    elif not (dst / "talker_mlx").is_dir():
        talker_raw = resolve_repo_or_dir(DEFAULT_TALKER_REPO, cache_dir=cache_dir, source="hf")
        mac_convert.convert_talker(
            dst,
            dst,
            llm_bits=args.talker_llm_bits,
            dots_base_override=talker_raw,
        )

    # 5. Write amphionlive.json
    manifest = build_manifest(
        preset,
        source_checkpoint=adapter_label,
        source_base_model=base_spec,
        talker_source=talker_label,
        yield_audio_config=yield_cfg,
        frontend_contract_sha256=contract_sha,
        yield_readout=args.yield_readout,
    )
    for name in ("header_frames", "talker_number_words", "speech_delay_frames", "fused_call_after_reply"):
        if name in duplex_cfg:
            manifest[name] = duplex_cfg[name]
    if args.checkpoint_revision:
        manifest["source_checkpoint_revision"] = args.checkpoint_revision
    (dst / "amphionlive.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    print(f"\nEXPORT_HF_MLX_DONE {dst} in {time.perf_counter() - t0:.1f}s", flush=True)


def build_arg_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        description="Quantize merged AmphionLive checkpoints or LoRA adapters for Apple Silicon MLX."
    )
    ap.add_argument("--preset", choices=tuple(PRESETS.keys()), help="Model tier preset (1.7b, 4b, 9b)")
    ap.add_argument("--output", "-o", help="Destination MLX bundle directory")

    ap.add_argument("--checkpoint-repo", "--adapter-repo", dest="adapter_repo", help="HF ID of the merged or LoRA checkpoint")
    ap.add_argument("--checkpoint-dir", "--adapter-dir", dest="adapter_dir", help="Local snapshot of the merged or LoRA checkpoint")
    ap.add_argument("--checkpoint-revision", help="Checkpoint revision to download and record in the bundle")
    ap.add_argument("--base-model", help="Base LLM HF/ModelScope repo ID or local directory (defaults to preset base)")
    ap.add_argument(
        "--base-source",
        choices=("hf", "modelscope"),
        default="hf",
        help="Download source for public base LLMs when --base-model is a repo ID (default: hf)",
    )
    ap.add_argument("--lora-rank", type=int, default=None, help="LoRA rank r (default: 64)")
    ap.add_argument("--lora-alpha", type=float, default=None, help="LoRA alpha (default: 32)")

    ap.add_argument("--talker-repo", help="HF repo ID for Dots.TTS Talker (e.g. AmphionLive/AmphionLive-1.0-Talker)")
    ap.add_argument("--talker-dir", help="Local directory for Dots.TTS Talker")
    ap.add_argument("--encoder-repo", help="HF repo ID for Nemotron FastConformer encoder")
    ap.add_argument("--encoder-dir", help="Local directory for raw HF or already-converted MLX encoder")
    ap.add_argument("--voices-dir", help="Directory containing reference *.wav voice files")
    ap.add_argument("--frontend-contract", help="Path to frontend_contract_v5_1.json (defaults to repo copy)")

    ap.add_argument(
        "--reuse-from",
        help="Existing MLX bundle directory from which to reuse encoder/, talker_mlx/, talker/, voices/, frontend_contract.json",
    )
    ap.add_argument(
        "--talker-only",
        action="store_true",
        help="Only quantize Talker and copy talker_mlx/ + talker/ into --output and/or --sync-to bundles",
    )
    ap.add_argument("--sync-to", nargs="*", help="Existing MLX bundle dirs to update when using --talker-only")

    ap.add_argument("--bits", type=int, default=4, choices=(4, 8, 16), help="Thinker quantization bits (default: 4)")
    ap.add_argument("--group-size", type=int, default=64, help="Thinker quantization group size (default: 64)")
    ap.add_argument(
        "--talker-llm-bits",
        type=int,
        default=4,
        choices=(4, 8, 16),
        help="Talker DotsQwen2 LLM quantization bits (default: 4)",
    )
    ap.add_argument(
        "--yield-readout",
        choices=("real", "null", "either"),
        default="real",
        help="Default yield readout mode in amphionlive.json (default: real)",
    )
    ap.add_argument(
        "--cache-dir",
        default=str(Path.home() / ".cache" / "amphionlive-mlx" / "hf_cache"),
        help="Cache directory for downloaded HF/ModelScope repos and temp merged shards",
    )
    ap.add_argument("--keep-merged-hf", default=None, help="Optional directory to keep merged unquantized HF Thinker")
    return ap


def main() -> None:
    ap = build_arg_parser()
    args = ap.parse_args()
    if args.talker_only:
        run_talker_only(args)
    else:
        run_full_or_incremental(args)


if __name__ == "__main__":
    main()

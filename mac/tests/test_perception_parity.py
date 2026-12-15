"""Numerical parity & speed benchmark for pure-MLX Nemotron-3.5-0.6B Perception."""

from __future__ import annotations

import os
import sys
import time
from pathlib import Path

import mlx.core as mx
import mlx.nn as nn
import numpy as np
import pytest
import soundfile as sf

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.perception import (
    ConformerAttentionMLX,
    MEL_OVERLAP_FRAMES,
    MLXPerceptionStage,
    NemotronEncoderConfig,
    NemotronFastConformerMLX,
    StreamingEncoderCache,
    StreamingMelExtractor,
)
from amphionlive_mlx.spec import FRAME_SAMPLES

CACHE_ROOT = Path(os.environ.get("AMPHION_HOME", Path.home() / ".cache" / "amphionlive-mlx"))
ENCODER_DIR = CACHE_ROOT / "raw" / "encoder"
REF_NEMOTRON_DIR = CACHE_ROOT / "refs"
SAMPLE_WAV = CACHE_ROOT / "fdbench_samples" / "turn_taking_1" / "input.wav"


@pytest.mark.parametrize("quantized", [False, True])
def test_relative_keys_reused_only_for_the_same_position_table_in_inference(quantized):
    cfg = NemotronEncoderConfig(hidden_size=64, num_attention_heads=4, sliding_window=5)
    attention = ConformerAttentionMLX(cfg, layer_idx=0)
    if quantized:
        nn.quantize(attention, group_size=64, bits=8)
    hidden = mx.random.normal((1, 2, cfg.hidden_size))
    length = cfg.history_frames + hidden.shape[1]
    positions = mx.random.normal((1, 2 * length - 1, cfg.hidden_size))
    mask = mx.ones((1, 1, hidden.shape[1], length), dtype=mx.bool_)

    def run():
        shape = (1, cfg.num_attention_heads, cfg.history_frames, cfg.head_dim)
        cache = StreamingEncoderCache([mx.zeros(shape)], [mx.zeros(shape)], {})
        return attention(hidden, positions, mask, cache)

    reference = run()
    assert attention._relative_cache is None
    attention.eval()
    keys = attention._relative_keys(positions)
    assert mx.array_equal(run(), reference).item()
    assert attention._relative_keys(positions) is keys
    assert "_relative_cache" not in attention.parameters()
    changed = -positions
    assert mx.array_equal(attention._relative_keys(changed), attention.relative_k_proj(changed)).item()
    assert attention._relative_keys(positions) is not keys


def test_mel_extractor_parity_vs_torch() -> None:
    if not ENCODER_DIR.is_dir() or not (ENCODER_DIR / "processor_config.json").is_file():
        pytest.skip("Raw nemotron encoder dir not available")
    import torch

    if str(REF_NEMOTRON_DIR) not in sys.path:
        sys.path.insert(0, str(REF_NEMOTRON_DIR))
    from nemotron3_5_asr.feature_extraction_nemotron_asr_streaming import (
        NemotronAsrStreamingFeatureExtractor,
    )

    fe_pt = NemotronAsrStreamingFeatureExtractor.from_pretrained(
        str(ENCODER_DIR), local_files_only=True
    )
    mel_mlx = StreamingMelExtractor.from_encoder_dir(ENCODER_DIR)

    rng = np.random.default_rng(42)
    wave = rng.standard_normal(16000).astype(np.float32) * 0.2

    # PyTorch reference matching sglang-omni StreamingMelExtractor
    w_pt = torch.from_numpy(wave)[None, :]
    w_pre = torch.cat([w_pt[:, :1], w_pt[:, 1:] - fe_pt.preemphasis * w_pt[:, :-1]], dim=1)
    pt_mel = fe_pt.torch_extract_fbank_features(w_pre, device="cpu", center=True)[0].numpy()

    np_mel = mel_mlx.extract(wave, center=True)
    assert pt_mel.shape == np_mel.shape
    max_diff = float(np.max(np.abs(pt_mel - np_mel)))
    mean_diff = float(np.mean(np.abs(pt_mel - np_mel)))
    assert max_diff < 5e-4 and mean_diff < 1e-5, f"Mel max_diff={max_diff}, mean_diff={mean_diff}"


def test_fastconformer_streaming_parity_and_speed() -> None:
    if not (ENCODER_DIR / "model.safetensors").is_file():
        pytest.skip("Raw nemotron model.safetensors not available")
    import torch

    if str(REF_NEMOTRON_DIR) not in sys.path:
        sys.path.insert(0, str(REF_NEMOTRON_DIR))
    from nemotron3_5_asr.configuration_nemotron3_5_asr import Nemotron3_5AsrConfig
    from nemotron3_5_asr.feature_extraction_nemotron_asr_streaming import (
        NemotronAsrStreamingFeatureExtractor,
    )
    from nemotron3_5_asr.modeling_nemotron3_5_asr import Nemotron3_5AsrForRNNT

    # Load real FD-Bench WAV (or random fallback)
    if SAMPLE_WAV.is_file():
        wav, sr = sf.read(str(SAMPLE_WAV), dtype="float32")
        if wav.ndim > 1:
            wav = wav.mean(axis=1)
        assert sr == 16000
    else:
        wav = np.random.default_rng(0).standard_normal(16000 * 3).astype(np.float32) * 0.1

    n_blocks = 24  # 1.92 s = 24 x 80ms blocks
    wav = wav[: n_blocks * FRAME_SAMPLES]

    # 1) Pure-MLX Perception (with 76-frame silence prime, lag=1, [56, 1])
    t_load = time.perf_counter()
    stage_mlx = MLXPerceptionStage.from_model_dir(
        ENCODER_DIR, encoder_prime_frames=76, user_frame_lag=1, num_lookahead_tokens=1
    )
    load_s = time.perf_counter() - t_load
    sess = stage_mlx.new_session()

    mlx_frames: list[np.ndarray] = []
    block_times_ms: list[float] = []
    for i in range(n_blocks):
        block = wav[i * FRAME_SAMPLES : (i + 1) * FRAME_SAMPLES]
        res = stage_mlx.step_block(sess, block)
        block_times_ms.append(res.total_ms)
        if res.encoder_frame is not None:
            mlx_frames.append(np.array(res.encoder_frame, dtype=np.float32))

    assert len(mlx_frames) >= 20
    # Steady-state speed (skip first 2 blocks for Metal JIT warmup)
    avg_ms = float(np.mean(block_times_ms[2:]))
    print(
        f"\n[Perception MLX] load+prime={load_s:.2f}s, "
        f"avg={avg_ms:.2f} ms/80ms-frame (emitted={len(mlx_frames)})"
    )

    # 2) PyTorch CPU reference (exact same streaming loop using DynamicCache + CausalConvPaddingCache)
    cfg = Nemotron3_5AsrConfig.from_pretrained(str(ENCODER_DIR), local_files_only=True)
    full_pt = Nemotron3_5AsrForRNNT.from_pretrained(
        str(ENCODER_DIR), config=cfg, dtype=torch.float32, local_files_only=True
    )
    enc_pt = full_pt.encoder.eval()
    fe_pt = NemotronAsrStreamingFeatureExtractor.from_pretrained(
        str(ENCODER_DIR), local_files_only=True
    )
    mel_mlx = stage_mlx.mel_extractor

    # Run identical 76-frame silence + lag=1 + wav through PyTorch streaming encoder
    total_audio = np.concatenate(
        [np.zeros((76 + 1) * FRAME_SAMPLES, dtype=np.float32), wav]
    )
    past_kv = None
    pad_cache = None
    pt_frames: list[np.ndarray] = []
    mel_used = 0
    sub_factor = 8
    first_mels = 9
    sub_mels = 16
    with torch.inference_mode():
        while True:
            is_first = mel_used == 0
            cm = first_mels if is_first else sub_mels
            mel_end = mel_used + cm
            req = (mel_end - 1) * 160 + 256
            if len(total_audio) < req:
                break
            seg_start = max(0, (mel_used - MEL_OVERLAP_FRAMES) * 160)
            seg_first = seg_start // 160
            seg = total_audio[seg_start:req]
            mel = mel_mlx.extract(seg, center=True)
            mel_slice = mel[mel_used - seg_first : mel_end - seg_first]
            out = enc_pt(
                torch.from_numpy(mel_slice[None, :, :]),
                past_key_values=past_kv,
                padding_cache=pad_cache,
                use_cache=True,
                num_lookahead_tokens=1,
            )
            past_kv = out.past_key_values
            pad_cache = out.padding_cache
            h = out.last_hidden_state[0].numpy()
            for j in range(h.shape[0]):
                pt_frames.append(h[j])
            mel_used = mel_end

    # Drop the 76 prime frames from PyTorch output
    pt_post = pt_frames[76 : 76 + len(mlx_frames)]
    assert len(pt_post) == len(mlx_frames)

    cos_sims = []
    max_diffs = []
    for a, b in zip(mlx_frames, pt_post):
        cs = float(np.dot(a, b) / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-12))
        cos_sims.append(cs)
        max_diffs.append(float(np.max(np.abs(a - b))))

    min_cos = min(cos_sims)
    mean_cos = float(np.mean(cos_sims))
    max_diff = max(max_diffs)
    print(
        f"[Perception Parity] min_cos_sim={min_cos:.6f}, "
        f"mean_cos_sim={mean_cos:.6f}, max_abs_diff={max_diff:.6e}"
    )
    assert min_cos >= 0.999, f"Perception parity failed: min_cos_sim={min_cos}"

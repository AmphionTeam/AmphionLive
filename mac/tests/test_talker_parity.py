"""Pure-MLX dots.tts Talker parity, ODE 10/6/4 benchmarks, and 48 kHz WAV verification."""

from __future__ import annotations

import os
import sys
import time
import types
from pathlib import Path

import mlx.core as mx
import numpy as np
import pytest
import soundfile as sf
import torch

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.talker import (
    DOTS_SAMPLE_RATE_HZ,
    AudioVaeDecoderMLX,
    DotsTalkerMLX,
    TalkerFrameInput,
)

CACHE_ROOT = Path(os.environ.get("AMPHION_HOME", Path.home() / ".cache" / "amphionlive-mlx"))
MLX_17B = CACHE_ROOT / "mlx-v4.3-1.7b"
RAW_DOTS = CACHE_ROOT / "raw" / "dots_base"
REF_SGLANG_AMPH = CACHE_ROOT / "refs" / "sglang-amphionlive"
RESULTS_DIR = MAC_DIR / "results"


def _import_ref_dots():
    pkg = types.ModuleType("sglang_omni")
    pkg_m = types.ModuleType("sglang_omni.models")
    pkg_a = types.ModuleType("sglang_omni.models.amphionlive")
    pkg_d = types.ModuleType("sglang_omni.models.amphionlive.dots_native")
    pkg_a.__path__ = [str(REF_SGLANG_AMPH)]  # type: ignore[attr-defined]
    pkg_d.__path__ = [str(REF_SGLANG_AMPH / "dots_native")]  # type: ignore[attr-defined]
    sys.modules.setdefault("sglang_omni", pkg)
    sys.modules.setdefault("sglang_omni.models", pkg_m)
    sys.modules["sglang_omni.models.amphionlive"] = pkg_a
    sys.modules["sglang_omni.models.amphionlive.dots_native"] = pkg_d
    from sglang_omni.models.amphionlive.dots_native.config import load_dots_model_config
    from sglang_omni.models.amphionlive.dots_native.vocoder import (
        BatchVocoder,
        load_audio_vae,
    )

    return load_dots_model_config, load_audio_vae, BatchVocoder


def test_existing_two_patch_bundle_uses_only_first_silent_patch(tmp_path: Path) -> None:
    talker = DotsTalkerMLX.__new__(DotsTalkerMLX)
    talker.root, talker.dtype = tmp_path, mx.float32
    saved = np.arange(2 * 4 * 128, dtype=np.float32).reshape(2, 4, 128)
    (tmp_path / "talker_mlx").mkdir()
    np.save(tmp_path / "talker_mlx" / "initial_silence_patches.npy", saved)

    patch, = talker._load_initial_silence_patches()
    np.testing.assert_array_equal(np.asarray(patch), saved[:1])


def test_vocoder_streaming_parity_vs_pytorch() -> None:
    if not (MLX_17B / "talker_mlx" / "vocoder.safetensors").is_file():
        pytest.skip("Converted talker_mlx/vocoder.safetensors not available")
    if not (RAW_DOTS / "vocoder.safetensors").is_file():
        pytest.skip("Raw dots vocoder.safetensors not available")

    load_dots_model_config, load_audio_vae, BatchVocoder = _import_ref_dots()
    dcfg = load_dots_model_config(RAW_DOTS)
    pt_vae = load_audio_vae(dcfg.vocoder, RAW_DOTS / "vocoder.safetensors", torch.device("cpu"))
    pt_stream = BatchVocoder(pt_vae, enable_cuda_graph=False).create_stream()

    import json

    raw_cfg = json.loads((RAW_DOTS / "config.json").read_text(encoding="utf-8"))
    mlx_voc = AudioVaeDecoderMLX(raw_cfg["vocoder"])
    mlx_voc.load_weights(list(mx.load(str(MLX_17B / "talker_mlx" / "vocoder.safetensors")).items()), strict=True)
    mx.eval(mlx_voc.parameters())
    mlx_state = mlx_voc.init_stream_state(mx.float32)

    rng = np.random.default_rng(7)
    patches = [rng.standard_normal((1, 4, 128)).astype(np.float32) * 0.25 for _ in range(4)]

    pt_waves = []
    mlx_waves = []
    mlx_times = []
    with torch.inference_mode():
        for p in patches:
            pw = pt_stream.step(torch.from_numpy(p)).reshape(-1).numpy()
            pt_waves.append(pw)
            t0 = time.perf_counter()
            mw_mx = mlx_voc.step_patch(mx.array(p), mlx_state)
            mx.eval(mw_mx)
            mlx_times.append((time.perf_counter() - t0) * 1000.0)
            mlx_waves.append(np.array(mw_mx, dtype=np.float32))

    pt_all = np.concatenate(pt_waves)
    mlx_all = np.concatenate(mlx_waves)
    assert pt_all.shape == mlx_all.shape and pt_all.size > 0
    max_diff = float(np.max(np.abs(pt_all - mlx_all)))
    cos_sim = float(np.dot(pt_all, mlx_all) / (np.linalg.norm(pt_all) * np.linalg.norm(mlx_all) + 1e-12))
    print(
        f"\n[Vocoder 48kHz Parity] samples={pt_all.size}, cos_sim={cos_sim:.6f}, "
        f"max_diff={max_diff:.2e}, avg_ms/160ms_patch={np.mean(mlx_times[1:]):.2f} ms"
    )
    assert cos_sim >= 0.9999 and max_diff < 1e-3


@pytest.mark.parametrize("ode_steps", [10, 6, 4])
def test_dots_talker_mlx_synthesis_and_ode_benchmark(ode_steps: int) -> None:
    if not (MLX_17B / "talker_mlx" / "dots_core_meta.json").is_file():
        pytest.skip("Converted talker_mlx not available")

    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    mx.reset_peak_memory()
    talker = DotsTalkerMLX(MLX_17B, ode_steps=ode_steps, default_voice="serena")
    talker.rng = np.random.default_rng(42)
    sess = talker.new_session("serena")

    text = "Hello! AmphionLive is now running locally on Apple Silicon with pure MLX."
    words = text.split(" ")
    pcm_chunks: list[bytes] = []
    frame = 0
    started = False
    accum = ""
    ttfa_ms = None
    t_reply_start = time.perf_counter()
    llm_ms = dit_ms = pe_ms = voc_ms = total_active_ms = 0.0
    active_patches = 0

    # Feed text streaming ~1 word every 2 frames (simulating Thinker token stream)
    word_idx = 0
    for frame in range(120):
        delta = ""
        finished = False
        if word_idx < len(words) and frame % 2 == 0:
            delta = ("" if word_idx == 0 else " ") + words[word_idx]
            accum += delta
            word_idx += 1
            if word_idx == len(words):
                finished = True
        fin = TalkerFrameInput(
            frame_index=frame,
            reply_id=1,
            reply_started=(not started and bool(delta)),
            speech_delay_frames=1,
            reply_text_delta=delta,
            reply_text=accum,
            reply_finished=finished,
        )
        if fin.reply_started:
            started = True
            t_reply_start = time.perf_counter()
        out = talker.step_frame(sess, fin)
        if out.pcm_patches:
            if ttfa_ms is None:
                ttfa_ms = (time.perf_counter() - t_reply_start) * 1000.0
            pcm_chunks.extend(out.pcm_patches)
            active_patches += len(out.pcm_patches)
            llm_ms += out.dots_llm_ms
            dit_ms += out.dit_ode_ms
            pe_ms += out.patch_encoder_ms
            voc_ms += out.vocoder_ms
            total_active_ms += out.total_ms
        if out.reply_done_reason == "eos":
            break

    assert pcm_chunks, "dots.tts produced no audio!"
    raw = b"".join(pcm_chunks)
    wav = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    dur_s = len(wav) / float(DOTS_SAMPLE_RATE_HZ)
    rms = float(np.sqrt(np.mean(wav * wav)))
    rtf = (total_active_ms / 1000.0) / max(dur_s, 1e-6)
    peak_gb = mx.get_peak_memory() / (1024**3)

    out_wav = RESULTS_DIR / f"dots_mlx_ode{ode_steps}_serena_48k.wav"
    sf.write(str(out_wav), wav, DOTS_SAMPLE_RATE_HZ, subtype="PCM_16")
    print(
        f"\n[dots.tts MLX ODE={ode_steps}] dur={dur_s:.2f}s, rms={rms:.4f}, "
        f"patches={active_patches}, TTFA={ttfa_ms:.1f}ms, RTF={rtf:.3f} "
        f"(llm={llm_ms/max(active_patches,1):.1f}ms, dit={dit_ms/max(active_patches,1):.1f}ms, "
        f"pe={pe_ms/max(active_patches,1):.1f}ms, voc={voc_ms/max(active_patches,1):.1f}ms / 160ms patch), "
        f"peak_mem={peak_gb:.2f}GB -> {out_wav}"
    )
    assert np.isfinite(wav).all()
    assert dur_s >= 1.5 and rms > 0.01


def test_dots_talker_yield_instant_abort() -> None:
    if not (MLX_17B / "talker_mlx" / "dots_core_meta.json").is_file():
        pytest.skip("Converted talker_mlx not available")
    talker = DotsTalkerMLX(MLX_17B, ode_steps=4, default_voice="serena")
    sess = talker.new_session("serena")
    talker.step_frame(
        sess,
        TalkerFrameInput(
            frame_index=0, reply_id=1, reply_started=True, reply_text_delta="Hello world ", reply_text="Hello world "
        ),
    )
    assert sess["active_turn"] is not None
    out = talker.step_frame(sess, TalkerFrameInput(frame_index=1, yield_fired=True, yield_prob=0.85))
    assert out.reply_done_reason == "yield"
    assert sess["active_turn"] is None
    assert not out.pcm_patches


def test_mlx_audio_flash_talker_backend() -> None:
    import os

    os.environ["HF_HUB_OFFLINE"] = "1"
    from amphionlive_mlx.talker import MlxAudioTalkerBackend

    try:
        backend = MlxAudioTalkerBackend(output_sample_rate_hz=48000)
    except Exception as exc:  # noqa: BLE001
        pytest.skip(f"Kokoro-82M not cached locally: {exc}")

    assert backend.model_id == "mlx-community/Kokoro-82M-bf16"
    sess = backend.new_session()
    assert (sess["voice"], sess["voice_zh"]) == ("am_michael", "zm_yunxi")
    out = backend.step_frame(
        sess,
        TalkerFrameInput(
            frame_index=0,
            reply_id=1,
            reply_started=True,
            reply_text_delta="Hello from AmphionLive!",
            reply_finished=True,
        ),
    )
    assert out.pcm_patches and out.reply_done_reason == "eos"
    # Verify yield clears buffer cleanly
    backend.step_frame(
        sess,
        TalkerFrameInput(frame_index=1, reply_id=2, reply_started=True, reply_text_delta="Testing "),
    )
    y_out = backend.step_frame(sess, TalkerFrameInput(frame_index=2, yield_fired=True))
    assert y_out.reply_done_reason == "yield" and not sess["buffered_text"]


def test_stateful_poly_resampler_zero_click() -> None:
    from scipy.signal import resample_poly

    from amphionlive_mlx.talker import _StatefulPolyResampler

    rng = np.random.default_rng(7)
    t = np.arange(24000, dtype=np.float32) / 24000.0
    sig = (0.4 * np.sin(2.0 * np.pi * 440.0 * t) + 0.1 * rng.standard_normal(t.size)).astype(np.float32)
    ref = resample_poly(sig, 2, 1).astype(np.float32)

    rs = _StatefulPolyResampler(24000, 48000, pad=16)
    parts = [rs.push(sig[i : i + 3840], flush=False) for i in range(0, sig.size, 3840)]
    parts.append(rs.push(np.zeros(0, dtype=np.float32), flush=True))
    streamed = np.concatenate(parts)

    assert streamed.shape == ref.shape
    assert float(np.max(np.abs(streamed - ref))) < 1e-5

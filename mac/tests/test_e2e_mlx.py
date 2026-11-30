"""End-to-end Apple Silicon M3 Pro MLX tests: Thinker parity, FD-Bench WAVs, and WebSocket server."""

from __future__ import annotations

import base64
import json
import os
import sys
from pathlib import Path

import mlx.core as mx
import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.engine import AmphionLiveMLXEngine
from amphionlive_mlx.server import create_app
from amphionlive_mlx.spec import FRAME_SAMPLES, INPUT_SAMPLE_RATE_HZ
from amphionlive_mlx.thinker import MLXThinkerStage

CACHE_ROOT = Path(os.environ.get("AMPHION_HOME", Path.home() / ".cache" / "amphionlive-mlx"))
MLX_17B = CACHE_ROOT / "mlx-v4.3-1.7b"
RAW_17B = CACHE_ROOT / "raw" / "amphionlive-v4.3-1.7b"
FDBENCH_DIR = CACHE_ROOT / "fdbench_samples"
RESULTS_DIR = MAC_DIR / "results"


def test_thinker_parity_vs_pytorch_hf() -> None:
    """Compare MLX Thinker (bf16 & 4-bit) greedy top-1 and p_yield vs PyTorch HF Qwen3."""
    if not (RAW_17B / "model.safetensors").is_file() or not (MLX_17B / "thinker_mlx").is_dir():
        pytest.skip("1.7B Thinker weights not yet ready")

    import torch
    from transformers import AutoModelForCausalLM

    from amphionlive_mlx.perception import MLXPerceptionStage

    # Extract 16 real encoder frames from FD-Bench turn_taking_1
    wav_path = FDBENCH_DIR / "turn_taking_1" / "input.wav"
    wav, sr = sf.read(str(wav_path), dtype="float32")
    if wav.ndim > 1:
        wav = wav.mean(axis=1)
    assert sr == INPUT_SAMPLE_RATE_HZ

    perc = MLXPerceptionStage.from_model_dir(MLX_17B / "encoder")
    p_sess = perc.new_session()
    frames: list[tuple[np.ndarray, float, bool, bool]] = []
    # Feed enough blocks to capture user utterance + silence pause (turn-taking trigger!)
    n_blocks = min(len(wav) // FRAME_SAMPLES, 90)
    for i in range(n_blocks):
        r = perc.step_block(p_sess, wav[i * FRAME_SAMPLES : (i + 1) * FRAME_SAMPLES])
        if r.encoder_frame is not None:
            frames.append(
                (
                    np.array(r.encoder_frame, dtype=np.float32),
                    r.block_rms,
                    r.is_listening_speech,
                    r.is_talking_over_speech,
                )
            )

    # Run MLX 4-bit Thinker
    th_mlx = MLXThinkerStage.from_model_dir(MLX_17B)
    s_mlx = th_mlx.new_session(mode="qa", language="en")
    mlx_tokens: list[int] = []
    mlx_yields: list[float] = []
    mlx_replies: list[str] = []
    for enc, rms, ls, tos in frames:
        res = th_mlx.step_frame(
            s_mlx, mx.array(enc), block_rms=rms, is_listening_speech=ls, is_talking_over_speech=tos
        )
        mlx_tokens.append(s_mlx.prev_token_id)
        mlx_yields.append(res.yield_prob)
        if res.reply_finished:
            mlx_replies.append(res.reply_text)

    # Also run MLX bf16 (unquantized raw) to verify exact backbone parity vs PyTorch HF on 16 frames
    th_bf16 = MLXThinkerStage.from_model_dir(RAW_17B)
    s_bf16 = th_bf16.new_session(mode="qa", language="en")
    bf16_tokens: list[int] = []
    bf16_yields: list[float] = []
    for enc, rms, ls, tos in frames[:32]:
        res = th_bf16.step_frame(
            s_bf16, mx.array(enc), block_rms=rms, is_listening_speech=ls, is_talking_over_speech=tos
        )
        bf16_tokens.append(s_bf16.prev_token_id)
        bf16_yields.append(res.yield_prob)

    # PyTorch HF Qwen3 check on first 16 frames (system prompt + 16 frames)
    pt_model = AutoModelForCausalLM.from_pretrained(
        str(RAW_17B), torch_dtype=torch.float32, local_files_only=True
    ).eval()
    import types

    ref_dir = CACHE_ROOT / "refs" / "sglang-amphionlive"
    pkg = types.ModuleType("sglang_omni")
    pkg_m = types.ModuleType("sglang_omni.models")
    pkg_a = types.ModuleType("sglang_omni.models.amphionlive")
    pkg_a.__path__ = [str(ref_dir)]  # type: ignore[attr-defined]
    sys.modules.setdefault("sglang_omni", pkg)
    sys.modules.setdefault("sglang_omni.models", pkg_m)
    sys.modules["sglang_omni.models.amphionlive"] = pkg_a
    from sglang_omni.models.amphionlive.fusion import DuplexHeads
    from sglang_omni.models.amphionlive.spec import AmphionLiveSpec as RefSpec

    pt_heads = DuplexHeads.from_spec(RefSpec.from_model_dir(RAW_17B), device="cpu").float()
    embed_pt = pt_model.get_input_embeddings()

    pt_tokens: list[int] = []
    pt_yields: list[float] = []
    with torch.inference_mode():
        sys_ids = torch.tensor([s_bf16.system_ids], dtype=torch.long)
        sys_emb = embed_pt(sys_ids)
        fused_sys, f_hist = pt_heads.fusion(
            sys_emb, torch.zeros_like(sys_emb), torch.zeros((1, sys_ids.shape[1]), dtype=torch.bool)
        )
        f_hist = f_hist[:, -36:]
        past_kv = None
        y_hist = None
        prev_tok = th_bf16.spec.pad_token_id
        for t in range(16):
            enc_t = torch.from_numpy(frames[t][0])
            u_emb = pt_heads.project_user(enc_t[None])[None]
            t_emb = embed_pt(torch.tensor([[prev_tok]], dtype=torch.long))
            f_slot, p_slot = pt_heads.fusion(
                t_emb, u_emb, torch.ones((1, 1), dtype=torch.bool), history=f_hist
            )
            f_hist = torch.cat([f_hist, p_slot], dim=1)[:, -36:]
            inp = torch.cat([fused_sys, f_slot], dim=1) if t == 0 else f_slot
            out = pt_model(inputs_embeds=inp, past_key_values=past_kv, use_cache=True, output_hidden_states=True)
            past_kv = out.past_key_values
            lg = out.logits[0, -1]
            h_last = out.hidden_states[-1][0, -1]
            tok = int(lg.argmax().item())
            yr = pt_heads.readout_yield_logits(
                h_last, enc_t, audio_history=y_hist, is_text_frame=torch.tensor(False), readout="null"
            )
            y_hist = yr.audio_history
            pt_tokens.append(tok)
            pt_yields.append(float(yr.selected_logits.sigmoid().item()))
            prev_tok = tok

    bf16_match = sum(a == b for a, b in zip(bf16_tokens[:16], pt_tokens)) / 16.0
    q4_match = sum(a == b for a, b in zip(mlx_tokens[:16], pt_tokens)) / 16.0
    bf16_ydiff = max(abs(a - b) for a, b in zip(bf16_yields[:16], pt_yields))
    q4_ydiff = max(abs(a - b) for a, b in zip(mlx_yields[:16], pt_yields))
    print(
        f"\n[Thinker Parity vs PyTorch HF (16 frames)] "
        f"bf16 top-1={bf16_match*100:.1f}% (p_yield max_diff={bf16_ydiff:.2e}), "
        f"4-bit top-1={q4_match*100:.1f}% (p_yield max_diff={q4_ydiff:.2e})"
    )
    assert bf16_match >= 0.99 and bf16_ydiff < 1e-2
    assert q4_match >= 0.93


@pytest.mark.parametrize(
    "tier,subdir,budget_ms",
    [
        ("1.7b", "mlx-v4.3-1.7b", 80.0),
        ("4b", "mlx-v4.3-4b", 80.0),
        ("9b", "mlx-v4.3-9b", 120.0),
    ],
)
def test_e2e_fdbench_and_websocket_server(tier: str, subdir: str, budget_ms: float) -> None:
    """Verify full-duplex 1.7B/4B/9B E2E on FD-Bench WAVs + /ws/amphionlive & /v1/realtime WS routes."""
    bundle_dir = CACHE_ROOT / subdir
    if not (bundle_dir / "thinker_mlx").is_dir() or not (bundle_dir / "talker_mlx").is_dir():
        pytest.skip(f"Converted MLX {tier} bundle not yet ready at {bundle_dir}")

    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    engine = AmphionLiveMLXEngine(bundle_dir, talker_backend="dots", ode_steps=6, default_voice="serena")

    # 1) Offline FD-Bench turn-taking sample
    tt_wav = FDBENCH_DIR / "turn_taking_1" / "input.wav"
    rep_tt = engine.run_wav_file(
        tt_wav,
        output_wav=RESULTS_DIR / f"v43_{tier}_q4_turn_taking_assistant_48k.wav",
        stereo_duplex_wav=RESULTS_DIR / f"v43_{tier}_q4_turn_taking_duplex_48k.wav",
        tail_silence_s=3.5,
    )
    print(f"\n[E2E {tier} Turn-Taking] {json.dumps({k: v for k, v in rep_tt.items() if k != 'events'}, ensure_ascii=False)}")
    assert rep_tt["thinker_ms_per_frame"] <= budget_ms
    assert len(rep_tt["replies"]) >= 1

    # 2) Offline FD-Bench user-interruption sample
    ui_wav = FDBENCH_DIR / "user_interruption_1" / "input.wav"
    rep_ui = engine.run_wav_file(
        ui_wav,
        output_wav=RESULTS_DIR / f"v43_{tier}_q4_user_interruption_assistant_48k.wav",
        stereo_duplex_wav=RESULTS_DIR / f"v43_{tier}_q4_user_interruption_duplex_48k.wav",
        tail_silence_s=3.0,
    )
    print(f"\n[E2E {tier} User-Interruption] {json.dumps({k: v for k, v in rep_ui.items() if k != 'events'}, ensure_ascii=False)}")
    assert rep_ui["thinker_ms_per_frame"] <= budget_ms

    # 3) FastAPI WebSocket protocol smoke test (/healthz, /status, /ws/amphionlive, /v1/realtime)
    app = create_app(engine)
    client = TestClient(app)
    assert client.get("/healthz").json()["ok"] is True
    assert client.get("/status").json()["talker_backend"] == "dots"

    silence_frame = bytes(FRAME_SAMPLES * 2)
    with client.websocket_connect("/ws/amphionlive") as ws:
        ws.send_text(json.dumps({"type": "session.start", "mode": "qa", "voice": "serena"}))
        ready = json.loads(ws.receive_text())
        assert ready["type"] == "session.ready"
        assert ready["output_sample_rate"] == 48000
        ws.send_bytes(silence_frame)
        ws.send_bytes(silence_frame)
        ws.send_text(json.dumps({"type": "session.end"}))

    with client.websocket_connect("/v1/realtime") as ws:
        created = json.loads(ws.receive_text())
        assert created["type"] == "session.created"
        ws.send_text(
            json.dumps(
                {
                    "type": "input_audio_buffer.append",
                    "audio": base64.b64encode(silence_frame).decode("ascii"),
                }
            )
        )
        ws.send_text(json.dumps({"type": "input_audio_buffer.commit"}))
        committed = json.loads(ws.receive_text())
        assert committed["type"] == "input_audio_buffer.committed"

"""Unit & numerical parity tests for AmphionLiveSpec and pure-MLX DuplexHeads vs PyTorch."""

from __future__ import annotations

import os
import sys
import types
from pathlib import Path

import mlx.core as mx
import numpy as np
import pytest
import torch

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.spec import AmphionLiveSpec, FrontendContract
from amphionlive_mlx.thinker import DuplexHeadsMLX

CACHE_ROOT = Path(os.environ.get("AMPHION_HOME", Path.home() / ".cache" / "amphionlive-mlx"))
RAW_17B = CACHE_ROOT / "raw" / "amphionlive-v4.3-1.7b"
REF_SGLANG_AMPH = CACHE_ROOT / "refs" / "sglang-amphionlive"


def _import_ref_fusion():
    pkg = types.ModuleType("sglang_omni")
    pkg_m = types.ModuleType("sglang_omni.models")
    pkg_a = types.ModuleType("sglang_omni.models.amphionlive")
    pkg_a.__path__ = [str(REF_SGLANG_AMPH)]  # type: ignore[attr-defined]
    sys.modules.setdefault("sglang_omni", pkg)
    sys.modules.setdefault("sglang_omni.models", pkg_m)
    sys.modules["sglang_omni.models.amphionlive"] = pkg_a
    from sglang_omni.models.amphionlive.fusion import DuplexHeads
    from sglang_omni.models.amphionlive.spec import AmphionLiveSpec as RefSpec

    return DuplexHeads, RefSpec


def test_spec_and_contract_load() -> None:
    if not (RAW_17B / "amphionlive.json").is_file():
        pytest.skip("Raw 1.7B manifest not available")
    spec = AmphionLiveSpec.from_model_dir(RAW_17B)
    assert spec.model_type == "qwen3"
    assert spec.hidden_size == 2048
    assert spec.att_context_size == (56, 1)
    assert spec.encoder_prime_frames == 76
    assert spec.user_frame_lag == 1
    assert spec.decode_preset.yield_readout == "null"
    assert abs(spec.decode_preset.yield_threshold - 0.005) < 1e-9
    assert spec.decode_preset.yield_window == 3
    contract = FrontendContract.from_file(
        spec.frontend_contract_path, expected_sha256=spec.frontend_contract_sha256
    )
    assert len(contract.qa_system_prompt) > 20


def test_duplex_heads_numerical_parity_vs_pytorch() -> None:
    if not (RAW_17B / "duplex_heads.safetensors").is_file():
        pytest.skip("Raw 1.7B duplex_heads.safetensors not available")

    RefDuplexHeads, RefSpec = _import_ref_fusion()
    spec_mlx = AmphionLiveSpec.from_model_dir(RAW_17B)
    spec_pt = RefSpec.from_model_dir(RAW_17B)

    heads_mlx = DuplexHeadsMLX.from_spec(spec_mlx, dtype=mx.float32)
    heads_pt = RefDuplexHeads.from_spec(spec_pt, device="cpu").float()

    rng = np.random.default_rng(123)
    enc_frames = rng.standard_normal((1, 8, 1024)).astype(np.float32) * 0.5
    text_embeds = rng.standard_normal((1, 8, 2048)).astype(np.float32) * 0.2
    hidden_states = rng.standard_normal((1, 8, 2048)).astype(np.float32) * 0.5
    is_closed = np.array([[True, True, False, False, False, True, False, False]])

    with torch.inference_mode():
        # 1) AudioProjector
        pt_user = heads_pt.project_user(torch.from_numpy(enc_frames))
        mlx_user = heads_mlx.project_user(mx.array(enc_frames))
        mx.eval(mlx_user)
        proj_diff = float(np.max(np.abs(pt_user.numpy() - np.array(mlx_user))))
        assert proj_diff < 1e-4, f"AudioProjector max_diff={proj_diff}"

        # 2) UserChannelFusion (multi-step streaming with history!)
        pt_hist = None
        mlx_hist = None
        fusion_diffs = []
        for t in range(8):
            pf, pp = heads_pt.fusion(
                torch.from_numpy(text_embeds[:, t : t + 1]),
                pt_user[:, t : t + 1],
                torch.from_numpy(is_closed[:, t : t + 1]),
                history=pt_hist,
            )
            pt_hist = pp if pt_hist is None else torch.cat([pt_hist, pp], dim=1)[:, -36:]

            mf, mp = heads_mlx.fusion(
                mx.array(text_embeds[:, t : t + 1]),
                mlx_user[:, t : t + 1],
                mx.array(is_closed[:, t : t + 1]),
                history=mlx_hist,
            )
            mx.eval(mf, mp)
            mlx_hist = mp if mlx_hist is None else mx.concatenate([mlx_hist, mp], axis=1)[:, -36:]
            fusion_diffs.append(float(np.max(np.abs(pf.numpy() - np.array(mf)))))
        max_fusion_diff = max(fusion_diffs)
        assert max_fusion_diff < 1e-4, f"UserChannelFusion max_diff={max_fusion_diff}"

        # 3) CausalAudioYieldHead (streaming real + null readout)
        pt_yh = None
        mlx_yh = None
        yield_diffs = []
        for t in range(8):
            is_txt = not bool(is_closed[0, t])
            pr = heads_pt.readout_yield_logits(
                torch.from_numpy(hidden_states[0, t]),
                torch.from_numpy(enc_frames[0, t]),
                audio_history=pt_yh,
                is_text_frame=torch.tensor(is_txt),
                readout="null",
            )
            pt_yh = pr.audio_history

            mr = heads_mlx.readout_yield_logits(
                mx.array(hidden_states[0, t]),
                mx.array(enc_frames[0, t]),
                audio_history=mlx_yh,
                is_text_frame=is_txt,
                readout="null",
            )
            mx.eval(mr.selected_logits)
            mlx_yh = mr.audio_history
            p_pt = float(pr.selected_logits.sigmoid().item())
            p_mx = float(mx.sigmoid(mr.selected_logits).item())
            yield_diffs.append(abs(p_pt - p_mx))
        max_yield_diff = max(yield_diffs)
        print(
            f"\n[DuplexHeads Parity] audio_proj_diff={proj_diff:.2e}, "
            f"fusion_diff={max_fusion_diff:.2e}, p_yield_diff={max_yield_diff:.2e}"
        )
        assert max_yield_diff < 1e-5, f"CausalAudioYieldHead p_yield diff={max_yield_diff}"

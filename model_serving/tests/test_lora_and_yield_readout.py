"""LoRA checkpoints (merged at load), the talker fallback, and the yield readout on text-writing frames."""
import json
from types import SimpleNamespace

import pytest
import torch
from torch import nn

from amphionlive1.model import merge_lora, talker_weights, thinker_lora_base
from amphionlive1.yield_head import CausalAudioYieldHead, default_yield_readout, readout_yield_logits


def test_merge_lora_adds_scaled_product_per_linear():
    torch.manual_seed(0)
    lm = nn.Module()
    lm.model = nn.Module()
    lm.model.proj = nn.Linear(6, 4, bias=False)
    base = lm.model.proj.weight.detach().clone()
    a, b = torch.randn(2, 6), torch.randn(4, 2)
    adapters = {'base_model.model.model.proj.lora_A.weight': a, 'base_model.model.model.proj.lora_B.weight': b}
    assert merge_lora(lm, adapters, 0.5) == 1
    assert torch.allclose(lm.model.proj.weight, base + 0.5 * b @ a)


def test_merge_lora_rejects_adapters_for_missing_modules():
    lm = nn.Module()
    lm.proj = nn.Linear(2, 2)
    with pytest.raises(ValueError):
        merge_lora(lm, {'base_model.model.other.lora_A.weight': torch.zeros(1, 2),
                        'base_model.model.other.lora_B.weight': torch.zeros(2, 1)}, 1.0)


def test_lora_base_follows_asr_checkpoint(tmp_path):
    asr = tmp_path / 'asr'
    asr.mkdir()
    (asr / 'asr_lora_config.json').write_text(json.dumps(
        {'base_lm_checkpoint': None, 'base_lm_pretrained': '/models/MiMo-V2.6-Distill-Qwen-9B'}))
    cfg = {'mimo_path': 'weights/MiMo-V2.6-Distill-Qwen-9B'}
    assert thinker_lora_base({'init_from': str(asr)}, cfg) is None
    stage3 = tmp_path / 'stage3'
    stage3.mkdir()
    (stage3 / 'lm.pt').write_bytes(b'')
    assert thinker_lora_base({'init_from': str(stage3)}, cfg) == stage3 / 'lm.pt'
    assert thinker_lora_base({'init_from': '/missing'}, dict(cfg, thinker_base='pretrained')) is None
    with pytest.raises(FileNotFoundError):
        thinker_lora_base({'init_from': '/missing'}, cfg)


def test_talker_weights_fall_back_to_released_dots(tmp_path):
    assert talker_weights(tmp_path) is None
    donor = tmp_path / 'donor'
    donor.mkdir()
    for name in ('bridge.pt', 'dots_core.pt'):
        (donor / name).write_bytes(b'')
    assert talker_weights(tmp_path, str(donor)) == donor
    with pytest.raises(FileNotFoundError):
        talker_weights(tmp_path, str(tmp_path))


def _model(null_hidden: bool):
    torch.manual_seed(0)
    head = CausalAudioYieldHead(8, 6, dim=8, window_frames=3, num_layers=1, num_heads=2, null_hidden=null_hidden)
    nn.init.normal_(head.readout[-1].weight)
    if null_hidden:
        nn.init.normal_(head.null_hidden)
    return SimpleNamespace(control_head=nn.Linear(8, 5), audio_yield_head=head)


def test_readout_reads_null_state_only_on_text_frames():
    model = _model(True)
    assert model.audio_yield_head.config['null_hidden'] is True and default_yield_readout(model) == 'null'
    h, a = torch.randn(8), torch.randn(6)
    real, _, r, n = readout_yield_logits(model, h, a, text=torch.tensor(True), readout='real')
    assert n is None and torch.equal(real, r)
    either, _, r, null = readout_yield_logits(model, h, a, text=torch.tensor(True), readout='either')
    assert torch.allclose(either, torch.maximum(r, null)) and not torch.allclose(r, null)
    only_null, _, _, _ = readout_yield_logits(model, h, a, text=torch.tensor(True), readout='null')
    assert torch.allclose(only_null, null)
    closed, _, r2, n2 = readout_yield_logits(model, h, a, text=torch.tensor(False), readout='either')
    assert n2 is None and torch.allclose(closed, real)


def test_readout_batched_rows_and_checkpoints_without_null_state():
    model = _model(True)
    h, a = torch.randn(3, 1, 8), torch.randn(3, 1, 6)
    text = torch.tensor([[True], [False], [True]])
    logits, history, real, null = readout_yield_logits(model, h, a, text=text, readout='either')
    assert logits.shape == (3, 1) and history.shape[0] == 3
    assert torch.allclose(logits[1], real[1]) and torch.allclose(null[1], real[1])
    plain = _model(False)
    assert 'null_hidden' not in plain.audio_yield_head.config and default_yield_readout(plain) == 'real'
    with pytest.raises(ValueError):
        readout_yield_logits(plain, torch.randn(8), torch.randn(6), text=torch.tensor(True), readout='null')


def test_calibration_retains_real_floor_and_reports_unmodified_auxiliary_logits():
    model = _model(True)
    hidden, audio = torch.randn(3, 1, 8), torch.randn(3, 1, 6)
    text = torch.tensor([[True], [False], [True]])
    result, history, real, null = readout_yield_logits(
        model, hidden, audio, text=text, readout='either', null_penalty=2.77)
    unscaled, other_history, _, other_null = readout_yield_logits(
        model, hidden, audio, text=text, readout='either')
    assert torch.allclose(null, other_null) and torch.equal(history, other_history)
    assert torch.allclose(result, torch.maximum(real.float(), null.float() - 2.77))
    assert torch.equal(result[1], unscaled[1]) and torch.all(result >= real)

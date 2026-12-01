"""The published files load through the same entry points as native checkpoints."""

import json
from types import SimpleNamespace

import pytest
import torch
from safetensors.torch import save_file
from torch import nn

from amphionlive1.checkpoint import HF_FILES, HF_MODEL, HF_MODEL_INDEX, checkpoint_hidden_size, read_hf_heads, validate_checkpoint
from amphionlive1.decode_presets import checkpoint_preset
from amphionlive1.layout import checkpoint_contract
from amphionlive1.model import AudioProjector, load_thinker_weights, thinker_model_path
from amphionlive1.run_settings import run_settings


def test_hf_checkpoint_loads_and_uses_its_training_defaults(tmp_path):
    thinker = nn.Module()
    thinker.lm = nn.Module()
    thinker.lm.proj = nn.Linear(4, 4, bias=False)
    thinker.audio_proj = AudioProjector(4, 4)
    base = thinker.lm.proj.weight.detach().clone()
    a, b = torch.ones(64, 4), torch.ones(4, 64)
    save_file({'base_model.model.proj.lora_A.weight': a, 'base_model.model.proj.lora_B.weight': b},
              tmp_path / 'lora.safetensors')
    projector = AudioProjector(4, 4).state_dict()
    save_file(projector, tmp_path / 'audio_proj.safetensors')
    null = torch.ones(4)
    save_file({'audio_yield_head.null_hidden': null}, tmp_path / 'heads.safetensors', metadata={
        'state_dict_layout': 'module_name.tensor_name',
        'yield_audio_config': json.dumps({'null_hidden': True}),
    })

    assert validate_checkpoint(tmp_path) == HF_FILES
    assert checkpoint_hidden_size(tmp_path, {}) == 4
    assert torch.equal(read_hf_heads(tmp_path / 'heads.safetensors')['audio_yield_head']['null_hidden'], null)
    assert checkpoint_preset(tmp_path) == 'v4.1'
    assert checkpoint_contract(tmp_path)[1].name == 'frontend_contract_v5_1.json'
    args = SimpleNamespace(checkpoint=tmp_path, config='config/model.yaml')
    assert run_settings(args, {})[0] == dict(header_frames=0, talker_number_words=True, speech_delay_frames=1)

    load_thinker_weights(thinker, tmp_path, {'mimo_path': 'example'}, 'cpu')
    torch.testing.assert_close(thinker.lm.proj.weight, base + 0.5 * (b @ a))
    torch.testing.assert_close(thinker.audio_proj.fc2.weight, projector['fc2.weight'])


def test_checkpoint_detection_keeps_native_files_together(tmp_path):
    (tmp_path / 'lora.safetensors').touch()
    with pytest.raises(FileNotFoundError, match=r'audio_proj.safetensors, heads.safetensors'):
        validate_checkpoint(tmp_path)

    for name in ('lm.pt', 'audio_proj.pt', 'heads.pt'):
        (tmp_path / name).touch()
    assert validate_checkpoint(tmp_path) == ('lm.pt', 'audio_proj.pt', 'heads.pt')


@pytest.mark.parametrize('sharded', [False, True])
def test_merged_checkpoint_loads_without_a_backbone_or_adapter(tmp_path, sharded):
    thinker = nn.Module()
    thinker.lm = nn.Linear(4, 4)
    thinker.audio_proj = AudioProjector(4, 4)
    original_weight = thinker.lm.weight.detach().clone()
    projector = AudioProjector(4, 4).state_dict()
    save_file(projector, tmp_path / 'audio_proj.safetensors')
    (tmp_path / 'heads.safetensors').touch()
    (tmp_path / 'lora.safetensors').write_text('stale file from an earlier download')
    for name in ('config.json', 'tokenizer.json', 'tokenizer_config.json'):
        (tmp_path / name).touch()
    model_file = HF_MODEL_INDEX if sharded else HF_MODEL
    if sharded:
        shard = 'model-00001-of-00001.safetensors'
        (tmp_path / HF_MODEL_INDEX).write_text(json.dumps({'weight_map': {'weight': shard}}))
        with pytest.raises(FileNotFoundError, match=shard):
            validate_checkpoint(tmp_path)
        (tmp_path / shard).touch()
    else:
        (tmp_path / model_file).touch()

    assert validate_checkpoint(tmp_path) == (model_file, *HF_FILES[1:])
    assert thinker_model_path({}, tmp_path) == str(tmp_path)
    assert checkpoint_hidden_size(tmp_path, {}) == 4
    args = SimpleNamespace(checkpoint=tmp_path, config='config/model.yaml')
    assert run_settings(args, {})[0] == dict(header_frames=0, talker_number_words=True, speech_delay_frames=1)

    load_thinker_weights(thinker, tmp_path, {}, 'cpu')
    torch.testing.assert_close(thinker.lm.weight, original_weight)
    torch.testing.assert_close(thinker.audio_proj.fc2.weight, projector['fc2.weight'])

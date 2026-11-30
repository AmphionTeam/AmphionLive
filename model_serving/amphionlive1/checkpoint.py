"""Read native training checkpoints and the AmphionLive Hugging Face export."""
from __future__ import annotations

import json
from pathlib import Path

HF_FILES = ('lora.safetensors', 'audio_proj.safetensors', 'heads.safetensors')


def checkpoint_files(checkpoint) -> tuple[str, str, str]:
    ckpt = Path(checkpoint)
    if (ckpt / 'lm.pt').is_file():
        return 'lm.pt', 'audio_proj.pt', 'heads.pt'
    if (ckpt / 'lora.pt').is_file() or not any((ckpt / name).is_file() for name in HF_FILES):
        return 'lora.pt', 'audio_proj.pt', 'heads.pt'
    return HF_FILES


def is_hf_checkpoint(checkpoint) -> bool:
    return checkpoint_files(checkpoint) == HF_FILES


def validate_checkpoint(checkpoint) -> tuple[str, str, str]:
    ckpt = Path(checkpoint)
    files = checkpoint_files(ckpt)
    missing = [name for name in files if not (ckpt / name).is_file()]
    if missing:
        if missing[0] == 'lora.pt':
            missing[0] = 'lm.pt or lora.pt'
        raise FileNotFoundError(f'{ckpt}: missing checkpoint files: {", ".join(missing)}')
    return files


def checkpoint_metadata(checkpoint) -> dict:
    ckpt = Path(checkpoint)
    metadata = {}
    if is_hf_checkpoint(ckpt):
        # The 1.0 Hub exports omit duplex_config.json. These are the settings shared by their training runs.
        metadata = {
            'thinker_lora': {'rank': 64, 'alpha': 32},
            'frontend_contract': 'frontend_contract_v5_1.json',
            'frontend_contract_sha256': '2d66759e17302a24a1e2e49dd340a1fed9862adac5d4de259932c68c8ecd57ab',
            'header_frames': 0,
            'talker_number_words': True,
            'speech_delay_frames': 1,
            'fused_call_after_reply': True,
        }
    path = ckpt / 'duplex_config.json'
    if path.is_file():
        metadata.update(json.loads(path.read_text(encoding='utf-8')))
    return metadata


def read_hf_heads(path, *, metadata_only: bool = False) -> dict:
    from safetensors import safe_open

    with safe_open(str(path), framework='pt', device='cpu') as archive:
        metadata = archive.metadata() or {}
        if metadata.get('state_dict_layout') != 'module_name.tensor_name':
            raise ValueError(f'{path}: expected AmphionLive heads with module_name.tensor_name keys')
        heads = {'yield_audio_config': json.loads(metadata['yield_audio_config'])}
        if not metadata_only:
            for key in archive.keys():
                module, name = key.split('.', 1)
                heads.setdefault(module, {})[name] = archive.get_tensor(key)
        return heads


def checkpoint_hidden_size(checkpoint, cfg) -> int:
    if is_hf_checkpoint(checkpoint):
        from safetensors import safe_open

        path = Path(checkpoint) / 'audio_proj.safetensors'
        with safe_open(str(path), framework='pt', device='cpu') as archive:
            return archive.get_slice('fc2.weight').get_shape()[0]
    return int(cfg.get('thinker_hidden_size', 4096))

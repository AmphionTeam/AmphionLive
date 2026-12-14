"""Read native training checkpoints and the AmphionLive Hugging Face export."""
from __future__ import annotations

import json
from pathlib import Path

HF_FILES = ('lora.safetensors', 'audio_proj.safetensors', 'heads.safetensors')
HF_MODEL = 'model.safetensors'
HF_MODEL_INDEX = 'model.safetensors.index.json'
PROMPT_PROFILES = ('auto', 'training', 'reproduction', '9b_reproduction', '9b_deployment', '9b_override')
RELEASE_FRONTEND_CONTRACT_SHA256 = '2d66759e17302a24a1e2e49dd340a1fed9862adac5d4de259932c68c8ecd57ab'
# Released Thinker shapes by architecture and vocabulary size.
RELEASE_THINKER_SHAPES = {
    ('qwen3', 151936): {(1024, 28, 3072): '0.6b', (2048, 28, 6144): '1.7b', (2560, 36, 9728): '4b'},
    ('qwen3_5_text', 248320): {(4096, 32, 12288): '9b'},
}


def released_thinker_size(config, contract: dict) -> str | None:
    if contract.get('sha256') != RELEASE_FRONTEND_CONTRACT_SHA256:
        return None
    family = (getattr(config, 'model_type', None), getattr(config, 'vocab_size', None))
    shape = tuple(getattr(config, key, None) for key in ('hidden_size', 'num_hidden_layers', 'intermediate_size'))
    return RELEASE_THINKER_SHAPES.get(family, {}).get(shape)


def resolve_prompt_profile(config, contract: dict, *, profile: str = 'auto') -> str:
    if profile == '9b_override':
        return '9b_deployment'
    if profile != 'auto':
        return profile
    size = released_thinker_size(config, contract)
    if size in ('0.6b', '1.7b', '4b'):
        return 'training'
    if size == '9b':
        return '9b_reproduction'
    # Unrecognized checkpoints retain the fallback system text and short tool schema.
    return 'auto'


def use_release_training_prompts(config, contract: dict, *, profile: str = 'auto') -> bool:
    return resolve_prompt_profile(config, contract, profile=profile) in ('training', 'reproduction', '9b_reproduction')


def checkpoint_files(checkpoint) -> tuple[str, str, str]:
    ckpt = Path(checkpoint)
    if (ckpt / 'lm.pt').is_file():
        return 'lm.pt', 'audio_proj.pt', 'heads.pt'
    if (ckpt / 'lora.pt').is_file():
        return 'lora.pt', 'audio_proj.pt', 'heads.pt'
    for name in (HF_MODEL, HF_MODEL_INDEX):
        if (ckpt / name).is_file():
            return name, *HF_FILES[1:]
    if any((ckpt / name).is_file() for name in HF_FILES):
        return HF_FILES
    return 'lora.pt', 'audio_proj.pt', 'heads.pt'


def is_hf_checkpoint(checkpoint) -> bool:
    return checkpoint_files(checkpoint)[1] == HF_FILES[1]


def is_merged_hf_checkpoint(checkpoint) -> bool:
    return checkpoint_files(checkpoint)[0] in (HF_MODEL, HF_MODEL_INDEX)


def validate_checkpoint(checkpoint) -> tuple[str, str, str]:
    ckpt = Path(checkpoint)
    files = checkpoint_files(ckpt)
    required = files
    if files[0] in (HF_MODEL, HF_MODEL_INDEX):
        required += ('config.json', 'tokenizer.json', 'tokenizer_config.json')
    if files[0] == HF_MODEL_INDEX:
        index = json.loads((ckpt / HF_MODEL_INDEX).read_text(encoding='utf-8'))
        weight_map = index.get('weight_map') if isinstance(index, dict) else None
        if not isinstance(weight_map, dict) or not weight_map or any(
            not isinstance(name, str) or Path(name).name != name or not name.endswith('.safetensors')
            for name in weight_map.values()
        ):
            raise ValueError(f'{ckpt / HF_MODEL_INDEX}: invalid weight_map')
        required += tuple(sorted(set(weight_map.values())))
    missing = [name for name in required if not (ckpt / name).is_file()]
    if missing:
        if missing[0] == 'lora.pt':
            missing[0] = 'lm.pt or lora.pt'
        raise FileNotFoundError(f'{ckpt}: missing checkpoint files: {", ".join(missing)}')
    return files


def checkpoint_metadata(checkpoint) -> dict:
    ckpt = Path(checkpoint)
    metadata = {}
    if is_hf_checkpoint(ckpt):
        # Defaults shared by the 1.0 Hub exports, including older exports without duplex_config.json.
        metadata = {
            'frontend_contract': 'frontend_contract_v5_1.json',
            'frontend_contract_sha256': RELEASE_FRONTEND_CONTRACT_SHA256,
            'header_frames': 0,
            'talker_number_words': True,
            'speech_delay_frames': 1,
            'fused_call_after_reply': True,
        }
        if not is_merged_hf_checkpoint(ckpt):
            metadata['thinker_lora'] = {'rank': 64, 'alpha': 32}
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

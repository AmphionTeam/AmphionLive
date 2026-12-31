"""Read native training checkpoints and the AmphionLive Hugging Face export."""
from __future__ import annotations

import json
from pathlib import Path

HF_FILES = ('lora.safetensors', 'audio_proj.safetensors', 'heads.safetensors')
# Distinct filename prevents a 1.0 loader from silently applying just one part of the recipe.
PREVIEW_ADAPTER = 'duplex_lora.safetensors'
PREVIEW_PROFILE = '1.1'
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
    if contract.get('amphionlive_version') == PREVIEW_PROFILE:
        if size is None or size != contract.get('thinker_size'):
            raise ValueError('AmphionLive 1.1 checkpoint and base model do not match')
        return PREVIEW_PROFILE
    if size in ('0.6b', '1.7b', '4b'):
        return 'training'
    if size == '9b':
        return '9b_reproduction'
    # Unrecognized checkpoints retain the fallback system text and short tool schema.
    return 'auto'


def use_release_training_prompts(config, contract: dict, *, profile: str = 'auto') -> bool:
    return resolve_prompt_profile(config, contract, profile=profile) in ('training', 'reproduction', '9b_reproduction', PREVIEW_PROFILE)


def checkpoint_files(checkpoint) -> tuple[str, str, str]:
    ckpt = Path(checkpoint)
    if (ckpt / PREVIEW_ADAPTER).is_file():
        return PREVIEW_ADAPTER, *HF_FILES[1:]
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
    if files[0] == PREVIEW_ADAPTER:
        cfg = checkpoint_metadata(ckpt)
        if cfg.get('amphionlive_version') != PREVIEW_PROFILE:
            raise ValueError(f'{ckpt}: expected 1.1 duplex_config.json for {PREVIEW_ADAPTER}')
        required += ('tokenizer.json', 'tokenizer_config.json', 'chat_template.jinja')
        if cfg['merge']['lower_asr']:
            required += ('asr_lower.safetensors',)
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
    if metadata.get('amphionlive_version') == PREVIEW_PROFILE:
        if checkpoint_files(ckpt)[0] != PREVIEW_ADAPTER:
            raise FileNotFoundError(f'{ckpt}: missing {PREVIEW_ADAPTER}')
        validate_preview_config(metadata)
    return metadata


def validate_preview_config(meta: dict) -> None:
    if meta.get('thinker_size') not in ('0.6b', '1.7b', '4b', '9b'):
        raise ValueError('Unsupported 1.1 Thinker size')
    if meta.get('frontend_contract_sha256') != RELEASE_FRONTEND_CONTRACT_SHA256:
        raise ValueError('AmphionLive 1.1 requires the released frontend contract')
    if meta.get('thinker_lora') != {'rank': 64, 'alpha': 32}:
        raise ValueError('Unexpected rank or alpha for the 1.1 adapters')
    merge = meta.get('merge')
    if not isinstance(merge, dict) or set(merge) != {'lower_asr', 'middle_base', 'writer_base'}:
        raise ValueError('Invalid 1.1 merge configuration')
    for key, value in merge.items():
        if type(value) not in (int, float) or not 0 <= value <= 1:
            raise ValueError(f'Invalid 1.1 merge coefficient {key}')
    if merge['middle_base'] and (merge['lower_asr'] or merge['writer_base']):
        raise ValueError('The middle-layer and two-stream recipes are mutually exclusive')
    if merge['lower_asr'] and not merge['writer_base']:
        raise ValueError('An ASR controller needs a separate writer')
    if meta.get('word_sampler') != '1.1':
        raise ValueError('Unsupported word sampler')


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

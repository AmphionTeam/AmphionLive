"""Load a 1.1 controller and, when present, the low-rank difference for its reply writer."""
from __future__ import annotations

import re

import torch

from amphionlive1.checkpoint import released_thinker_size, validate_preview_config


def _pairs(tensors, modules, rank, layers):
    result = {}
    for key, t in tensors.items():
        match = re.fullmatch(r'base_model\.model\.(model\.layers\.(\d+)\.\w+\.\w+)\.lora_([AB])\.weight', key)
        if not match or int(match[2]) >= layers or not isinstance(modules.get(match[1]), torch.nn.Linear):
            raise ValueError(f'Unexpected 1.1 LoRA tensor {key}')
        name, side = match[1], match[3]
        out_dim, in_dim = modules[name].weight.shape
        shape = (rank, in_dim) if side == 'A' else (out_dim, rank)
        if t.shape != shape or t.dtype != torch.float32:
            raise ValueError(f'{key} must be float32 with shape {shape}')
        result.setdefault(name, {})[side] = t
    if any(len(ab) != 2 for ab in result.values()):
        raise ValueError('Unpaired LoRA tensors')
    return result


@torch.no_grad()
def merge_preview(lm, live, asr, metadata):
    """Merge *products* in float32. The writer shares the base and keeps its own attention cache."""
    validate_preview_config(metadata)
    size = released_thinker_size(lm.config, {'sha256': metadata['frontend_contract_sha256']})
    if size != metadata['thinker_size']:
        raise ValueError('Wrong base model for 1.1 preview')
    settings, recipe = metadata['thinker_lora'], metadata['merge']
    rank, layers = settings['rank'], lm.config.num_hidden_layers
    scale = settings['alpha'] / rank
    modules = dict(lm.named_modules())
    spoken = _pairs(live, modules, rank, layers)
    recognition = _pairs(asr, modules, rank, layers // 2)
    lower = {k for k in spoken if int(k.split('.')[2]) < layers // 2}
    if len(spoken) != (248 if size == '9b' else 7 * layers):
        raise ValueError('Incomplete 1.1 speech adapter')
    if recognition.keys() != (lower if recipe['lower_asr'] else set()):
        raise ValueError('Mismatched lower-layer ASR adapter')

    # L and S are the scaled duplex and ASR updates. Only layers in the
    # middle half of a single-stream model use the reduced LoRA scale.
    writer = {}
    for name, pair in spoken.items():
        w = modules[name].weight
        a, b = pair['A'].to(w.device), pair['B'].to(w.device)
        i = int(name.split('.')[2])
        d = recipe['lower_asr'] if name in lower else 0.
        m = recipe['middle_base'] if layers // 4 <= i < 3 * layers // 4 else 0.
        delta = b @ a
        if d:
            sa, sb = recognition[name]['A'].to(w.device), recognition[name]['B'].to(w.device)
            delta = (1 - d) * delta + d * (sb @ sa)
        w.copy_(w.float() + (scale * (1 - m)) * delta)

        # Writer target (1-s)L minus controller ((1-d)L + dS).
        s = recipe['writer_base']
        if s:
            diff = b * (scale * (d - s))
            if d:
                a = torch.cat([a, sa], 0)
                diff = torch.cat([diff, sb * (-scale * d)], 1)
            writer[name] = (a.to(w).contiguous(), diff.to(w).contiguous())
    return writer

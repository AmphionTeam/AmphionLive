"""Checkpoint training defaults, bundle overrides, then explicit serving flags."""
from pathlib import Path

import yaml

from amphionlive1.checkpoint import checkpoint_metadata, is_hf_checkpoint

RUN_KEYS = ('header_frames', 'talker_number_words', 'speech_delay_frames')


def run_settings(args, cfg):
    ckpt = Path(args.checkpoint)
    train = next((p for p in (ckpt / 'train_config.yaml', ckpt.parent / 'train_config.yaml') if p.is_file()), None)
    saved = yaml.safe_load(train.read_text()) or {} if train else cfg
    source = str(train) if train else f'{args.config} (no train_config.yaml with the checkpoint)'
    if is_hf_checkpoint(ckpt):
        saved = checkpoint_metadata(ckpt) | (saved if train else {})
        source = f'{ckpt} (Hugging Face export)' + (f' + {train}' if train else '')
    found = {k: saved.get(k) for k in RUN_KEYS}
    serving = ckpt / 'serving.yaml'
    if serving.is_file():
        overrides = yaml.safe_load(serving.read_text()) or {}
        if not isinstance(overrides, dict) or set(overrides) - set(RUN_KEYS):
            raise SystemExit(f'{serving}: unknown settings; it may set {list(RUN_KEYS)}')
        found.update(overrides)
        source += f' + {serving}'
    for key in RUN_KEYS:
        value = getattr(args, key, 'auto')
        if value != 'auto':
            found[key] = (value == 'on') if key == 'talker_number_words' else (None if value == 'full' else int(value))
            source += f' + command line ({key})'
    header = None if found['header_frames'] is None else int(found['header_frames'])
    delay = 2 if found['speech_delay_frames'] is None else int(found['speech_delay_frames'])
    if header not in (None, 0, 1) or delay not in (0, 1, 2):
        raise ValueError(f'unsupported run settings: {found}')
    return dict(header_frames=header, talker_number_words=bool(found['talker_number_words']),
                speech_delay_frames=delay), source

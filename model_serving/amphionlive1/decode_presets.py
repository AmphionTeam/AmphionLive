"""Recommended decode settings per checkpoint family, filled into the decode flags a launch leaves unset.

``--decode-preset auto`` picks ``v4.1`` for a checkpoint whose yield head has the learned null state (V4.1 on) and
``v3`` otherwise; a flag given on the command line always wins over the preset. How each preset was found, and how
to tune one for a new checkpoint: ``tuning/README.md``.
"""
from __future__ import annotations

from pathlib import Path

import torch

from amphionlive1.checkpoint import checkpoint_files, read_hf_heads

# Turn-taking timers the AmphionLive-1.0 release serves with (H20 since 2026-12-05), the default of both servers.
DEFAULT_FORCE_REPLY_AFTER = 1.6    # s of silence after the user spoke with no reply -> force the reply to start
DEFAULT_FORCE_RESULT_AFTER = 1.5   # s after a backend's final result is read with no reply -> force the reply

DECODE_KEYS = ('yield_threshold', 'yield_window', 'min_user_speech_frames', 'yield_speech_grace_frames',
               'start_pad_bias', 'bias_window')

DECODE_PRESETS = {
    # V2/V3 runs (checkpoint-4000 on): the start bias chosen on four replayed real delegation sessions.
    'v3': {'yield_threshold': 0.25, 'yield_window': 3, 'min_user_speech_frames': 0, 'start_pad_bias': -1.5,
           'bias_window': [6, 38], 'yield_speech_grace_frames': 0},
    # V4.1 checkpoint-6000, traced on 75 held-out simulated sessions and 23 LiveCode recordings: 96% of barge-ins
    # stopped within 1.6 s (0.87 s on average), 0.07 stops a minute on distractors and backchannels, 87% of
    # recorded turns answered. The 3-block speech gate is what keeps the low threshold off distractors.
    # Hold that gate for 240 ms within the same reply so a late score can still trigger a stop.
    # The AmphionLive-1.0 release checkpoints (V4.3) stop at 0.005, as the hosted service and the web client do since
    # 2026-12-04; 0.03 was V4.1 checkpoint-6000's tuning.
    'v4.1': {'yield_threshold': 0.005, 'yield_window': 3, 'min_user_speech_frames': 3, 'start_pad_bias': -1.5,
             'bias_window': [10, 38], 'yield_speech_grace_frames': 3},
}


def checkpoint_preset(ckpt) -> str:
    """``v4.1`` when the checkpoint's yield head has a null state, else ``v3``."""
    heads = Path(ckpt) / checkpoint_files(ckpt)[2]
    if heads.is_file():
        if heads.suffix == '.safetensors':
            saved = read_hf_heads(heads, metadata_only=True)
        else:
            try:
                saved = torch.load(heads, map_location='cpu', mmap=True, weights_only=True)
            except Exception:
                saved = torch.load(heads, map_location='cpu', weights_only=False)
        if (saved.get('yield_audio_config') or {}).get('null_hidden'):
            return 'v4.1'
    return 'v3'


def add_decode_preset_argument(ap) -> None:
    ap.add_argument('--decode-preset', choices=('auto',) + tuple(DECODE_PRESETS), default='auto',
                    help='recommended --yield-threshold/--yield-window/--min-user-speech-frames/'
                         '--yield-speech-grace-frames/--start-pad-bias/--bias-window for the checkpoint family (flags given explicitly win); auto: v4.1 for a '
                         'null-state yield head, else v3')


def apply_decode_preset(args) -> tuple[str, list[str]]:
    """Fill the decode flags left at None from the preset; returns (preset, keys it filled)."""
    name = checkpoint_preset(args.checkpoint) if args.decode_preset == 'auto' else args.decode_preset
    filled = []
    for key, value in DECODE_PRESETS[name].items():
        if getattr(args, key, None) is None:
            setattr(args, key, list(value) if isinstance(value, list) else value)
            filled.append(key)
    return name, filled

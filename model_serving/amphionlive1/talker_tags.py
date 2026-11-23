"""Paralinguistic tags ([Laughter], [Sigh], ...) inserted into the talker's text only, never into the Thinker's reply.

For a dots.tts post-trained with paralinguistic tokens (each tag is one added token), while the Thinker never writes
them. Every reply gets at least one: after its first word/punctuation boundary, or at its end if it has none; every
later boundary gets one more with probability ``boundary_rate``. Decisions are seeded by (reply id, position), so the
same streaming text always yields the same tagged text and tokens already sent to the talker never change.
"""
from __future__ import annotations

import random
from typing import Optional

_BOUNDARY = set('，。！？、；：,.!?;:…') | {' '}


def spec(cfg: Optional[dict]) -> Optional[dict]:
    """``talker_tags: {tokens: [...], boundary_rate: 0.15}`` from the model YAML, checked; None when unset."""
    if not cfg:
        return None
    tokens = [t for t in cfg.get('tokens', []) if isinstance(t, str) and t.startswith('[') and t.endswith(']')]
    rate = float(cfg.get('boundary_rate', 0.15))
    if not tokens or not 0.0 <= rate <= 1.0:
        raise ValueError('talker_tags needs bracketed tokens and a boundary_rate from 0 to 1')
    return {'tokens': tokens, 'boundary_rate': rate}


def insert(said: str, said_ends: Optional[list[int]], rid: int, finished: bool, tags: dict):
    """``said`` with tags inserted, its source-end map (as ``talker_text.spoken``) and the tags placed."""
    boundaries = [i + 1 for i, ch in enumerate(said) if ch in _BOUNDARY or ch.isspace()]
    chosen = [b for k, b in enumerate(boundaries)
              if k == 0 or random.Random(f'{rid}:{b}').random() < tags['boundary_rate']]
    if not chosen and finished:
        chosen = [len(said)]
    if not chosen:
        return said, said_ends, []
    end_at = (lambda i: said_ends[i - 1] if i else 0) if said_ends is not None else (lambda i: i)
    out, ends, placed, last = [], [], [], 0
    for b in chosen:
        out.append(said[last:b])
        ends.extend(said_ends[last:b] if said_ends is not None else range(last + 1, b + 1))
        tag = random.Random(f'{rid}:{b}:tag').choice(tags['tokens'])
        out.append(tag)
        ends.extend([end_at(b)] * len(tag))
        placed.append(tag)
        last = b
    out.append(said[last:])
    ends.extend(said_ends[last:] if said_ends is not None else range(last + 1, len(said) + 1))
    return ''.join(out), ends, placed

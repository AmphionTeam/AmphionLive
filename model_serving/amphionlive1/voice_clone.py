"""Voice cloning: a call's own voice sample becomes the Talker's reference recording (its speaker conditioning).

``session.start`` ``voice_sample``: base64 of 16 kHz mono PCM16 little-endian, ``MIN_SECONDS`` to ``MAX_SECONDS``
long (the web client sends at most 6 s, so that the start message stays under the account gateway's 256 KB). The
sample is written once per content (named by its hash) under the clones directory, and that path is the call's voice,
as a voices-dir file would be: the Talker caches the conditioning per path.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
from pathlib import Path

import numpy as np
import soundfile as sf

SR = 16000
MIN_SECONDS, MAX_SECONDS = 1.5, 12.0
MIN_RMS = 0.005          # quieter than this is no voice to clone (the web client's speech level is 0.02)


def save_voice_sample(sample, folder) -> Path:
    """Validate a ``voice_sample`` and return the WAV file it is saved as. ValueError says what is wrong with it."""
    if not isinstance(sample, str) or not sample:
        raise ValueError('voice_sample must be base64 PCM16 audio')
    try:
        raw = base64.b64decode(sample, validate=True)
    except (binascii.Error, ValueError) as error:
        raise ValueError('voice_sample is not valid base64') from error
    if len(raw) % 2:
        raise ValueError('voice_sample must be whole 16-bit samples')
    pcm = np.frombuffer(raw, dtype='<i2').astype(np.float32) / 32768.0
    seconds = len(pcm) / SR
    if not MIN_SECONDS <= seconds <= MAX_SECONDS:
        raise ValueError(f'the voice sample is {seconds:.1f} s; it must be {MIN_SECONDS:g} to {MAX_SECONDS:g} s of speech')
    if float(np.sqrt(np.mean(pcm ** 2))) < MIN_RMS:
        raise ValueError('the voice sample is (almost) silent')
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f'clone-{hashlib.sha256(raw).hexdigest()[:16]}.wav'
    if not path.exists():
        tmp = path.with_suffix('.tmp.wav')
        sf.write(tmp, pcm, SR, subtype='PCM_16')
        tmp.replace(path)
    return path


def is_clone(path, folder) -> bool:
    """Whether ``path`` is a saved sample in the clones directory (a voice a session may name)."""
    try:
        p, root = Path(path).resolve(), Path(folder).resolve()
    except (OSError, TypeError):
        return False
    return p.parent == root and p.name.startswith('clone-') and p.suffix == '.wav' and p.is_file()

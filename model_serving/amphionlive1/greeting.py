"""Pre-rendered connection audio, selected by the reference used for the live voice."""
from __future__ import annotations

import base64
from hashlib import sha256
import json
from pathlib import Path
import random

import numpy as np
import soundfile as sf

GREETING_DIR = Path(__file__).resolve().parents[1] / 'greetings'
SAMPLE_RATE = 48000
MAX_SECONDS = 4


def voice_folder(reference: Path) -> str:
    return reference.stem.removesuffix('_ref_16k').removesuffix('_en')


def language_directory(root: Path, language: str) -> Path:
    # Keep the original layout for English recordings, including custom directories.
    return root / 'zh' if language == 'zh' else root


def add_greeting_arguments(parser):
    parser.add_argument('--no-greeting', action='store_true',
                        help='disable the pre-rendered connection greeting')
    parser.add_argument('--greetings-dir', type=Path, default=GREETING_DIR,
                        help='directory containing the English greetings and an optional zh/ subdirectory')


def choose_greeting(root: Path, reference: Path, language: str = 'en'):
    root = language_directory(root, language)
    folder = root / voice_folder(reference)
    try:
        expected = (folder / 'reference.sha256').read_text().strip()
        if sha256(reference.read_bytes()).hexdigest() != expected:
            return None
        lines = (root / 'lines.txt').read_text().splitlines()
        index = random.randrange(len(lines))
        with sf.SoundFile(folder / f'{index + 1:02d}.flac') as clip:
            if (clip.samplerate, clip.channels) != (SAMPLE_RATE, 1) or not 0 < len(clip) <= MAX_SECONDS * SAMPLE_RATE:
                return None
            pcm = clip.read(dtype='int16')
    except (OSError, ValueError, RuntimeError):
        return None
    # Native AEC and playout work in 10 ms blocks.
    block = SAMPLE_RATE // 100
    pcm = np.pad(pcm, (0, -len(pcm) % block)).astype('<i2', copy=False)
    return lines[index], pcm


async def send_greeting(ws, args, start, reference, recorder, *, language: str):
    # The flag also advertises support for protected playback. Keep legacy clients and
    # scripted model evaluations on their existing reply-only audio stream.
    if start.get('greeting') is not True or args.no_greeting or (
            getattr(args, 'greet_first_prompt', '') and str(start.get('instructions') or '').strip()):
        return
    chosen = choose_greeting(args.greetings_dir, Path(reference), language)
    if chosen is None:
        return
    text, pcm = chosen
    event = {'type': 'session.greeting', 'text': text, 'sample_rate': SAMPLE_RATE}
    await ws.send(json.dumps(dict(event, audio=base64.b64encode(pcm.tobytes()).decode('ascii'))))
    if recorder is not None:
        recorder.event(event)
        recorder.event({'type': 'audio', 'frame': 0, 'pcm48k': pcm.astype(np.float32) / 32768})

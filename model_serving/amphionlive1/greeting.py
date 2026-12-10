"""Connection audio in the voice selected for the call."""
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
ABOUT_GREETING = {
    'en': 'Ask me anything about AmphionLive.',
    'zh': '关于 AmphionLive，有什么想知道的都可以问我。',
}


def voice_folder(reference: Path) -> str:
    return reference.stem.removesuffix('_ref_16k').removesuffix('_en')


def language_directory(root: Path, language: str) -> Path:
    # Keep the original layout for English recordings, including custom directories.
    return root / 'zh' if language == 'zh' else root


def add_greeting_arguments(parser):
    parser.add_argument('--no-greeting', action='store_true',
                        help='disable the connection greeting')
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


def render_cloned_greeting(worker, text, stepper=None, batcher=None):
    """Yield between 160 ms patches so live sessions keep getting scheduled on the shared Talker."""
    import torch
    ids = worker.model.dots.tokenizer.encode(text, add_special_tokens=False)
    turn = worker._new_turn()
    chunks = []
    try:
        for i in range(40):
            token = ids[i] if i < len(ids) else None
            args = (token, None, token is None)
            if stepper is not None:
                status, audio = stepper.run([(turn, *args)])[0]
            else:
                status = turn.step(*args)
                if turn.pending:
                    audio = batcher.run([(turn.svoc, turn.pending.pop())])[0]
                else:
                    audio = turn.chunks.pop() if turn.chunks else None
            if audio is not None and i >= len(turn.initial_silence):
                chunks.append(audio.detach().reshape(-1).float().cpu())
            if status == 'eos':
                break
            yield None
        else:
            raise ValueError('greeting did not reach EOS')
    finally:
        turn._release()
    wave = torch.cat(chunks).numpy() if chunks else np.empty(0)
    active = np.flatnonzero(np.abs(wave) >= 0.006)
    if not active.size or not np.isfinite(wave).all():
        raise ValueError('greeting produced no audible speech')
    wave = wave[max(0, active[0] - SAMPLE_RATE // 20):active[-1] + SAMPLE_RATE // 10]
    if len(wave) > MAX_SECONDS * SAMPLE_RATE:
        raise ValueError('greeting exceeds the playback limit')
    pcm = np.rint(np.clip(wave, -1, 32767 / 32768) * 32768).astype('<i2')
    yield np.pad(pcm, (0, -len(pcm) % (SAMPLE_RATE // 100)))


async def send_greeting(ws, args, start, reference, recorder, *, language: str, synthesize=None):
    # The flag also advertises support for protected playback. Keep legacy clients and
    # scripted model evaluations on their existing reply-only audio stream.
    if start.get('greeting') is not True or args.no_greeting or (
            getattr(args, 'greet_first_prompt', '') and str(start.get('instructions') or '').strip()):
        return
    cloned = start.get('voice_sample') is not None
    about_language = start.get('about_greeting')
    if about_language not in ('en', 'zh'):
        about_language = None
    text = ABOUT_GREETING.get(about_language)
    chosen = None
    if synthesize is not None and (text or cloned):
        text = text or ('你好，有什么我能帮你的吗？' if language == 'zh' else 'Hi! How can I help?')
        try:
            chosen = (text, await synthesize(text))
        except (TimeoutError, RuntimeError) as error:
            print(f'[greeting] synthesis failed: {error!r}', flush=True)
    if chosen is None and not cloned:
        chosen = choose_greeting(args.greetings_dir, Path(reference), about_language or language)
    if chosen is None:
        return
    text, pcm = chosen
    event = {'type': 'session.greeting', 'text': text, 'sample_rate': SAMPLE_RATE}
    await ws.send(json.dumps(dict(event, audio=base64.b64encode(pcm.tobytes()).decode('ascii'))))
    if recorder is not None:
        recorder.event(event)
        recorder.event({'type': 'audio', 'frame': 0, 'pcm48k': pcm.astype(np.float32) / 32768})

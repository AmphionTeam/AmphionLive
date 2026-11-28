"""speech.py with the real Silero model (skipped where silero_vad is not installed): speech, noise, silence."""
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

pytest.importorskip('silero_vad')
pytest.importorskip('onnxruntime')
from amphionlive1.speech import SpeechBlocks, listening, talking_over  # noqa: E402

VOICE = Path(__file__).resolve().parents[1] / 'voices' / 'serena_en_ref_16k.wav'


def decisions(x, packet=1280, rule=listening):
    det, out = SpeechBlocks(), []
    for i in range(0, len(x), packet):
        out += [rule(p, r) for p, r in det.push(x[i:i + packet])]
    return out


def test_speech_is_heard():
    x, sr = sf.read(VOICE, dtype='float32')
    assert sr == 16000
    x = x / max(1e-6, np.sqrt(np.mean(x ** 2))) * 0.08          # a normal speaking level
    voiced = decisions(x)
    assert sum(voiced) >= 0.6 * len(voiced)


def test_loud_noise_and_silence_are_not():
    noise = np.random.default_rng(0).normal(0, 0.05, 16000 * 6).astype(np.float32)   # energy rule: "speech" throughout
    assert sum(decisions(noise)) <= 0.05 * len(decisions(noise))
    assert not any(decisions(np.zeros(16000 * 3, np.float32)))


def test_talking_over_needs_more_level_than_listening():
    x, _ = sf.read(VOICE, dtype='float32')
    quiet = x / max(1e-6, np.sqrt(np.mean(x ** 2))) * 0.012        # a faint voice: echo-like level
    assert sum(decisions(quiet)) > sum(decisions(quiet, rule=talking_over))


def test_packet_size_does_not_change_the_blocks():
    x, _ = sf.read(VOICE, dtype='float32')
    x = x[: 16000 * 3]
    assert decisions(x, 1280) == decisions(x, 1000) == decisions(x, 2560)

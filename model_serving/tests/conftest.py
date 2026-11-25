import sys
from pathlib import Path

# Run from anywhere: the packages live in model/, beside this folder.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


import numpy as np
import pytest


class EnergySpeech:
    """Stands in for Silero in unit tests: a block is "speech" (p = 1) when its RMS reaches 0.02, so the tests keep
    describing the user's talking by its level. test_speech.py runs the real model."""

    def __init__(self):
        self.tail = np.zeros(0, np.float32)

    def push(self, pcm):
        x = np.asarray(pcm.detach().cpu().numpy() if hasattr(pcm, 'detach') else pcm, dtype=np.float32).reshape(-1)
        audio = np.concatenate([self.tail, x])
        whole = len(audio) // 1280 * 1280
        out = []
        for start in range(0, whole, 1280):
            rms = float(np.sqrt(np.mean(audio[start:start + 1280] ** 2)))
            out.append((1.0 if rms >= 0.02 else 0.0, rms))
        self.tail = audio[whole:]
        return out


@pytest.fixture(autouse=True)
def energy_speech(monkeypatch, request):
    if request.module.__name__.endswith('test_speech'):
        return
    import amphionlive1.engine, amphionlive1.idle, amphionlive1.tool_hold
    for module in (amphionlive1.engine, amphionlive1.idle, amphionlive1.tool_hold):
        monkeypatch.setattr(module, 'SpeechBlocks', EnergySpeech)

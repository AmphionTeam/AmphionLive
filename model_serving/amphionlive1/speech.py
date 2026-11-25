"""Whether the user is talking, per 80 ms microphone block: Silero VAD with an energy floor.

Replaces the energy-only (block RMS >= 0.02) and WebRTC-VAD decisions (vad_bench, 2026-11-25: 70 min of labelled
scenes). WebRTC VAD marked 80-97% of non-speech as speech in every condition (~14 false 0.4 s triggers a minute even in a
quiet room); energy alone fired on any steady noise (10 dB SNR: 9 triggers a minute) and missed a quiet speaker (37%
recall); Silero held noise to <= 0.3 a minute and heard 94% of a quiet speaker, but also hears other voices, the
assistant's own echo included. So two thresholds over Silero:

- ``listening``: Silero p >= 0.5 and RMS >= 0.01, for decisions made while the model listens (idle pause and wake,
  forced reply, holding backend events while the user talks, "has the user spoken").
- ``talking_over``: Silero p >= 0.5 and RMS >= 0.02, while a reply plays and its echo is in the microphone (talk-over,
  barge-in replay): as loud as the old energy rule, so echo stays out, and robust to noise as well.

Silero runs as ONNX on one CPU thread (0.2 ms per 32 ms window); the model loads once per process and each detector
keeps its own streaming state.
"""
from __future__ import annotations

import copy
import threading

import numpy as np

SR = 16000
BLOCK = 1280          # one 80 ms model frame
WINDOW = 512          # Silero's window at 16 kHz (32 ms)
SPEECH_P = 0.5
LISTENING_RMS = 0.01
TALKING_OVER_RMS = 0.02

_model = None
_lock = threading.Lock()


def _base_model():
    global _model
    with _lock:
        if _model is None:
            from silero_vad import load_silero_vad
            _model = load_silero_vad(onnx=True)
    return _model


class SpeechBlocks:
    """Streaming Silero over 16 kHz float audio: ``push`` returns (speech probability, RMS) for every 80 ms block it
    completes. A block's probability is the highest of the Silero windows that end inside it."""

    def __init__(self):
        self.model = copy.copy(_base_model())       # shares the ONNX session, not the recurrent state
        self.model.reset_states()
        self.tail = np.zeros(0, np.float32)          # samples not yet in a whole block
        self.window = np.zeros(0, np.float32)        # samples not yet in a whole Silero window
        self.pending = 0.0                           # highest window probability since the last block ended

    def push(self, pcm) -> list[tuple[float, float]]:
        import torch
        x = np.asarray(pcm.detach().cpu().numpy() if hasattr(pcm, 'detach') else pcm, dtype=np.float32).reshape(-1)
        out = []
        audio = np.concatenate([self.tail, x])
        whole = len(audio) // BLOCK * BLOCK
        for start in range(0, whole, BLOCK):
            block = audio[start:start + BLOCK]
            self.window = np.concatenate([self.window, block])
            p = self.pending
            while len(self.window) >= WINDOW:
                p = max(p, float(self.model(torch.from_numpy(self.window[:WINDOW].copy()), SR)))
                self.window = self.window[WINDOW:]
            self.pending = 0.0
            out.append((p, float(np.sqrt(np.mean(block ** 2)))))
        self.tail = audio[whole:]
        return out


def listening(prob: float, rms: float) -> bool:
    """The user talking, judged while the model listens."""
    return prob >= SPEECH_P and rms >= LISTENING_RMS


def talking_over(prob: float, rms: float) -> bool:
    """The user talking over a reply that is playing (its echo is in the microphone)."""
    return prob >= SPEECH_P and rms >= TALKING_OVER_RMS

"""Exercise the real streaming VAD without loading the speech encoder or opening audio devices."""

import sys
from pathlib import Path
from unittest.mock import Mock

import numpy as np
import soundfile as sf

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.native_prompts import speech
from amphionlive_mlx.perception import MLXPerceptionStage
from amphionlive_mlx.spec import FRAME_SAMPLES, INPUT_SAMPLE_RATE_HZ


def test_silero_follows_input_blocks_and_isolates_calls():
    stage = object.__new__(MLXPerceptionStage)
    stage.silence_prime, stage.user_frame_lag, stage.encoder = None, 1, Mock()
    stage._has_ready_chunk = lambda session: False
    a, b = stage.new_session(), stage.new_session()
    raw, rate = sf.read(MAC_DIR.parent / "model_serving/voices/serena_en_ref_16k.wav", dtype="float32")
    assert rate == INPUT_SAMPLE_RATE_HZ
    samples = 6 * rate
    voice = raw[:samples] * (0.08 / np.sqrt(np.mean(raw**2)))
    noise = np.random.default_rng(0).normal(0, 0.05, samples).astype(np.float32)
    reference = speech.SpeechBlocks().push(voice)
    heard = []
    for i, (p, rms) in enumerate(reference):
        chunk = slice(i * FRAME_SAMPLES, (i + 1) * FRAME_SAMPLES)
        actual = stage.step_block(a, voice[chunk])
        other = stage.step_block(b, noise[chunk])
        assert (actual.speech_probability, actual.block_rms) == (p, rms)
        assert actual.is_listening_speech == speech.listening(p, rms)
        assert actual.is_talking_over_speech == speech.talking_over(p, rms)
        assert other.block_rms > speech.TALKING_OVER_RMS
        assert not other.is_listening_speech and not other.is_talking_over_speech
        heard.append(actual.is_listening_speech)
    assert len(heard) == 75 and sum(heard) > 0.6 * len(heard)

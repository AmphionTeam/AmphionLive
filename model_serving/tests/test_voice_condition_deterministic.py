"""The voice (g_cond) a reference recording gives is the same every time, and the dots yield row loads the same.

dots pads a reference to whole patches and, over 10 s, its speaker encoder crops a random 10 s window. The fake dots
below reproduces that (pad, then ``random.randint`` crop, as ``SpeakerXVectorFeatures._crop_audio``) with a
position-sensitive embedding, so a random crop shows up as a different g_cond."""
import random
import sys
import types

import pytest
import torch

from amphionlive1 import model as dx
from amphionlive1 import talker as T

SR48 = 48000
PATCH = 4 * 1920          # dots-ts004: patch_size 4, vocoder hop 1920 (2*2*2*4*6*10): 160 ms
MAX = 10 * SR48


class FakeXVector:
    sample_rate, max_audio_seconds = SR48, 10.0

    def __init__(self):
        self.heard = []
        self.proj = torch.randn(64, 8, generator=torch.Generator().manual_seed(0))

    def __call__(self, audio):                      # [1, n], as dots calls it
        n = audio.shape[-1]
        limit = round(self.sample_rate * self.max_audio_seconds)
        length = min(n, limit)
        start = random.randint(0, n - length) if n > length else 0
        heard = audio[0, start:start + length]
        self.heard.append(heard.clone())
        chunks = heard[: length // 64 * 64].reshape(64, -1).pow(2).mean(1)
        return (chunks @ self.proj)[None]


class FakeDots:
    def __init__(self):
        self.config = types.SimpleNamespace(patch_size=4)
        self.hop_size = 1920
        self.xvector_extractor = FakeXVector()

    def _prepare_prompt_conditioning(self, prompt_audio, *, use_prompt_prefill):
        assert not use_prompt_prefill
        pad = -prompt_audio.shape[-1] % PATCH          # dots pads the reference to whole patches first
        audio = torch.nn.functional.pad(prompt_audio[None], (0, pad))
        return types.SimpleNamespace(g_cond=self.xvector_extractor(audio) * 1.5)


@pytest.fixture
def dots(monkeypatch):
    """voice_condition with the fake dots; 16 -> 48 kHz by repeating samples (dots' resampler is not needed here)."""
    audio = types.ModuleType('dots_tts.utils.audio')
    audio.high_quality_resample = lambda x, orig_sr, target_sr: x.repeat_interleave(target_sr // orig_sr, -1)
    monkeypatch.setitem(sys.modules, 'dots_tts.utils.audio', audio)
    monkeypatch.setattr(dx, 'dots_on_path', lambda: None)
    return FakeDots()


def reference(seconds, seed=1):
    """Speech-like 16 kHz noise whose loudness changes over time, so different windows give different voices."""
    g = torch.Generator().manual_seed(seed)
    n = int(seconds * 16000)
    envelope = 0.2 + 0.8 * torch.rand(n // 1600 + 1, generator=g).repeat_interleave(1600)[:n]
    return torch.randn(n, generator=g) * envelope


def condition(dots, wave, rng_seed):
    random.seed(rng_seed)                           # dots' crop draws from Python's random
    return T.voice_condition(types.SimpleNamespace(dots=dots), wave, 'cpu')


def test_the_fake_crops_at_random_like_dots(dots):
    """Without the fix (the whole 12.5 s handed to dots), two computations differ: the fake shows the bug."""
    ref48 = reference(12.5).repeat_interleave(3)
    random.seed(1)
    a = dots._prepare_prompt_conditioning(ref48, use_prompt_prefill=False).g_cond
    random.seed(2)
    b = dots._prepare_prompt_conditioning(ref48, use_prompt_prefill=False).g_cond
    assert not torch.equal(a, b)


@pytest.mark.parametrize('seconds', [10.5, 12.0, 12.5, 30.0])
def test_long_reference_gives_the_same_voice_every_time(dots, seconds):
    wave = reference(seconds)
    first, second = condition(dots, wave, 1), condition(dots, wave, 2)
    assert torch.equal(first, second)
    heard = dots.xvector_extractor.heard
    assert torch.equal(heard[0], heard[1])
    # Whole patches, at most 10 s: dots pads nothing and crops nothing. Centred in the reference.
    n48 = len(wave) * 3
    length = MAX // PATCH * PATCH
    assert len(heard[0]) == length
    start = (n48 - length) // 2
    assert torch.equal(heard[0], wave.repeat_interleave(3)[start:start + length])


@pytest.mark.parametrize('seconds', [1.5, 6.0, 7.0, 9.9])
def test_short_reference_is_heard_as_before(dots, seconds):
    """A reference dots does not crop (<= 62 patches, 9.92 s) reaches dots untouched: the same g_cond as before."""
    wave = reference(seconds)
    ref48 = wave.repeat_interleave(3)
    random.seed(3)
    before = dots._prepare_prompt_conditioning(ref48, use_prompt_prefill=False).g_cond     # the old voice_condition
    after = condition(dots, wave, 4)
    assert torch.equal(before, after)
    assert torch.equal(dots.xvector_extractor.heard[0], dots.xvector_extractor.heard[1])


def test_speaker_window_edges():
    length = MAX // PATCH * PATCH
    fits = torch.arange(length, dtype=torch.float32)
    assert T.speaker_window(fits, MAX, PATCH) is fits                  # exactly 62 patches: untouched
    # 10.0 s pads to 63 patches (> 10 s) and dots would crop it at random: the centred 62 patches instead.
    ten = torch.arange(MAX, dtype=torch.float32)
    out = T.speaker_window(ten, MAX, PATCH)
    assert len(out) == length and int(out[0]) == (MAX - length) // 2
    assert T.speaker_window(ten, 0, PATCH) is ten                      # dots set not to crop: untouched


def test_yield_row_is_the_same_at_every_load():
    from transformers import Qwen2Config, Qwen2ForCausalLM
    rows = []
    for seed in (1, 2):
        torch.manual_seed(0)                                           # the same released weights each time
        llm = Qwen2ForCausalLM(Qwen2Config(vocab_size=32, hidden_size=16, intermediate_size=32, num_hidden_layers=1,
                                           num_attention_heads=2, num_key_value_heads=1, tie_word_embeddings=True))
        old = llm.get_input_embeddings().weight.detach().clone()
        torch.manual_seed(seed)                                        # a different RNG state at each load
        state = torch.random.get_rng_state()
        dx.grow_embeddings(llm, 33)
        assert torch.equal(torch.random.get_rng_state(), state)        # the torch RNG is left as it was
        weight = llm.get_input_embeddings().weight.detach()
        assert weight.shape[0] == 33 and torch.equal(weight[:32], old)
        assert torch.allclose(weight[32], old.mean(0))
        assert llm.get_output_embeddings().weight.shape[0] == 33
        rows.append(weight[32].clone())
    assert torch.equal(rows[0], rows[1])

"""Check the streamed heads against full-window inference with learned biases."""

import sys
from pathlib import Path

import mlx.core as mx
import numpy as np
import pytest

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.thinker import CausalAudioYieldHeadMLX, UserChannelFusionMLX


def _full(layers, x):
    for layer in layers:
        layer.relative_bias = mx.random.normal(layer.relative_bias.shape)
        x = layer(x)
    return x


@pytest.mark.parametrize("window,history,count", [
    (1, 0, 1), (4, 1, 2), (10, 9, 3), (37, 36, 1), (37, 36, 8),
])
def test_banded_suffix_matches_full_heads(window, history, count):
    fusion = UserChannelFusionMLX(32, dim=16, num_heads=2, window_frames=window)
    fusion.window_pad = mx.random.normal((16,))
    projected = mx.random.normal((2, history + count, 16))
    pad = mx.broadcast_to(fusion.window_pad, (2, window - 1, 16))
    expected = _full(fusion.window_transformer, mx.concatenate([pad, projected], axis=1))
    actual = fusion.run_window(projected, history_len=history)
    np.testing.assert_allclose(np.asarray(actual), np.asarray(expected[:, -count:]), atol=2e-5)

    head = CausalAudioYieldHeadMLX(32, 8, dim=16, num_heads=2, window_frames=window)
    past = projected[:, :history]
    frames = mx.random.normal((2, count, 8))
    seq = mx.concatenate([past, head.audio_proj[1](head.audio_proj[0](frames))], axis=1)
    expected = _full(head.layers, seq)
    actual, saved = head.encode_audio(frames, past, extra_history=count - 1)
    np.testing.assert_allclose(np.asarray(actual), np.asarray(expected[:, -count:]), atol=2e-5)
    keep = window - 1 + count - 1
    np.testing.assert_array_equal(np.asarray(saved), np.asarray(seq[:, -keep:] if keep else seq[:, :0]))

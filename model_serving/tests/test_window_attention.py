"""Gradient-aware query chunking in the shared duplex window layer."""
import pytest
import torch
import torch.nn.functional as F

from amphionlive1.model import _WindowLayer


@pytest.mark.parametrize(
    ("is_training", "record_gradients", "chunk_size", "windows"),
    [
        (False, False, None, [(260, 260)]),
        (True, False, None, [(256, 256), (4, 7)]),
        (False, True, None, [(256, 256), (4, 7)]),
        (False, False, 128, [(128, 128), (128, 131), (4, 7)]),
    ],
)
def test_window_path_preserves_lookback_at_chunk_boundaries(
    monkeypatch, is_training, record_gradients, chunk_size, windows,
):
    layer = _WindowLayer(8, num_heads=2, ffn_dim=16, lookback=3).train(is_training)
    attention = F.scaled_dot_product_attention
    calls = []

    def record_window(query, key, value, **kwargs):
        calls.append((query.shape[-2], key.shape[-2]))
        return attention(query, key, value, **kwargs)

    monkeypatch.setattr(F, "scaled_dot_product_attention", record_window)
    with torch.set_grad_enabled(record_gradients):
        layer(torch.zeros(1, 260, 8), query_chunk_size=chunk_size)
    assert calls == windows


def test_chunked_window_keeps_outputs_and_relative_bias_gradients():
    torch.manual_seed(0)
    layer = _WindowLayer(8, num_heads=2, ffn_dim=16, lookback=3).eval()
    inputs = torch.randn(1, 13, 8)
    with torch.no_grad():
        inference = layer(inputs)
    chunked = layer(inputs, query_chunk_size=4)
    torch.testing.assert_close(chunked, inference)
    gradient, = torch.autograd.grad(chunked.square().mean(), layer.relative_bias)
    assert torch.isfinite(gradient).all()
    assert torch.count_nonzero(gradient) > 0

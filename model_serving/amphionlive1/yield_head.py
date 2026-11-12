"""V4 yield readout with a causal path from frozen encoder audio, outside text fusion."""
from __future__ import annotations

import torch
from torch import nn


class CausalAudioYieldHead(nn.Module):
    """Audio-window Transformer + current Thinker state -> residual yield logit.

    Only physical audio frames enter this window; prompts and zero-time text do not.
    History stores projected *input* rows, so full-session, chunked and one-frame
    evaluation have the same receptive field. No future audio or text is read.
    The zero output projection preserves the legacy yield logit at initialization.
    """
    def __init__(self, hidden_size: int, audio_dim: int, *, dim: int = 256,
                 window_frames: int = 38, num_layers: int = 2, num_heads: int = 4,
                 ffn_mult: int = 4, window_layer=None):
        super().__init__()
        values = (hidden_size, audio_dim, dim, window_frames, num_layers, num_heads, ffn_mult)
        if any(isinstance(v, bool) or not isinstance(v, int) or v < 1 for v in values):
            raise ValueError('yield audio dimensions, window and layer counts must be positive integers')
        if dim % num_heads:
            raise ValueError('yield audio dim must be divisible by num_heads')
        self.config = dict(audio_dim=audio_dim, dim=dim, window_frames=window_frames,
                           num_layers=num_layers, num_heads=num_heads, ffn_mult=ffn_mult)
        self.window_frames = window_frames
        self.audio_proj = nn.Sequential(nn.LayerNorm(audio_dim), nn.Linear(audio_dim, dim))
        self.thinker_proj = nn.Sequential(nn.LayerNorm(hidden_size), nn.Linear(hidden_size, dim))
        total = window_frames - 1
        self.lookbacks = [total // num_layers + int(i < total % num_layers) for i in range(num_layers)]
        self.banded = window_layer is not None
        if self.banded:
            self.layers = nn.ModuleList([window_layer(dim, num_heads, ffn_mult * dim, lookback)
                                         for lookback in self.lookbacks])
        else:
            self.layers = nn.ModuleList([
                nn.TransformerEncoderLayer(dim, num_heads, ffn_mult * dim, dropout=0.,
                                           activation='gelu', batch_first=True, norm_first=True)
                for _ in self.lookbacks])
        self.readout = nn.Sequential(nn.LayerNorm(2 * dim), nn.Linear(2 * dim, dim),
                                     nn.GELU(), nn.Linear(dim, 1))
        nn.init.zeros_(self.readout[-1].weight)
        nn.init.zeros_(self.readout[-1].bias)

    def forward(self, hidden: torch.Tensor, audio: torch.Tensor,
                history: torch.Tensor | None = None):
        if hidden.ndim != 3 or audio.ndim != 3 or hidden.shape[:2] != audio.shape[:2]:
            raise ValueError('yield head expects aligned hidden/audio [B, T, D] on physical frames')
        if hidden.shape[1] == 0:
            raise ValueError('yield head needs at least one physical frame')
        z = self.audio_proj(audio.to(self.audio_proj[1].weight.dtype))
        if history is not None:
            if history.ndim != 3 or history.shape[0] != z.shape[0] or history.shape[2] != z.shape[2]:
                raise ValueError('invalid yield audio history shape')
            z_all = torch.cat([history.to(z), z], dim=1)
        else:
            z_all = z
        x = z_all
        if self.banded:
            for layer in self.layers:
                x = layer(x)
        else:
            index = torch.arange(x.shape[1], device=x.device)
            distance = index[:, None] - index[None, :]
            for layer, lookback in zip(self.layers, self.lookbacks):
                x = layer(x, src_mask=(distance < 0) | (distance > lookback))
        audio_context = x[:, -hidden.shape[1]:]
        thinker_context = self.thinker_proj(hidden.to(self.thinker_proj[1].weight.dtype))
        residual = self.readout(torch.cat([thinker_context, audio_context], dim=-1)).squeeze(-1)
        keep = self.window_frames - 1
        new_history = z_all[:, -keep:] if keep else z_all[:, :0]
        return residual, new_history


def yield_logits(model, hidden: torch.Tensor, audio: torch.Tensor | None = None, *,
                 audio_history: torch.Tensor | None = None, return_history: bool = False):
    """Legacy yield logit plus the optional V4 residual; all callers use this readout."""
    logits = model.control_head(hidden.to(model.control_head.weight.dtype))[..., 0]
    head = getattr(model, 'audio_yield_head', None)
    history = None
    if head is not None:
        if audio is None:
            raise ValueError('V4 direct-audio yield head requires current encoder features')
        if hidden.ndim not in (1, 2, 3) or audio.ndim != hidden.ndim:
            raise ValueError('yield hidden/audio must have matching ranks 1, 2 or 3')
        squeeze = 3 - hidden.ndim
        h, a = hidden, audio
        for _ in range(squeeze):
            h, a = h.unsqueeze(0), a.unsqueeze(0)
        delta, history = head(h, a, audio_history)
        for _ in range(squeeze):
            delta = delta.squeeze(0)
        logits = logits.float() + delta.float()
    return (logits, history) if return_history else logits


def audio_yield_is_banded(state: dict) -> bool:
    """Distinguish checkpoint families by their first attention layer's saved parameters."""
    weights = state.get('audio_yield_head')
    if weights is None:
        return False
    banded = 'layers.0.relative_bias' in weights
    legacy = 'layers.0.self_attn.in_proj_weight' in weights
    if banded == legacy:
        raise ValueError('unrecognized V4 audio yield attention weights')
    return banded


def validate_audio_yield_checkpoint(model, state: dict):
    """Reject missing/misconfigured V4 weights rather than silently using a fresh head."""
    head = getattr(model, 'audio_yield_head', None)
    saved = state.get('yield_audio_config')
    weights = state.get('audio_yield_head')
    if head is None:
        if saved is not None or weights is not None:
            raise ValueError('checkpoint has a V4 audio yield head; enable matching yield_audio_head config')
    elif saved != head.config or weights is None:
        raise ValueError('V4 audio yield checkpoint/config mismatch or missing weights')
    elif head.banded != audio_yield_is_banded(state):
        raise ValueError('V4 audio yield attention layout changed; restart with the new checkpoint')

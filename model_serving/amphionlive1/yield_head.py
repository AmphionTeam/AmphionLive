"""V4 yield readout with a causal path from frozen encoder audio, outside text fusion."""
from __future__ import annotations

import math

import torch
from torch import nn


class CausalAudioYieldHead(nn.Module):
    """Audio-window Transformer + current Thinker state -> residual yield logit.

    Only physical audio frames enter this window; prompts and zero-time text do not.
    History stores projected *input* rows, so full-session, chunked and one-frame
    evaluation have the same receptive field. No future audio or text is read.
    The zero output projection preserves the legacy yield logit at initialization.
    ``null_hidden`` (V4.1 on) adds the learned stand-in for the Thinker state that training reads on dropped frames
    (``yield_logits(..., drop=)``); serving reads it on text-writing frames, where the Thinker state hides
    interruptions the audio window carries.
    """
    def __init__(self, hidden_size: int, audio_dim: int, *, dim: int = 256,
                 window_frames: int = 38, num_layers: int = 2, num_heads: int = 4,
                 ffn_mult: int = 4, window_layer=None, null_hidden: bool = False):
        super().__init__()
        values = (hidden_size, audio_dim, dim, window_frames, num_layers, num_heads, ffn_mult)
        if any(isinstance(v, bool) or not isinstance(v, int) or v < 1 for v in values):
            raise ValueError('yield audio dimensions, window and layer counts must be positive integers')
        if dim % num_heads:
            raise ValueError('yield audio dim must be divisible by num_heads')
        self.config = dict(audio_dim=audio_dim, dim=dim, window_frames=window_frames,
                           num_layers=num_layers, num_heads=num_heads, ffn_mult=ffn_mult)
        # The config key exists only when enabled, so checkpoints without it validate unchanged.
        self.null_hidden = nn.Parameter(torch.zeros(hidden_size)) if null_hidden else None
        if null_hidden:
            self.config['null_hidden'] = True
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
                 audio_history: torch.Tensor | None = None, return_history: bool = False,
                 drop: torch.Tensor | None = None):
    """Legacy yield logit plus the optional V4 residual; all callers use this readout.

    ``drop`` (bool, ``hidden``'s leading shape) reads the head's null state in place of the Thinker state on those
    rows, for both the legacy logit and the residual, as training's ``yield_hidden_drop`` does."""
    head = getattr(model, 'audio_yield_head', None)
    if drop is not None:
        if head is None or head.null_hidden is None:
            raise ValueError('dropping the Thinker state needs a V4 yield head with null_hidden')
        hidden = torch.where(drop.to(hidden.device)[..., None], head.null_hidden.to(hidden.dtype), hidden)
    logits = model.control_head(hidden.to(model.control_head.weight.dtype))[..., 0]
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


YIELD_READOUTS = ('real', 'null', 'either')


def null_logit_penalty(value) -> float:
    penalty = float(value)
    if not math.isfinite(penalty) or penalty < 0:
        raise ValueError('yield_null_logit_penalty must be finite and nonnegative')
    return penalty


def default_yield_readout(model) -> str:
    """``null`` for a checkpoint whose yield head has the learned null state (V4.1 on, every AmphionLive-1.0 release),
    ``real`` otherwise. The design: on frames where the model writes text, the Thinker state is busy with the reply
    and hides interruptions the audio window carries, so the head reads its null state there, the state training
    reads on dropped frames; on every other frame it reads the real Thinker state.

    Measured on the release 9B fine-tune, FDB v1.5, null vs real: interruptions handled 183/191 vs 187/197,
    backchannel false yields 2/98 vs 3/97, stop while writing text 1.08 vs 1.14 s. A barge-in typed while the model
    writes text carries no user audio, so the null state does not see it; ``either`` (the larger of the two
    probabilities) keeps both. See tuning/README.md for the scoring definitions."""
    head = getattr(model, 'audio_yield_head', None)
    return 'null' if head is not None and getattr(head, 'null_hidden', None) is not None else 'real'


def readout_yield_logits(model, hidden: torch.Tensor, audio: torch.Tensor, *, audio_history=None,
                         text: torch.Tensor, readout: str = 'real', null_penalty: float = 0.0):
    """The serving yield logit under ``readout`` on text-writing frames (``text``, bool, the logit's shape):
    ``real`` reads the Thinker state everywhere; ``null`` reads the head's null state on text frames; ``either``
    takes the larger of the two there. The Thinker state hides interruptions on text frames and the null state hides
    typed barge-ins (no user audio), so ``either`` keeps both. Other frames always read the real state.
    Returns (logits, new audio history, real logits, null logits or None)."""
    if readout not in YIELD_READOUTS:
        raise ValueError(f'yield readout must be one of {YIELD_READOUTS}, got {readout!r}')
    real, history = yield_logits(model, hidden, audio, audio_history=audio_history, return_history=True)
    if readout == 'real' or not bool(text.any()):
        return real, history, real, None
    null = yield_logits(model, hidden, audio, audio_history=audio_history, drop=text.reshape(real.shape))
    # Calibrate the auxiliary branch in log-odds space; the native real score
    # stays a lower bound, including on mixed batches of open and closed slots.
    selected = null if readout == 'null' else torch.maximum(real.float(), null.float() - null_penalty)
    return selected, history, real, null

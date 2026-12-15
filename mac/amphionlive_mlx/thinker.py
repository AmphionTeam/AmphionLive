"""Pure-MLX Stage 1 Thinker: Qwen3 (4-bit/8-bit/bf16 via mlx-lm) + DuplexHeads + 80ms FSM.

Implements exact AmphionLive-1.0 V4.3:
- AudioProjector (LayerNorm -> Linear -> GELU -> Linear)
- UserChannelFusion (window=37, 2-layer BandedWindowLayer, residual_scale, open_user_scale)
- CausalAudioYieldHead (window=37, 4-layer BandedWindowLayer, h_t / h_null readout, yield_window=3)
- Streaming 80 ms frame state machine with KV cache, barge-in yield & replay, and <tool_call> bursts.
"""

from __future__ import annotations

import logging
import math
import re
import time
from collections import deque
from collections.abc import Callable, Mapping, Sequence
from copy import copy
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

import mlx.core as mx
import mlx.nn as nn
import mlx_lm.utils as _mlx_lm_utils
from mlx_lm import load as mlx_lm_load
from mlx_lm.models.cache import ArraysCache, KVCache, make_prompt_cache

# Register Qwen3.5 text-only HF model_type -> mlx-lm's native hybrid GatedDeltaNet + Full Attn qwen3_5 model
_mlx_lm_utils.MODEL_REMAPPING.setdefault("qwen3_5_text", "qwen3_5")

from .native_prompts import INVALID_TOOL_RESULT, speech
from .spec import (
    FRAME_DURATION_MS,
    AmphionLiveSpec,
    DecodePresetSpec,
    PromptLanguage,
    SessionMode,
    SessionPromptLayout,
    YieldAudioSpec,
    YieldReadoutMode,
)

logger = logging.getLogger(__name__)

CONTROL_SLOTS = 5
YIELD_CONTROL_SLOT = 0
OPEN_USER_NORM_EPS = 1e-6
DEFAULT_FUSION_LAYERS = 2
DEFAULT_FUSION_HEADS = 8
DEFAULT_FUSION_FFN_MULT = 4

DEFAULT_MAX_TOOL_TOKENS = 512
DEFAULT_VOICE_RMS_THRESHOLD = 0.02
DEFAULT_REPLAY_MAX_FRAMES = 25
# The release turn-taking timers (model_serving decode_presets.DEFAULT_FORCE_REPLY_AFTER / _RESULT_AFTER).
DEFAULT_FORCE_REPLY_AFTER_S = 1.6
DEFAULT_FORCE_RESULT_AFTER_S = 1.5
RECENT_USER_HISTORY_FRAMES = 64
BARGE_IN_QUIET_TOLERANCE_FRAMES = 3
USER_RUN_QUIET_TOLERANCE_FRAMES = 1
FRAME_DURATION_SECONDS = FRAME_DURATION_MS / 1000.0
FRAME_ROUNDING_EPSILON = 1e-9

FUNCTION_ENVELOPE_PATTERN = re.compile(r"<function=([^>]+)>(.*?)</function>", re.S)
PARAMETER_PATTERN = re.compile(r"<parameter=([^>]+)>(.*?)</parameter>", re.S)
IDENTIFIER_PATTERN = re.compile(r"[^\s<>]+")

ReplyDoneReason = Literal["eos", "yield", "next_reply", "session_end", "tool_rejected"]


def distribute_lookback_frames(total_lookback_frames: int, num_layers: int) -> list[int]:
    if total_lookback_frames < 0 or num_layers < 1:
        raise ValueError("total_lookback_frames >= 0 and num_layers >= 1 required")
    return [
        total_lookback_frames // num_layers + int(i < total_lookback_frames % num_layers)
        for i in range(num_layers)
    ]


def seconds_to_frame_count(duration_seconds: float) -> int:
    if duration_seconds <= 0.0:
        return 0
    return math.ceil(float(duration_seconds) / FRAME_DURATION_SECONDS - FRAME_ROUNDING_EPSILON)


@dataclass(frozen=True)
class RejectedToolCall:
    reason: str
    tokens: int

    def event(self, frame: int) -> dict[str, Any]:
        return {"type": "tool_call.rejected", "frame": frame, "reason": self.reason, "tokens": self.tokens}


@dataclass(frozen=True, kw_only=True)
class ParsedToolCall:
    name: str
    arguments: dict[str, str]
    text: str
    delegate_mode: str | None = None

    def to_payload_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "name": self.name,
            "arguments": dict(self.arguments),
            "text": self.text,
        }
        if self.delegate_mode is not None:
            payload["delegate_mode"] = self.delegate_mode
        return payload


def checked_tool_call(call_text: str, *, delegate_mode: str | None = None) -> ParsedToolCall:
    open_tag, close_tag = "<tool_call>", "</tool_call>"
    if not call_text.startswith(open_tag) or not call_text.endswith(close_tag):
        raise ValueError("Invalid generated tool call: incomplete envelope")
    body = call_text[len(open_tag) : -len(close_tag)].strip()
    m = FUNCTION_ENVELOPE_PATTERN.fullmatch(body)
    if m is None or IDENTIFIER_PATTERN.fullmatch(m.group(1).strip()) is None:
        raise ValueError("Invalid generated tool call: malformed function")
    args: dict[str, str] = {}
    prev_end = 0
    payload = m.group(2)
    for pm in PARAMETER_PATTERN.finditer(payload):
        if payload[prev_end : pm.start()].strip():
            raise ValueError("Invalid generated tool call: malformed parameters")
        pname = pm.group(1).strip()
        if IDENTIFIER_PATTERN.fullmatch(pname) is None or pname in args:
            raise ValueError("Invalid generated tool call: malformed or duplicate parameter")
        args[pname] = pm.group(2)
        prev_end = pm.end()
    if payload[prev_end:].strip():
        raise ValueError("Invalid generated tool call: malformed parameters")
    fname = m.group(1).strip()
    return ParsedToolCall(
        name=fname,
        arguments=args,
        text=call_text,
        delegate_mode=delegate_mode if fname == "delegate" else None,
    )


class AudioProjectorMLX(nn.Module):
    """LayerNorm + 2-layer exact-GELU MLP from encoder frames (1024) to Thinker hidden_size."""

    def __init__(self, input_dim: int, hidden_size: int) -> None:
        super().__init__()
        self.norm = nn.LayerNorm(input_dim)
        self.fc1 = nn.Linear(input_dim, hidden_size)
        self.fc2 = nn.Linear(hidden_size, hidden_size)

    def __call__(self, encoder_frames: mx.array) -> mx.array:
        return self.fc2(nn.gelu(self.fc1(self.norm(encoder_frames))))


class BandedWindowLayerMLX(nn.Module):
    """Pre-norm exact-GELU transformer layer with causal banded relative attention bias."""

    def __init__(
        self,
        model_dim: int,
        num_heads: int,
        ffn_dim: int,
        lookback_frames: int,
    ) -> None:
        super().__init__()
        if model_dim % num_heads != 0:
            raise ValueError("model_dim must be divisible by num_heads")
        self.num_heads = num_heads
        self.head_dim = model_dim // num_heads
        self.scale = self.head_dim**-0.5
        self.lookback = lookback_frames

        self.norm1 = nn.LayerNorm(model_dim)
        self.qkv = nn.Linear(model_dim, 3 * model_dim)
        self.out_proj = nn.Linear(model_dim, model_dim)
        self.norm2 = nn.LayerNorm(model_dim)
        self.linear1 = nn.Linear(model_dim, ffn_dim)
        self.linear2 = nn.Linear(ffn_dim, model_dim)
        self.relative_bias = mx.zeros((num_heads, lookback_frames + 1))

    @staticmethod
    def run_suffix(layers: Sequence[BandedWindowLayerMLX], x: mx.array, count: int) -> mx.array:
        """Keep just the outputs that can reach the final `count` positions."""
        if count <= 0:
            return x[:, :0, :]
        remaining = sum(layer.lookback for layer in layers)
        for layer in layers:
            remaining -= layer.lookback
            # Later layers can only look back this far from the first requested frame.
            start = max(0, x.shape[1] - count - remaining)
            x = layer(x, output_start=start)
        return x

    def __call__(self, x: mx.array, *, output_start: int = 0) -> mx.array:
        b, t, d = x.shape
        qkv = self.qkv(self.norm1(x)).reshape(b, t, 3, self.num_heads, self.head_dim)
        q = qkv[:, output_start:, 0].transpose(0, 2, 1, 3)
        k = qkv[:, :, 1].transpose(0, 2, 1, 3)
        v = qkv[:, :, 2].transpose(0, 2, 1, 3)

        pos = mx.arange(t)
        dist = pos[output_start:, None] - pos[None, :]  # [queries, keys]
        clamped = mx.clip(dist, 0, self.lookback)
        bias = self.relative_bias[:, clamped]
        invalid = (dist < 0) | (dist > self.lookback)
        bias = mx.where(invalid[None, :, :], mx.array(-1e9, dtype=bias.dtype), bias)

        attn_out = mx.fast.scaled_dot_product_attention(
            q, k, v, scale=self.scale, mask=bias[None, :, :, :].astype(q.dtype)
        )
        attn_out = attn_out.transpose(0, 2, 1, 3).reshape(b, t - output_start, d)
        x = x[:, output_start:] + self.out_proj(attn_out)
        return x + self.linear2(nn.gelu(self.linear1(self.norm2(x))))


class UserChannelFusionMLX(nn.Module):
    """Causal window fusion mixing assistant carrier embeddings with user audio frames."""

    def __init__(
        self,
        hidden_size: int,
        *,
        dim: int = 1024,
        window_frames: int = 37,
        num_layers: int = DEFAULT_FUSION_LAYERS,
        num_heads: int = DEFAULT_FUSION_HEADS,
        ffn_mult: int = DEFAULT_FUSION_FFN_MULT,
        open_user_norm: bool = False,
    ) -> None:
        super().__init__()
        self.hidden_size = int(hidden_size)
        self.dim = int(dim)
        self.window_frames = int(window_frames)
        self.carrier_proj = nn.Linear(self.hidden_size, self.dim, bias=False)
        self.user_proj = nn.Linear(self.hidden_size, self.dim, bias=False)
        self.window_pad = mx.zeros((self.dim,))
        lookbacks = distribute_lookback_frames(self.window_frames - 1, num_layers)
        self.window_transformer = [
            BandedWindowLayerMLX(self.dim, num_heads, ffn_mult * self.dim, lb)
            for lb in lookbacks
        ]
        self.norm = nn.LayerNorm(self.dim)
        self.up_proj = nn.Linear(self.dim, self.hidden_size, bias=False)
        self.residual_scale = mx.zeros(())
        self.open_user_scale = mx.zeros(())
        self.open_user_norm = bool(open_user_norm)
        if self.open_user_norm:
            self.text_rms = mx.zeros(())

    def run_window(self, projected_frames: mx.array, *, history_len: int = 0) -> mx.array:
        b = projected_frames.shape[0]
        # The layer lookbacks sum to window_frames - 1. Older prefix
        # positions cannot reach any of the requested output frames.
        pad_len = max(0, self.window_frames - 1 - history_len)
        states = projected_frames
        if pad_len:
            pad_prefix = mx.broadcast_to(
                self.window_pad.astype(projected_frames.dtype)[None, None, :],
                (b, pad_len, self.dim),
            )
            states = mx.concatenate([pad_prefix, projected_frames], axis=1)
        count = projected_frames.shape[1] - history_len
        return BandedWindowLayerMLX.run_suffix(self.window_transformer, states, count)

    def __call__(
        self,
        text_embeds: mx.array,
        user_embeds: mx.array,
        is_closed_slot: mx.array,
        history: mx.array | None = None,
    ) -> tuple[mx.array, mx.array]:
        closed_mask = is_closed_slot[..., None]
        carrier = mx.where(closed_mask, user_embeds, text_embeds)
        projected = self.carrier_proj(carrier) + self.user_proj(user_embeds)
        if history is None:
            window_out = self.run_window(projected)
        else:
            combined = mx.concatenate([history.astype(projected.dtype), projected], axis=1)
            window_out = self.run_window(combined, history_len=history.shape[1])
        open_user = mx.where(closed_mask, mx.zeros_like(user_embeds), user_embeds)
        if self.open_user_norm:
            rms = mx.sqrt(
                mx.mean(open_user.astype(mx.float32) ** 2, axis=-1, keepdims=True)
                + OPEN_USER_NORM_EPS
            )
            open_user = (open_user.astype(mx.float32) * (self.text_rms / rms)).astype(
                user_embeds.dtype
            )
        fused = (
            carrier
            + self.open_user_scale * open_user
            + self.residual_scale * self.up_proj(self.norm(window_out))
        )
        return fused, projected


class CausalAudioYieldHeadMLX(nn.Module):
    """Causal banded audio-window transformer predicting residual barge-in yield logits."""

    def __init__(
        self,
        hidden_size: int,
        audio_dim: int,
        *,
        dim: int = 1024,
        window_frames: int = 37,
        num_layers: int = 4,
        num_heads: int = 8,
        ffn_mult: int = 4,
        banded: bool = True,
        null_hidden: bool = True,
    ) -> None:
        super().__init__()
        self.window_frames = int(window_frames)
        self.banded = bool(banded)
        self.null_hidden = mx.zeros((hidden_size,)) if null_hidden else None
        self.audio_proj = [nn.LayerNorm(audio_dim), nn.Linear(audio_dim, dim)]
        self.thinker_proj = [nn.LayerNorm(hidden_size), nn.Linear(hidden_size, dim)]
        self.lookbacks = distribute_lookback_frames(window_frames - 1, num_layers)
        self.layers = [
            BandedWindowLayerMLX(dim, num_heads, ffn_mult * dim, lb)
            for lb in self.lookbacks
        ]
        self.readout = [
            nn.LayerNorm(2 * dim),
            nn.Linear(2 * dim, dim),
            nn.GELU(),
            nn.Linear(dim, 1),
        ]

    def encode_audio(
        self,
        encoder_frames: mx.array,
        audio_history: mx.array | None = None,
        *,
        extra_history: int = 0,
    ) -> tuple[mx.array, mx.array]:
        dtype = self.audio_proj[1].weight.dtype
        proj = self.audio_proj[1](self.audio_proj[0](encoder_frames.astype(dtype)))
        if audio_history is not None:
            seq = mx.concatenate([audio_history.astype(proj.dtype), proj], axis=1)
        else:
            seq = proj
        frame_count = encoder_frames.shape[1]
        if self.banded and frame_count:
            audio_ctx = BandedWindowLayerMLX.run_suffix(self.layers, seq, frame_count)
        else:
            states = seq
            for layer in self.layers:
                states = layer(states)
            audio_ctx = states[:, -frame_count:, :]
        keep = self.window_frames - 1 + extra_history
        updated_hist = seq[:, -keep:, :] if keep > 0 else seq[:, :0, :]
        return audio_ctx, updated_hist

    def score_audio_context(self, hidden_states: mx.array, audio_context: mx.array) -> mx.array:
        dtype = self.thinker_proj[1].weight.dtype
        th = self.thinker_proj[1](self.thinker_proj[0](hidden_states.astype(dtype)))
        combined = mx.concatenate([th, audio_context], axis=-1)
        h = self.readout[0](combined)
        h = self.readout[1](h)
        h = nn.gelu(h)
        return self.readout[3](h)[..., 0]


@dataclass(frozen=True)
class YieldReadoutResultMLX:
    selected_logits: mx.array
    audio_history: mx.array | None
    real_logits: mx.array
    null_logits: mx.array | None


class DuplexHeadsMLX(nn.Module):
    """Exact MLX counterpart to duplex_heads.safetensors."""

    def __init__(
        self,
        *,
        hidden_size: int,
        encoder_dim: int,
        fusion_dim: int,
        fusion_window_frames: int,
        open_user_norm: bool,
        yield_audio: YieldAudioSpec | None,
    ) -> None:
        super().__init__()
        self.audio_proj = AudioProjectorMLX(encoder_dim, hidden_size)
        self.fusion = UserChannelFusionMLX(
            hidden_size,
            dim=fusion_dim,
            window_frames=fusion_window_frames,
            open_user_norm=open_user_norm,
        )
        self.control_embedding = nn.Embedding(CONTROL_SLOTS, hidden_size)
        self.control_head = nn.Linear(hidden_size, CONTROL_SLOTS)
        if yield_audio is not None:
            self.audio_yield_head: CausalAudioYieldHeadMLX | None = CausalAudioYieldHeadMLX(
                hidden_size,
                encoder_dim,
                dim=yield_audio.dim,
                window_frames=yield_audio.window_frames,
                num_layers=yield_audio.num_layers,
                num_heads=yield_audio.num_heads,
                ffn_mult=yield_audio.ffn_mult,
                banded=yield_audio.banded,
                null_hidden=yield_audio.null_hidden,
            )
        else:
            self.audio_yield_head = None

    @classmethod
    def from_spec(
        cls,
        spec: AmphionLiveSpec,
        *,
        weights_path: Path | None = None,
        dtype: mx.Dtype = mx.float32,
    ) -> DuplexHeadsMLX:
        wpath = spec.duplex_heads_path if weights_path is None else Path(weights_path)
        if not wpath.is_file():
            raise FileNotFoundError(f"Duplex heads weights not found at {wpath}")
        module = cls(
            hidden_size=spec.hidden_size,
            encoder_dim=spec.encoder_dim,
            fusion_dim=spec.fusion_dim,
            fusion_window_frames=spec.fusion_window_frames,
            open_user_norm=spec.open_user_norm,
            yield_audio=spec.yield_audio,
        )
        raw = mx.load(str(wpath))
        items = [(k, v.astype(dtype)) for k, v in raw.items()]
        module.load_weights(items, strict=True)
        mx.eval(module.parameters())
        return module

    def project_user(self, encoder_frames: mx.array) -> mx.array:
        dtype = self.audio_proj.norm.weight.dtype
        return self.audio_proj(encoder_frames.astype(dtype))

    def yield_control_embedding(self, dtype: mx.Dtype) -> mx.array:
        return self.control_embedding.weight[YIELD_CONTROL_SLOT].astype(dtype)

    def _score_legacy_and_residual(
        self, hidden_states: mx.array, audio_context: mx.array | None, squeeze_dims: int
    ) -> mx.array:
        legacy = self.control_head(hidden_states.astype(self.control_head.weight.dtype))[
            ..., YIELD_CONTROL_SLOT
        ]
        if self.audio_yield_head is None or audio_context is None:
            return legacy.astype(mx.float32)
        h = hidden_states
        for _ in range(squeeze_dims):
            h = h[None]
        res = self.audio_yield_head.score_audio_context(h, audio_context)
        for _ in range(squeeze_dims):
            res = res[0]
        return legacy.astype(mx.float32) + res.astype(mx.float32)

    def readout_yield_logits(
        self,
        hidden_states: mx.array,
        encoder_frames: mx.array,
        *,
        audio_history: mx.array | None = None,
        is_text_frame: bool = False,
        readout: YieldReadoutMode = "null",
        null_logit_penalty: float = 0.0,
        extra_history: int = 0,
    ) -> YieldReadoutResultMLX:
        if self.audio_yield_head is None:
            legacy = self.control_head(hidden_states.astype(self.control_head.weight.dtype))[
                ..., YIELD_CONTROL_SLOT
            ].astype(mx.float32)
            return YieldReadoutResultMLX(
                selected_logits=legacy,
                audio_history=None,
                real_logits=legacy,
                null_logits=None,
            )

        squeeze_dims = 3 - hidden_states.ndim
        exp_audio = encoder_frames
        for _ in range(squeeze_dims):
            exp_audio = exp_audio[None]
        audio_ctx, updated_hist = self.audio_yield_head.encode_audio(
            exp_audio, audio_history, extra_history=extra_history,
        )
        real_logits = self._score_legacy_and_residual(hidden_states, audio_ctx, squeeze_dims)
        if readout == "real" or not is_text_frame:
            return YieldReadoutResultMLX(
                selected_logits=real_logits,
                audio_history=updated_hist,
                real_logits=real_logits,
                null_logits=None,
            )
        assert self.audio_yield_head.null_hidden is not None
        null_vec = self.audio_yield_head.null_hidden.astype(hidden_states.dtype)
        null_h = mx.broadcast_to(null_vec, hidden_states.shape)
        null_logits = self._score_legacy_and_residual(null_h, audio_ctx, squeeze_dims)
        if readout == "null":
            selected = null_logits
        else:
            selected = mx.maximum(real_logits, null_logits - float(null_logit_penalty))
        return YieldReadoutResultMLX(
            selected_logits=selected,
            audio_history=updated_hist,
            real_logits=real_logits,
            null_logits=null_logits,
        )


@dataclass
class ActiveReplyState:
    reply_id: int
    start_frame: int
    token_ids: list[int] = field(default_factory=list)
    text_finished: bool = False
    sent_chars: int = 0
    speech_pending: bool = True


@dataclass(kw_only=True)
class ThinkerFrameResult:
    """Per-80ms-frame output emitted by MLXThinkerStage to Stage 2 Talker."""

    frame_index: int
    eos: bool = False
    reply_id: int | None = None
    reply_started: bool = False
    reply_forced: bool = False
    speech_delay_frames: int = 1
    reply_token_id: int | None = None
    reply_text_delta: str = ""
    reply_text: str = ""
    reply_finished: bool = False
    reply_done_reason: ReplyDoneReason | None = None
    previous_reply_finished: bool = False
    previous_reply_id: int | None = None
    previous_reply_text: str = ""
    previous_reply_done_reason: ReplyDoneReason | None = None
    yield_fired: bool = False
    yield_prob: float = 0.0
    tool_calls: list[ParsedToolCall] = field(default_factory=list)
    tool_rejection: RejectedToolCall | None = None
    audio_proj_ms: float = 0.0
    fusion_window_ms: float = 0.0
    backbone_ms: float = 0.0
    yield_head_ms: float = 0.0
    total_ms: float = 0.0
    tokens_generated: int = 0


@dataclass
class _ListeningPreview:
    """Causal predictions for already captured frames. Only the accepted prefix is real."""
    following: Sequence[mx.array]
    embeddings: mx.array
    user: mx.array
    projection: mx.array
    hidden: mx.array
    logits: mx.array
    cache: list[Any]
    accepted: int = 1
    yield_probs: list[float] = field(default_factory=list)
    yield_history: mx.array | None = None

    @property
    def prefix(self) -> mx.array:
        return self.embeddings[:, :self.accepted]

    def history(self, index: int, keep: int) -> mx.array | None:
        if self.yield_history is None:
            return None
        end = self.yield_history.shape[1] - (len(self.following) - index)
        return self.yield_history[:, max(0, end - keep):end]


def _fork_cache(cache: list[Any]) -> list[Any] | None:
    """Qwen3.5 appends past the KV offset and replaces the recurrent state arrays."""
    if not cache or any(type(layer) not in (KVCache, ArraysCache) for layer in cache):
        return None
    fork = [copy(layer) for layer in cache]
    for layer in fork:
        if isinstance(layer, ArraysCache):
            layer.cache = list(layer.cache)
    return fork


@dataclass
class ThinkerSessionState:
    """Mutable per-session KV cache, fusion/yield history, and duplex state machine."""

    mode: SessionMode
    decode_preset: DecodePresetSpec
    system_ids: list[int]
    prev_token_id: int
    kv_cache: list[Any]
    system_text: str = ""
    system_tools: list[dict[str, Any]] | None = None
    replay_barge_in: bool = True
    replay_max_frames: int = DEFAULT_REPLAY_MAX_FRAMES
    max_tool_tokens: int = DEFAULT_MAX_TOOL_TOKENS
    voice_rms_threshold: float = DEFAULT_VOICE_RMS_THRESHOLD
    talk_over_rms_threshold: float | None = None
    yield_null_logit_penalty: float = 0.0
    force_reply_frames: int = 0
    force_min_speech_blocks: int = 5
    force_result_frames: int = 0
    force_yield_blocks: int = 0
    apply_bias_window: bool = True
    position_count: int = 0
    fusion_history: mx.array | None = None
    yield_audio_history: mx.array | None = None
    frame_index: int = 0
    yield_consumed: bool = False
    is_open: bool = False
    in_header: bool = False
    reply_counter: int = 0
    active_reply: ActiveReplyState | None = None
    pending_inserts: list[list[int]] = field(default_factory=list)
    block_rms: list[float] = field(default_factory=list)
    block_speech_probability: list[float | None] = field(default_factory=list)
    block_listening: list[bool] = field(default_factory=list)
    block_talking_over: list[bool] = field(default_factory=list)
    last_voice_frame: int | None = None
    answered: bool = True
    recent_yield_probs: list[float] = field(default_factory=list)
    yield_pending: bool = False
    yields_held: int = 0
    last_confirmed_speech: tuple[int, int] | None = None
    force_voice_blocks: int = 0
    force_speech_run: int = 0
    force_last_voice_frame: int | None = None
    result_wait_frames: int | None = None
    typed_reply_pending: bool = False
    talk_over_run: int = 0
    talk_over_quiet: int = 0
    recent_users: deque[tuple[int, mx.array, bool]] = field(
        default_factory=lambda: deque(maxlen=RECENT_USER_HISTORY_FRAMES)
    )
    pending_barge_frames: list[mx.array] | None = None
    pending_replay_users: list[mx.array] | None = None
    preview: _ListeningPreview | None = None
    delegate_drafts: tuple[list[int], list[int], list[int]] | None = None

    def is_speech_at(self, block_index: int, *, over_reply: bool = False) -> bool:
        if not 0 <= block_index < len(self.block_listening):
            return False
        return self.block_talking_over[block_index] if over_reply else self.block_listening[block_index]

    def is_bias_open(self, frame_index: int, user_frame_lag: int) -> bool:
        if not self.apply_bias_window:
            return True
        if self.is_speech_at(frame_index - user_frame_lag, over_reply=False):
            self.last_voice_frame = frame_index
            self.answered = False
        if self.answered or self.last_voice_frame is None:
            return False
        since = frame_index - self.last_voice_frame
        b0, b1 = self.decode_preset.bias_window
        return b0 <= since <= b1

    def user_speech_run(
        self, frame_index: int, user_frame_lag: int, min_frames: int, *, over_reply: bool = True
    ) -> int:
        idx = frame_index - user_frame_lag
        speech_run = 0
        quiet_run = 0
        while 0 <= idx < len(self.block_listening) and speech_run < min_frames:
            if self.is_speech_at(idx, over_reply=over_reply):
                speech_run += 1
                quiet_run = 0
            else:
                quiet_run += 1
                if quiet_run > USER_RUN_QUIET_TOLERANCE_FRAMES:
                    break
            idx -= 1
        return speech_run

    def should_force_reply(self, frame_index: int, user_frame_lag: int) -> bool:
        if (self.typed_reply_pending and self.active_reply is None
                and not (self.is_open or self.in_header or self.yield_consumed)
                and not self.is_speech_at(frame_index - user_frame_lag)):
            return True
        if self.result_wait_frames is not None:
            user_talking = self.is_speech_at(frame_index - user_frame_lag, over_reply=False)
            if (
                self.active_reply is not None
                or self.is_open
                or self.in_header
                or self.yield_consumed
                or user_talking
            ):
                self.result_wait_frames = 0
            else:
                self.result_wait_frames += 1
                if self.result_wait_frames >= self.force_result_frames:
                    return True
        if self.force_reply_frames <= 0:
            return False
        bidx = frame_index - user_frame_lag
        if self.active_reply is None and 0 <= bidx < len(self.block_listening):
            if self.is_speech_at(bidx, over_reply=False):
                self.force_speech_run += 1
                if self.force_speech_run >= self.force_min_speech_blocks:
                    self.force_voice_blocks = max(self.force_voice_blocks, self.force_speech_run)
                if self.force_voice_blocks >= self.force_min_speech_blocks:
                    self.force_last_voice_frame = frame_index
            else:
                self.force_speech_run = 0
        if (
            self.force_last_voice_frame is None
            or self.force_voice_blocks < self.force_min_speech_blocks
            or self.active_reply is not None
            or self.is_open
            or self.in_header
            or self.yield_consumed
        ):
            return False
        return frame_index - self.force_last_voice_frame >= self.force_reply_frames

    def clear_spoken_reply(self) -> tuple[int, list[int]] | None:
        """Clear active_reply once Talker finishes speaking its audio; returns (reply_id, token_ids)."""
        if self.active_reply is not None and self.active_reply.text_finished:
            rid = self.active_reply.reply_id
            tids = list(self.active_reply.token_ids)
            self.active_reply = None
            return rid, tids
        return None

    def mark_answered(self) -> None:
        self.answered = True
        self.typed_reply_pending = False
        self.result_wait_frames = None
        self.force_voice_blocks = 0
        self.force_last_voice_frame = None
        self.force_speech_run = 0

    def check_talked_over(self, frame_index: int, user_frame_lag: int, *, speaking: bool) -> bool:
        if self.force_yield_blocks <= 0 or not speaking:
            self.talk_over_run = 0
            self.talk_over_quiet = 0
            return False
        if self.is_speech_at(frame_index - user_frame_lag, over_reply=True):
            self.talk_over_run += 1
            self.talk_over_quiet = 0
        else:
            self.talk_over_quiet += 1
            if self.talk_over_quiet > BARGE_IN_QUIET_TOLERANCE_FRAMES:
                self.talk_over_run = 0
                self.talk_over_quiet = 0
        return self.talk_over_run >= self.force_yield_blocks

    def collect_barge_frames(
        self, frame_index: int, user_frame_lag: int, reply: ActiveReplyState | None
    ) -> list[mx.array] | None:
        if not self.replay_barge_in or reply is None:
            return None
        onset: int | None = None
        quiet = 0
        earliest = max(reply.start_frame, frame_index - (RECENT_USER_HISTORY_FRAMES - 1))
        for sf in range(frame_index, earliest - 1, -1):
            if self.is_speech_at(sf - user_frame_lag, over_reply=True):
                onset = sf
                quiet = 0
            else:
                quiet += 1
                if quiet > BARGE_IN_QUIET_TOLERANCE_FRAMES and onset is not None:
                    break
        if onset is None:
            return None
        frames = [
            u
            for rf, u, was_closed in self.recent_users
            if onset <= rf <= frame_index and not was_closed
        ]
        return frames[-self.replay_max_frames :] if frames else None

    def advance_yield_decision(
        self,
        yield_prob: float,
        *,
        speaking: bool,
        consumed: bool,
        user_run: int,
    ) -> tuple[bool, float]:
        win = max(1, int(self.decode_preset.yield_window))
        if not consumed and speaking:
            self.recent_yield_probs = (self.recent_yield_probs + [float(yield_prob)])[-win:]
        else:
            self.recent_yield_probs = []
        keep = 1.0
        for p in self.recent_yield_probs:
            keep *= 1.0 - p
        score = 1.0 - keep
        fires = bool(self.recent_yield_probs) and score >= self.decode_preset.yield_threshold

        min_sf = int(self.decode_preset.min_user_speech_frames)
        if min_sf > 0:
            confirmed = user_run >= min_sf
            grace = int(self.decode_preset.yield_speech_grace_frames)
            if grace > 0:
                if not speaking or consumed:
                    self.last_confirmed_speech = None
                elif confirmed and self.active_reply is not None:
                    self.last_confirmed_speech = (self.active_reply.reply_id, self.frame_index)
                elif fires and self.last_confirmed_speech is not None and self.active_reply is not None:
                    rid, rframe = self.last_confirmed_speech
                    confirmed = (
                        rid == self.active_reply.reply_id
                        and 0 < self.frame_index - rframe <= grace
                    )
            if not speaking or consumed:
                self.yield_pending = False
            elif fires or self.yield_pending:
                if confirmed:
                    fires = True
                    self.yield_pending = False
                else:
                    self.yields_held += int(fires)
                    fires = False
                    self.yield_pending = user_run > 0
        return fires, score


class MLXThinkerStage:
    """Pure-MLX Stage 1 Thinker combining mlx-lm Qwen3 + DuplexHeads + 80 ms full-duplex FSM."""

    def __init__(
        self,
        spec: AmphionLiveSpec,
        lm: Any,
        tokenizer: Any,
        heads: DuplexHeadsMLX,
        layout: SessionPromptLayout,
        *,
        embed_dtype: mx.Dtype = mx.bfloat16,
    ) -> None:
        self.spec = spec
        self.lm = lm
        self.tokenizer = tokenizer
        self.heads = heads
        self.layout = layout
        self.embed_dtype = embed_dtype
        self.header_tail: list[int] = (
            list(layout.header_ids[1:]) if spec.header_frames in (0, 1) else []
        )
        self.decision_with_word: bool = spec.header_frames == 0
        self.header_last_token_id: int = layout.header_ids[-1]
        self.fusion_history_len: int = max(0, spec.fusion_window_frames - 1)

    @classmethod
    def from_model_dir(
        cls,
        model_dir: str | Path,
        *,
        heads_dtype: mx.Dtype = mx.float32,
        memory_tool: bool | None = None,
    ) -> MLXThinkerStage:
        spec = AmphionLiveSpec.from_model_dir(model_dir)
        lm, tokenizer_wrapper = mlx_lm_load(str(spec.thinker_dir))
        # mlx_lm TokenizerWrapper wraps HF tokenizer at ._tokenizer
        hf_tok = getattr(tokenizer_wrapper, "_tokenizer", tokenizer_wrapper)
        layout = SessionPromptLayout.from_spec(hf_tok, spec, memory_tool=memory_tool)
        heads = DuplexHeadsMLX.from_spec(spec, dtype=heads_dtype)
        # Detect embed dtype from model weights (bf16 for quantized/bf16 models)
        probe = lm.model.embed_tokens(mx.array([[spec.pad_token_id]]))
        mx.eval(probe)
        return cls(spec, lm, hf_tok, heads, layout, embed_dtype=probe.dtype)

    def _embed_ids(self, token_ids: Sequence[int]) -> mx.array:
        return self.lm.model.embed_tokens(mx.array([list(token_ids)], dtype=mx.int32))

    def _forward_last(
        self, input_embeds: mx.array, cache: list[Any]
    ) -> tuple[mx.array, mx.array]:
        """Run Qwen3 / Qwen3.5 backbone on [1, T, H] embeddings; return (last_hidden [H], last_logits [V])."""
        h, logits = self._forward_slots(input_embeds, cache, 1)
        return h[0], logits[0]

    def _forward_slots(
        self, input_embeds: mx.array, cache: list[Any], count: int
    ) -> tuple[mx.array, mx.array]:
        h = self.lm.model(None, cache=cache, input_embeddings=input_embeds.astype(self.embed_dtype))
        last_h = h[:, -count:, :]
        text_lm = getattr(self.lm, "language_model", self.lm)
        if text_lm.args.tie_word_embeddings:
            last_logits = self.lm.model.embed_tokens.as_linear(last_h)
        else:
            last_logits = text_lm.lm_head(last_h)
        mx.eval(last_h, last_logits)
        return last_h[0], last_logits[0]

    def _append_fusion_history(self, state: ThinkerSessionState, projected: mx.array) -> None:
        max_len = self.fusion_history_len
        if max_len <= 0:
            state.fusion_history = None
        elif state.fusion_history is None:
            state.fusion_history = projected[:, -max_len:, :]
        else:
            combined = mx.concatenate([state.fusion_history, projected], axis=1)
            state.fusion_history = combined[:, -max_len:, :]

    def _reply_logits(self, state: ThinkerSessionState, logits: mx.array) -> mx.array:
        # Mask the tool marker at both decision points when the rendered
        # prompt has no tool definitions. Mode alone cannot tell us this.
        # Keep the full vocabulary on Metal. Copy only the chosen token to Python.
        scores = mx.array(logits, dtype=mx.float32)
        marker = self.spec.tool_open_token_id
        if not state.system_tools and 0 <= marker < scores.size:
            scores[marker] = -math.inf
        return scores

    def _decode_text(self, token_ids: list[int], *, keep_special: bool = False) -> str:
        if not token_ids:
            return ""
        return str(self.tokenizer.decode(token_ids, skip_special_tokens=not keep_special))

    def _advance_reply_text(self, reply: ActiveReplyState) -> tuple[str, str]:
        full = self._decode_text(reply.token_ids, keep_special=False)
        if len(full) > reply.sent_chars and not full.endswith("\ufffd"):
            delta = full[reply.sent_chars :]
            reply.sent_chars = len(full)
            return delta, full
        return "", full

    def new_session(
        self,
        *,
        mode: SessionMode = "qa",
        language: PromptLanguage = "en",
        instructions: str = "",
        base_prompt: bool = True,
        memories: Sequence[str] = (),
        decode_overrides: Mapping[str, Any] | None = None,
        scene_instructions: str = "",
        session_tools: list[dict[str, Any]] | None = None,
        without_tools: list[str] | None = None,
    ) -> ThinkerSessionState:
        sys_text, block = self.layout.session_prompt(
            mode, language, memories, instructions, base_prompt, session_tools, without_tools, scene_instructions,
        )
        system_ids = self.layout.system_token_ids(sys_text, tools=block or False)
        overrides = dict(decode_overrides or {})
        preset = self.spec.decode_preset.with_overrides(overrides)
        apply_bias = "bias_window" not in overrides or overrides["bias_window"] is not None
        return ThinkerSessionState(
            mode=mode,
            decode_preset=preset,
            system_ids=system_ids,
            system_text=sys_text,
            system_tools=block,
            prev_token_id=self.spec.pad_token_id,
            kv_cache=make_prompt_cache(self.lm),
            replay_barge_in=bool(overrides.get("replay_barge_in", True)),
            replay_max_frames=max(1, int(overrides.get("replay_max_frames", DEFAULT_REPLAY_MAX_FRAMES))),
            max_tool_tokens=max(1, int(overrides.get("max_tool_tokens", DEFAULT_MAX_TOOL_TOKENS))),
            voice_rms_threshold=float(overrides.get("voice_rms", DEFAULT_VOICE_RMS_THRESHOLD)),
            yield_null_logit_penalty=float(overrides.get("yield_null_logit_penalty", 0.0)),
            force_reply_frames=seconds_to_frame_count(float(overrides.get("force_reply_after", DEFAULT_FORCE_REPLY_AFTER_S))),
            force_min_speech_blocks=max(
                1, seconds_to_frame_count(float(overrides.get("force_min_speech", 0.4)))
            ),
            force_result_frames=seconds_to_frame_count(float(overrides.get("force_result_after", DEFAULT_FORCE_RESULT_AFTER_S))),
            force_yield_blocks=seconds_to_frame_count(float(overrides.get("force_yield_after", 0.0))),
            apply_bias_window=apply_bias,
        )

    def queue_insert(self, state: ThinkerSessionState, role: str, text: str) -> None:
        state.pending_inserts.append(self.layout.message_token_ids(role, text))
        if role == "tool" and state.force_result_frames > 0 and text.startswith(("result done", "result failed")):
            state.result_wait_frames = 0

    def _system_embeddings(self, state: ThinkerSessionState) -> mx.array:
        text = self._embed_ids(state.system_ids).astype(self.heads.audio_proj.norm.weight.dtype)
        fused, projected = self.heads.fusion(
            text, mx.zeros_like(text), mx.zeros(text.shape[:2], dtype=mx.bool_), history=None,
        )
        self._append_fusion_history(state, projected)
        return fused

    def prepare_live(self, state: ThinkerSessionState) -> None:
        """Finish prompt prefill before the microphone starts its 80 ms clock."""
        if not state.position_count and state.system_ids:
            prompt = self._system_embeddings(state)
            hidden = self.lm.model(None, cache=state.kv_cache, input_embeddings=prompt.astype(self.embed_dtype))
            mx.eval(hidden)
            state.position_count = len(state.system_ids)
        if any(t["function"]["name"] == "delegate" for t in state.system_tools or ()):
            # Propose only known XML syntax. All parameter values are generated.
            state.delegate_drafts = (
                self.layout.encode_text("<function=delegate><parameter=text"),
                self.layout.encode_text("parameter><parameter=kind>"),
                self.layout.encode_text("</parameter></function>"),
            )

    def _verify_tool_draft(
        self, state: ThinkerSessionState, token: int, draft: list[int]
    ) -> list[int] | None:
        """Commit a proposed XML fragment only if every greedy prediction agrees."""
        cache = _fork_cache(state.kv_cache)
        if cache is None:
            return None
        dtype = self.heads.audio_proj.norm.weight.dtype
        text = self._embed_ids([token, *draft]).astype(dtype)
        fused, projected = self.heads.fusion(
            text, mx.zeros_like(text), mx.zeros(text.shape[:2], dtype=mx.bool_), history=state.fusion_history,
        )
        _, logits = self._forward_slots(fused, cache, len(draft) + 1)
        predictions = mx.argmax(logits, axis=-1).tolist()
        if predictions[:-1] != draft:
            return None
        state.kv_cache = cache
        self._append_fusion_history(state, projected)
        state.position_count += len(predictions)
        return predictions

    def _fuse_decode_token(self, state: ThinkerSessionState, token_id: int) -> tuple[mx.array, float]:
        t0 = time.perf_counter()
        text_emb = self._embed_ids([token_id]).astype(self.heads.audio_proj.norm.weight.dtype)
        zero_user = mx.zeros_like(text_emb)
        open_mask = mx.zeros((1, 1), dtype=mx.bool_)
        fused, proj = self.heads.fusion(text_emb, zero_user, open_mask, history=state.fusion_history)
        self._append_fusion_history(state, proj)
        state.position_count += 1
        return fused, (time.perf_counter() - t0) * 1000.0

    def finish_spoken_reply(self, state: ThinkerSessionState) -> tuple[int, str] | None:
        """Close active_reply once Talker finishes speaking its audio."""
        cleared = state.clear_spoken_reply()
        if cleared is None:
            return None
        rid, tids = cleared
        return rid, self._decode_text(tids)

    def _open_new_reply(
        self, res: ThinkerFrameResult, state: ThinkerSessionState, *, force_start: bool
    ) -> ActiveReplyState:
        if state.active_reply is not None:
            res.previous_reply_finished = True
            res.previous_reply_id = state.active_reply.reply_id
            res.previous_reply_done_reason = "next_reply"
            res.previous_reply_text = self._decode_text(state.active_reply.token_ids)
        # A replacement reply can start without an intervening idle frame.
        # Do not let an interruption held for the last reply cut off the new one.
        state.recent_yield_probs.clear()
        state.yield_pending = False
        state.last_confirmed_speech = None
        state.talk_over_run = state.talk_over_quiet = 0
        state.reply_counter += 1
        state.mark_answered()
        reply = ActiveReplyState(reply_id=state.reply_counter, start_frame=res.frame_index)
        state.active_reply = reply
        res.reply_id = reply.reply_id
        res.reply_started = True
        res.reply_forced = force_start
        return reply

    def _finalize_transition(
        self, res: ThinkerFrameResult, state: ThinkerSessionState, final_token_id: int, force_start: bool
    ) -> None:
        spec = self.spec
        if not self.header_tail and not res.yield_fired:
            if final_token_id == spec.im_start_token_id:
                state.in_header = True
            elif state.in_header and final_token_id == self.header_last_token_id:
                state.in_header = False
                self._open_new_reply(res, state, force_start=force_start)
        inject_yield_slot = False
        if res.yield_fired:
            # Only inject YIELD_SLOT + barge-in replay into Thinker KV cache when the assistant
            # turn is still open in the LLM (before <|im_end|>). When Thinker already closed its
            # turn with <|im_end|> and only Talker audio is draining, we flush Talker/client
            # without injecting an out-of-distribution YIELD_SLOT into a closed listening segment.
            was_open_in_llm = state.is_open or (
                state.active_reply is not None and not state.active_reply.text_finished
            )
            inject_yield_slot = was_open_in_llm
            state.pending_barge_frames = (
                state.collect_barge_frames(res.frame_index, spec.user_frame_lag, state.active_reply)
                if inject_yield_slot
                else None
            )
            if state.active_reply is not None:
                res.reply_id = state.active_reply.reply_id
                res.reply_finished = True
                res.reply_done_reason = "yield"
                res.reply_text = self._decode_text(state.active_reply.token_ids)
                state.active_reply = None
        state.prev_token_id = spec.pad_token_id if res.yield_fired else final_token_id
        state.yield_consumed = inject_yield_slot
        state.frame_index += 1

    def step_frame(
        self,
        state: ThinkerSessionState,
        encoder_frame: mx.array | None,
        *,
        block_rms: float = 0.0,
        speech_probability: float | None = None,
        is_listening_speech: bool | None = None,
        is_talking_over_speech: bool | None = None,
        has_talker: bool = False,
        eos: bool = False,
        on_tool_wait: Callable[[ThinkerFrameResult], None] | None = None,
        following_frames: Sequence[mx.array] = (),
    ) -> ThinkerFrameResult:
        """Advance Thinker by one 80 ms frame (matching AmphionLiveThinkerAdapter + Runner)."""
        t_unit = time.perf_counter()
        spec = self.spec
        if encoder_frame is None:
            res = ThinkerFrameResult(
                frame_index=state.frame_index,
                eos=eos,
                speech_delay_frames=spec.speech_delay_frames,
            )
            if eos and state.active_reply is not None:
                closed = state.active_reply
                state.active_reply = None
                res.reply_id = closed.reply_id
                res.reply_finished = True
                res.reply_done_reason = "session_end"
                res.reply_text = self._decode_text(closed.token_ids)
            res.total_ms = (time.perf_counter() - t_unit) * 1000.0
            return res

        energy_speech = block_rms >= state.voice_rms_threshold
        listening = energy_speech if is_listening_speech is None else is_listening_speech
        talking_over = energy_speech if is_talking_over_speech is None else is_talking_over_speech
        # Only live clients with a calibrated microphone override the talk-over gate.
        # Leave the usual listening threshold and the model's yield decision intact.
        if state.talk_over_rms_threshold is not None:
            # A quieter headset can lower the RMS floor, never bypass Silero.
            talking_over = (
                (speech_probability >= speech.SPEECH_P if speech_probability is not None else talking_over)
                and block_rms >= state.talk_over_rms_threshold
            )
        state.block_rms.append(float(block_rms))
        state.block_speech_probability.append(speech_probability)
        state.block_listening.append(bool(listening))
        state.block_talking_over.append(bool(talking_over))

        heads_dtype = self.heads.audio_proj.norm.weight.dtype
        prefill_blocks: list[mx.array] = []
        audio_proj_ms = 0.0
        fusion_ms = 0.0
        backbone_ms = 0.0
        yield_ms = 0.0
        tokens_generated = 0

        preview, state.preview = state.preview, None
        replayed = 0
        if preview is not None:
            index = preview.accepted
            if encoder_frame is preview.following[index - 1] and not state.pending_inserts:
                if index == len(preview.following):
                    state.kv_cache = preview.cache
                else:
                    preview.accepted += 1
                    state.preview = preview
            else:
                # Replay accepted slots in the same pass as the new input,
                # before any text inserts and without advancing the clock again.
                prefill_blocks.append(preview.prefix)
                replayed = preview.accepted
                preview = None

        # 1) System prompt on first frame
        if state.position_count == 0:
            tf = time.perf_counter()
            fused_sys = self._system_embeddings(state)
            fusion_ms += (time.perf_counter() - tf) * 1000.0
            prefill_blocks.append(fused_sys)

        # 2) Pending text / tool_response inserts
        if state.pending_inserts:
            tf = time.perf_counter()
            flat_ids = [tid for msg in state.pending_inserts for tid in msg]
            state.pending_inserts.clear()
            ins_emb = self._embed_ids(flat_ids).astype(heads_dtype)
            fused_ins, proj_ins = self.heads.fusion(
                ins_emb,
                mx.zeros_like(ins_emb),
                mx.zeros((1, len(flat_ids)), dtype=mx.bool_),
                history=state.fusion_history,
            )
            self._append_fusion_history(state, proj_ins)
            fusion_ms += (time.perf_counter() - tf) * 1000.0
            prefill_blocks.append(fused_ins)

        # 3) Current 80 ms slot
        token_in = state.prev_token_id
        consumed = state.yield_consumed
        if token_in == spec.im_start_token_id:
            state.is_open = True
        is_closed_slot = (not (state.is_open or consumed)) or (
            token_in == spec.pad_token_id and not consumed
        )
        if token_in == spec.im_end_token_id or consumed:
            state.is_open = False

        # Only predict closed slots. All decisions still run on the input clock.
        fork = None
        if (following_frames and preview is None and not prefill_blocks
                and (state.active_reply is None or state.active_reply.text_finished)
                and token_in == spec.pad_token_id
                and not (consumed or state.is_open or state.in_header or eos)):
            fork = _fork_cache(state.kv_cache)
        enc_1d = encoder_frame.reshape(-1).astype(mx.float32)
        if preview is not None:
            slot_user = preview.user[:, index:index + 1]
            self._append_fusion_history(state, preview.projection[:, index:index + 1])
        else:
            tp = time.perf_counter()
            frames = enc_1d[None]
            if fork is not None:
                frames = mx.stack([enc_1d, *(x.reshape(-1).astype(mx.float32) for x in following_frames)])
            users = self.heads.project_user(frames)[None]
            slot_user = users[:, :1]
            mx.eval(users)
            audio_proj_ms += (time.perf_counter() - tp) * 1000.0
            tf = time.perf_counter()
            if consumed:
                slot_text = self.heads.yield_control_embedding(heads_dtype)[None, None, :]
            else:
                slot_text = self._embed_ids([token_in]).astype(heads_dtype)
            fused_slot, proj_slot = self.heads.fusion(
                slot_text, users, mx.array([[is_closed_slot]], dtype=mx.bool_), history=state.fusion_history,
            )
            self._append_fusion_history(state, proj_slot[:, :1])
            fusion_ms += (time.perf_counter() - tf) * 1000.0
            prefill_blocks.append(fused_slot)

        if state.replay_barge_in:
            state.recent_users.append((state.frame_index, slot_user, is_closed_slot))

        # 4) Backbone forward pass on current slot
        tb = time.perf_counter()
        if preview is not None:
            hidden_state, logits = preview.hidden[index], preview.logits[index]
            state.position_count += 1
        elif fork is not None:
            hidden, scores = self._forward_slots(fused_slot, fork, len(following_frames) + 1)
            hidden_state, logits = hidden[0], scores[0]
            state.preview = _ListeningPreview(
                tuple(following_frames), fused_slot, users, proj_slot, hidden, scores, fork,
            )
            state.position_count += 1
        else:
            step_embeds = (
                prefill_blocks[0] if len(prefill_blocks) == 1 else mx.concatenate(prefill_blocks, axis=1)
            )
            state.position_count += int(step_embeds.shape[1]) - replayed
            hidden_state, logits = self._forward_last(step_embeds, state.kv_cache)
        backbone_ms += (time.perf_counter() - tb) * 1000.0
        tokens_generated += 1

        # 5) Immediate barge-in replay right after YIELD_SLOT (matching model_serving/amphionlive1/engine.py:587-594)
        barge_frames = state.pending_barge_frames
        state.pending_barge_frames = None
        state.pending_replay_users = None
        if consumed and barge_frames is not None:
            tf = time.perf_counter()
            replay_u = mx.concatenate([*barge_frames, slot_user], axis=1).astype(heads_dtype)
            rlen = int(replay_u.shape[1])
            replay_pads = self._embed_ids([spec.pad_token_id] * rlen).astype(heads_dtype)
            fused_rep, proj_rep = self.heads.fusion(
                replay_pads,
                replay_u,
                mx.ones((1, rlen), dtype=mx.bool_),
                history=state.fusion_history,
            )
            self._append_fusion_history(state, proj_rep)
            fusion_ms += (time.perf_counter() - tf) * 1000.0
            state.position_count += rlen
            tb_rep = time.perf_counter()
            self._forward_last(fused_rep, state.kv_cache)
            backbone_ms += (time.perf_counter() - tb_rep) * 1000.0

        frame_index = state.frame_index
        res = ThinkerFrameResult(
            frame_index=frame_index,
            eos=eos,
            speech_delay_frames=spec.speech_delay_frames,
        )

        # 6) Frame phase: start_pad_bias + greedy argmax + yield head
        scores = self._reply_logits(state, logits)
        bias_open = state.is_bias_open(frame_index, spec.user_frame_lag)
        if (
            state.decode_preset.start_pad_bias != 0.0
            and bias_open
            and not state.is_open
            and not state.in_header
        ):
            scores[spec.pad_token_id] += state.decode_preset.start_pad_bias
        prediction = mx.argmax(scores)
        ty = time.perf_counter()
        if preview is not None:
            yield_prob = preview.yield_probs[index]
            if preview.yield_history is not None:
                state.yield_audio_history = preview.history(index, self.heads.audio_yield_head.window_frames - 1)
        elif state.preview is not None:
            # Keep the union of the causal windows. Only expose the current one.
            batch = self.heads.readout_yield_logits(
                hidden, frames, audio_history=state.yield_audio_history, extra_history=len(following_frames),
            )
            state.preview.yield_probs = mx.sigmoid(batch.selected_logits).tolist()
            yield_prob = state.preview.yield_probs[0]
            state.preview.yield_history = batch.audio_history
            if batch.audio_history is not None:
                state.yield_audio_history = state.preview.history(0, self.heads.audio_yield_head.window_frames - 1)
        else:
            yield_res = self.heads.readout_yield_logits(
                hidden_state,
                enc_1d,
                audio_history=state.yield_audio_history,
                is_text_frame=(not is_closed_slot),
                readout=state.decode_preset.yield_readout,
                null_logit_penalty=state.yield_null_logit_penalty,
            )
            state.yield_audio_history = yield_res.audio_history
            probability = mx.sigmoid(yield_res.selected_logits)
            mx.eval(prediction, probability)
            yield_prob = float(probability.item())
        yield_ms += (time.perf_counter() - ty) * 1000.0
        res.yield_prob = yield_prob

        token_id = int(prediction.item())
        force_start = token_id == spec.pad_token_id and state.should_force_reply(
            frame_index, spec.user_frame_lag
        )
        if force_start:
            token_id = spec.im_start_token_id

        if consumed:
            token_id = spec.pad_token_id

        # Match official model_serving/amphionlive1/engine.py: keep yield armed while Talker is still speaking
        # even after Thinker has finished writing text (text_finished=True).
        speaking = (
            state.active_reply is not None
            and not state.active_reply.speech_pending
            and (has_talker or not state.active_reply.text_finished)
        )
        user_run = (
            state.user_speech_run(
                frame_index, spec.user_frame_lag, state.decode_preset.min_user_speech_frames
            )
            if state.decode_preset.min_user_speech_frames > 0
            else 0
        )
        yield_fired, yield_score = state.advance_yield_decision(
            yield_prob, speaking=speaking, consumed=consumed, user_run=user_run
        )
        if state.check_talked_over(
            frame_index, spec.user_frame_lag, speaking=(speaking and not consumed)
        ) and not yield_fired:
            yield_fired = True
            yield_score = 1.0
        res.yield_fired = yield_fired
        if yield_fired:
            res.yield_prob = yield_score
            # Never open a new header/reply/tool burst or emit text on a frame that just yielded
            # (matching model_serving/amphionlive1/batched_engine.py).
            token_id = spec.pad_token_id

        header_prefix = []
        if state.preview is not None and token_id != spec.pad_token_id:
            # A new reply invalidates the remaining slots.
            if token_id == spec.im_start_token_id and self.header_tail:
                header_prefix.append(state.preview.prefix)
            else:
                tb = time.perf_counter()
                self._forward_last(state.preview.prefix, state.kv_cache)
                backbone_ms += (time.perf_counter() - tb) * 1000.0
            state.preview = None

        if (
            state.active_reply is not None
            and not state.active_reply.text_finished
            and token_id not in (spec.pad_token_id, spec.tool_open_token_id)
        ):
            if token_id == spec.im_end_token_id:
                state.active_reply.text_finished = True
                res.reply_id = state.active_reply.reply_id
                res.reply_finished = True
                res.reply_done_reason = "eos"
                res.reply_text = self._decode_text(state.active_reply.token_ids)
                if not has_talker or not state.active_reply.token_ids:
                    state.active_reply = None
            else:
                state.active_reply.speech_pending = False
                state.active_reply.token_ids.append(token_id)
                res.reply_id = state.active_reply.reply_id
                res.reply_token_id = token_id
                delta, full = self._advance_reply_text(state.active_reply)
                res.reply_text_delta = delta
                res.reply_text = full

        # 7) Optional burst phases (header_burst -> decision_word -> tool_burst)
        def run_tool_burst(start_tok: int) -> None:
            nonlocal fusion_ms, backbone_ms, tokens_generated
            tool_tokens = [start_tok]
            next_in = start_tok
            drafts = state.delegate_drafts
            part = 0
            forbidden = {
                spec.pad_token_id: "pad",
                spec.im_start_token_id: "im_start",
                spec.im_end_token_id: "im_end",
                spec.tool_open_token_id: "tool_open",
            }

            def reject(reason: str, boundary: str | None = None) -> None:
                # Keep generated arguments and user content out of server logs.
                logger.warning(
                    "Dropped generated tool call: frame=%d reason=%s tokens=%d%s",
                    res.frame_index, reason, len(tool_tokens), f" boundary={boundary}" if boundary else "",
                )
                res.tool_rejection = RejectedToolCall(reason, len(tool_tokens))
                # The last prediction has not entered the cache. As in the native
                # tool_recovery_ids, repair the envelope before the next audio slot.
                failure = self.layout.message_token_ids("tool", INVALID_TOOL_RESULT)
                state.pending_inserts.append([spec.tool_close_token_id, spec.im_end_token_id, *failure])
                state.pending_barge_frames = state.pending_replay_users = None
                state.recent_users.clear()
                state.recent_yield_probs.clear()
                state.yield_pending = False
                state.last_confirmed_speech = None
                state.talk_over_run = state.talk_over_quiet = 0
                state.is_open = state.in_header = False
                # A tool-only message may follow an already finished reply
                # whose audio is still playing. Leave that reply interruptible.
                reply = state.active_reply
                if reply is not None and not reply.text_finished:
                    res.reply_id = reply.reply_id
                    res.reply_text = self._decode_text(reply.token_ids)
                    res.reply_finished = True
                    res.reply_done_reason = "tool_rejected"
                    state.active_reply = None
                self._finalize_transition(res, state, spec.pad_token_id, force_start)

            def refill_audio() -> None:
                # Give already committed speech a chance between GPU passes.
                if on_tool_wait is not None and not res.reply_started and not res.previous_reply_finished:
                    on_tool_wait(res)

            while True:
                refill_audio()
                verified = None
                if drafts and (part != 1 or self._decode_text([next_in]).endswith("</")):
                    draft = drafts[part]
                    if (draft and len(tool_tokens) + len(draft) < state.max_tool_tokens
                            and not any(t in forbidden or t == spec.tool_close_token_id for t in draft)):
                        tb2 = time.perf_counter()
                        verified = self._verify_tool_draft(state, next_in, draft)
                        backbone_ms += (time.perf_counter() - tb2) * 1000.0
                        if verified is None:
                            refill_audio()
                    part += 1
                    if verified is None or part == len(drafts):
                        drafts = None
                if verified is None:
                    emb, fms = self._fuse_decode_token(state, next_in)
                    fusion_ms += fms
                    tb2 = time.perf_counter()
                    _, lg2 = self._forward_last(emb, state.kv_cache)
                    backbone_ms += (time.perf_counter() - tb2) * 1000.0
                    tokens_generated += 1
                    ntok = int(mx.argmax(lg2).item())
                else:
                    tokens_generated += len(verified)
                    tool_tokens.extend(verified[:-1])
                    ntok = verified[-1]
                if ntok in forbidden:
                    reject("control_boundary", forbidden[ntok])
                    return
                tool_tokens.append(ntok)
                if ntok == spec.tool_close_token_id:
                    raw_txt = self._decode_text(tool_tokens, keep_special=True)
                    try:
                        parsed = checked_tool_call(raw_txt, delegate_mode=self.layout.delegate_mode)
                    except ValueError:
                        reject("malformed_envelope")
                        return
                    memory = parsed.name == "memory" and self.layout.native_layout is not None
                    if memory and self.layout.native_layout.memory_disabled:
                        # Consume the normal closing tokens without dispatch, failure text or a log.
                        pass
                    elif memory and not any(t["function"]["name"] == "memory" for t in state.system_tools or []):
                        reject("tool_unavailable")
                        return
                    else:
                        res.tool_calls.append(parsed)
                    should_close = spec.fused_call_after_reply and (
                        state.active_reply is None
                        or bool(state.active_reply.token_ids)
                        or state.active_reply.text_finished
                    )
                    if should_close:
                        emb_c, fms_c = self._fuse_decode_token(state, spec.tool_close_token_id)
                        fusion_ms += fms_c
                        tb3 = time.perf_counter()
                        self._forward_last(emb_c, state.kv_cache)
                        backbone_ms += (time.perf_counter() - tb3) * 1000.0
                        tokens_generated += 1
                        state.is_open = False
                        self._finalize_transition(res, state, spec.im_end_token_id, force_start)
                    else:
                        self._finalize_transition(res, state, spec.tool_close_token_id, force_start)
                    return
                if len(tool_tokens) >= state.max_tool_tokens:
                    reject("token_limit")
                    return
                next_in = ntok

        if self.header_tail and token_id == spec.im_start_token_id and not consumed:
            # The assistant header is fixed. Fuse in order to preserve the
            # causal window, then prefill once instead of decoding each known
            # token against the full model before speech can continue.
            header = [spec.im_start_token_id, *self.header_tail]
            if not self.decision_with_word:
                header.pop()  # the last token becomes the next frame's input
            embeddings = header_prefix
            for known in header:
                emb, fms = self._fuse_decode_token(state, known)
                fusion_ms += fms
                embeddings.append(emb)
            tb2 = time.perf_counter()
            _, lg_w = self._forward_last(mx.concatenate(embeddings, axis=1), state.kv_cache)
            backbone_ms += (time.perf_counter() - tb2) * 1000.0
            tokens_generated += len(header)
            state.is_open = True
            state.in_header = True
            # A tool-only header can finish without ever opening a speech reply.
            state.typed_reply_pending = False
            if self.decision_with_word:
                word_scores = self._reply_logits(state, lg_w)
                word_scores[spec.pad_token_id] = -math.inf
                first_tok = int(mx.argmax(word_scores).item())
                state.in_header = False
                if first_tok == spec.tool_open_token_id and spec.fused_call_after_reply:
                    run_tool_burst(first_tok)
                else:
                    reply = self._open_new_reply(res, state, force_start=force_start)
                    if first_tok == spec.im_end_token_id:
                        reply.text_finished = True
                        res.reply_finished = True
                        res.reply_done_reason = "eos"
                        res.reply_text = ""
                        state.active_reply = None
                        self._finalize_transition(res, state, first_tok, force_start)
                    elif first_tok == spec.tool_open_token_id:
                        run_tool_burst(first_tok)
                    else:
                        reply.speech_pending = False
                        reply.token_ids.append(first_tok)
                        res.reply_token_id = first_tok
                        delta, full = self._advance_reply_text(reply)
                        res.reply_text_delta = delta
                        res.reply_text = full
                        self._finalize_transition(res, state, first_tok, force_start)
            else:
                self._finalize_transition(res, state, self.header_tail[-1], force_start)
        elif token_id == spec.tool_open_token_id and not consumed:
            run_tool_burst(spec.tool_open_token_id)
        else:
            self._finalize_transition(res, state, token_id, force_start)

        if eos and state.active_reply is not None:
            closed = state.active_reply
            state.active_reply = None
            res.reply_id = closed.reply_id
            res.reply_finished = True
            res.reply_done_reason = "session_end"
            res.reply_text = self._decode_text(closed.token_ids)

        res.audio_proj_ms = audio_proj_ms
        res.fusion_window_ms = fusion_ms
        res.backbone_ms = backbone_ms
        res.yield_head_ms = yield_ms
        res.tokens_generated = tokens_generated
        res.total_ms = (time.perf_counter() - t_unit) * 1000.0
        return res

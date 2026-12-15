"""Pure-MLX streaming Stage 0 Perception: Nemotron-3.5-ASR-Streaming-0.6B FastConformer.

Implements exact bit-faithful streaming log-mel extraction, causal Conv2D subsampling,
24-layer FastConformer with Transformer-XL relative positional attention ([56, 1] context),
76-frame silence priming snapshot, user_frame_lag=1 alignment, and block RMS/VAD activity.
"""

from __future__ import annotations

import json
import math
import time
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import mlx.core as mx
import mlx.nn as nn
import numpy as np

from .native_prompts import speech
from .spec import FRAME_SAMPLES, INPUT_SAMPLE_RATE_HZ

MEL_OVERLAP_FRAMES = 4
LOG_ZERO_GUARD_VALUE = 2.0**-24
LISTENING_RMS_THRESHOLD = speech.LISTENING_RMS
TALKING_OVER_RMS_THRESHOLD = speech.TALKING_OVER_RMS


def _speech_detector() -> speech.SpeechBlocks:
    try:
        return speech.SpeechBlocks()
    except ImportError as exc:
        raise RuntimeError(
            "Silero speech detection needs the Mac audio dependencies. "
            "Run SIZE=9B bash mac/install.sh, replacing 9B with your bundle size."
        ) from exc


def _slaney_mel_filterbank(
    sr: int = 16000,
    n_fft: int = 512,
    n_mels: int = 128,
    fmin: float = 0.0,
    fmax: float | None = None,
) -> np.ndarray:
    """Compute Slaney-normalized mel filterbank matching librosa.filters.mel(..., norm='slaney')."""
    if fmax is None:
        fmax = sr / 2.0
    try:
        import librosa

        return librosa.filters.mel(
            sr=sr, n_fft=n_fft, n_mels=n_mels, fmin=fmin, fmax=fmax, norm="slaney"
        ).astype(np.float32)
    except ImportError:
        pass

    # Pure-NumPy fallback identical to librosa Slaney mel scale
    def hz_to_mel(freq: np.ndarray | float) -> np.ndarray:
        f = np.asanyarray(freq, dtype=np.float64)
        f_min = 0.0
        f_sp = 200.0 / 3.0
        mels = (f - f_min) / f_sp
        min_log_hz = 1000.0
        min_log_mel = (min_log_hz - f_min) / f_sp
        logstep = np.log(6.4) / 27.0
        return np.where(f >= min_log_hz, min_log_mel + np.log(np.maximum(f, 1e-12) / min_log_hz) / logstep, mels)

    def mel_to_hz(mels: np.ndarray) -> np.ndarray:
        f_min = 0.0
        f_sp = 200.0 / 3.0
        freqs = f_min + f_sp * mels
        min_log_hz = 1000.0
        min_log_mel = (min_log_hz - f_min) / f_sp
        logstep = np.log(6.4) / 27.0
        return np.where(mels >= min_log_mel, min_log_hz * np.exp(logstep * (mels - min_log_mel)), freqs)

    n_freqs = n_fft // 2 + 1
    fftfreqs = np.linspace(0.0, sr / 2.0, n_freqs, dtype=np.float64)
    min_mel = float(hz_to_mel(fmin))
    max_mel = float(hz_to_mel(fmax))
    mel_f = mel_to_hz(np.linspace(min_mel, max_mel, n_mels + 2))
    fdiff = np.diff(mel_f)
    ramps = mel_f[:, None] - fftfreqs[None, :]
    weights = np.zeros((n_mels, n_freqs), dtype=np.float64)
    for i in range(n_mels):
        lower = -ramps[i] / fdiff[i]
        upper = ramps[i + 2] / fdiff[i + 1]
        weights[i] = np.maximum(0.0, np.minimum(lower, upper))
    enorm = 2.0 / (mel_f[2 : n_mels + 2] - mel_f[:n_mels])
    weights *= enorm[:, None]
    return weights.astype(np.float32)


class StreamingMelExtractor:
    """Exact log-mel extractor matching NemotronAsrStreamingFeatureExtractor (no torch required)."""

    def __init__(
        self,
        *,
        sample_rate_hz: int = 16000,
        n_fft: int = 512,
        win_length: int = 400,
        hop_length: int = 160,
        num_mel_bins: int = 128,
        preemphasis: float = 0.97,
        mel_filters: np.ndarray | None = None,
    ) -> None:
        self.sample_rate_hz = int(sample_rate_hz)
        self.n_fft = int(n_fft)
        self.half_window_samples = self.n_fft // 2
        self.win_length_samples = int(win_length)
        self.hop_length_samples = int(hop_length)
        self.num_mel_bins = int(num_mel_bins)
        self.preemphasis = float(preemphasis)

        # torch.hann_window(win_length, periodic=False), centered inside n_fft
        hann = (
            0.5
            * (
                1.0
                - np.cos(
                    2.0
                    * np.pi
                    * np.arange(self.win_length_samples, dtype=np.float64)
                    / (self.win_length_samples - 1)
                )
            )
        ).astype(np.float32)
        pad_left = (self.n_fft - self.win_length_samples) // 2
        pad_right = self.n_fft - self.win_length_samples - pad_left
        self.padded_window = np.pad(hann, (pad_left, pad_right), mode="constant").astype(
            np.float32
        )

        if mel_filters is not None:
            self.mel_filters = np.asarray(mel_filters, dtype=np.float32)
        else:
            self.mel_filters = _slaney_mel_filterbank(
                sr=self.sample_rate_hz,
                n_fft=self.n_fft,
                n_mels=self.num_mel_bins,
                fmin=0.0,
                fmax=self.sample_rate_hz / 2.0,
            )

    @classmethod
    def from_encoder_dir(cls, encoder_dir: str | Path) -> StreamingMelExtractor:
        d = Path(encoder_dir)
        mel_npy = d / "mel_filters.npy"
        mel_filters = np.load(mel_npy) if mel_npy.is_file() else None
        proc_path = d / "processor_config.json"
        fe: dict[str, Any] = {}
        if proc_path.is_file():
            raw = json.loads(proc_path.read_text(encoding="utf-8"))
            fe = raw.get("feature_extractor", raw)
        elif (d / "preprocessor_config.json").is_file():
            fe = json.loads((d / "preprocessor_config.json").read_text(encoding="utf-8"))
        return cls(
            sample_rate_hz=int(fe.get("sampling_rate", 16000)),
            n_fft=int(fe.get("n_fft", 512)),
            win_length=int(fe.get("win_length", 400)),
            hop_length=int(fe.get("hop_length", 160)),
            num_mel_bins=int(fe.get("feature_size", 128)),
            preemphasis=float(fe.get("preemphasis", 0.97) or 0.0),
            mel_filters=mel_filters,
        )

    def extract(self, waveform: np.ndarray, *, center: bool = True) -> np.ndarray:
        """Convert 1D [num_samples] float32 audio into [frames, num_mel_bins] float32 log-mel."""
        w = np.asarray(waveform, dtype=np.float32).reshape(-1)
        if self.preemphasis != 0.0 and w.size > 0:
            x = np.empty_like(w)
            x[0] = w[0]
            if w.size > 1:
                x[1:] = w[1:] - self.preemphasis * w[:-1]
        else:
            x = w

        if center:
            x = np.pad(x, (self.half_window_samples, self.half_window_samples), mode="constant")

        n_frames = 1 + (x.shape[0] - self.n_fft) // self.hop_length_samples
        if n_frames <= 0:
            return np.zeros((0, self.num_mel_bins), dtype=np.float32)

        stride = x.strides[0]
        frames = np.lib.stride_tricks.as_strided(
            x,
            shape=(n_frames, self.n_fft),
            strides=(self.hop_length_samples * stride, stride),
        )
        windowed = frames * self.padded_window[None, :]
        spec = np.fft.rfft(windowed, n=self.n_fft, axis=-1)
        power = (spec.real.astype(np.float32) ** 2) + (spec.imag.astype(np.float32) ** 2)
        mel = power @ self.mel_filters.T  # [n_frames, n_mels]
        return np.log(mel + LOG_ZERO_GUARD_VALUE).astype(np.float32)


@dataclass(frozen=True)
class NemotronEncoderConfig:
    hidden_size: int = 1024
    num_hidden_layers: int = 24
    num_attention_heads: int = 8
    intermediate_size: int = 4096
    conv_kernel_size: int = 9
    subsampling_factor: int = 8
    subsampling_conv_channels: int = 256
    subsampling_conv_kernel_size: int = 3
    subsampling_conv_stride: int = 2
    num_mel_bins: int = 128
    sliding_window: int = 57
    attention_bias: bool = False
    convolution_bias: bool = False
    scale_input: bool = False
    max_position_embeddings: int = 5000

    @property
    def head_dim(self) -> int:
        return self.hidden_size // self.num_attention_heads

    @property
    def history_frames(self) -> int:
        return self.sliding_window - 1

    @property
    def subsampling_out_hidden_size(self) -> int:
        k = self.subsampling_conv_kernel_size
        s = self.subsampling_conv_stride
        total_pad = (k - 1) + (s - 1)
        out_f = self.num_mel_bins
        for _ in range(int(math.log2(self.subsampling_factor))):
            out_f = (out_f + total_pad - k) // s + 1
        return self.subsampling_conv_channels * out_f

    @classmethod
    def from_encoder_dir(cls, encoder_dir: str | Path) -> NemotronEncoderConfig:
        cfg_path = Path(encoder_dir) / "config.json"
        raw = json.loads(cfg_path.read_text(encoding="utf-8"))
        ec = raw.get("encoder_config", raw)
        return cls(
            hidden_size=int(ec.get("hidden_size", 1024)),
            num_hidden_layers=int(ec.get("num_hidden_layers", 24)),
            num_attention_heads=int(ec.get("num_attention_heads", 8)),
            intermediate_size=int(ec.get("intermediate_size", 4096)),
            conv_kernel_size=int(ec.get("conv_kernel_size", 9)),
            subsampling_factor=int(ec.get("subsampling_factor", 8)),
            subsampling_conv_channels=int(ec.get("subsampling_conv_channels", 256)),
            subsampling_conv_kernel_size=int(ec.get("subsampling_conv_kernel_size", 3)),
            subsampling_conv_stride=int(ec.get("subsampling_conv_stride", 2)),
            num_mel_bins=int(ec.get("num_mel_bins", 128)),
            sliding_window=int(ec.get("sliding_window", 57)),
            attention_bias=bool(ec.get("attention_bias", False)),
            convolution_bias=bool(ec.get("convolution_bias", False)),
            scale_input=bool(ec.get("scale_input", False)),
            max_position_embeddings=int(ec.get("max_position_embeddings", 5000)),
        )


@dataclass
class StreamingEncoderCache:
    """Mutable per-session FastConformer streaming KV and convolution cache."""

    key_states: list[mx.array]  # num_layers x [1, H, history_frames, D]
    value_states: list[mx.array]
    conv_states: dict[str, mx.array]  # subsampling.* [1, left_pad, F_pad, C], conv.* [1, left_pad, C]
    seen_frames: int = 0

    def clone(self) -> StreamingEncoderCache:
        return StreamingEncoderCache(
            key_states=[mx.array(k) for k in self.key_states],
            value_states=[mx.array(v) for v in self.value_states],
            conv_states={k: mx.array(v) for k, v in self.conv_states.items()},
            seen_frames=self.seen_frames,
        )


class CausalConv2dMLX(nn.Module):
    """Causal Conv2D in MLX NHWC layout matching NemotronAsrStreamingEncoderCausalConv2D."""

    def __init__(
        self,
        in_channels: int,
        out_channels: int,
        kernel_size: int,
        stride: int,
        groups: int,
        cache_key: str,
    ) -> None:
        super().__init__()
        self.in_channels = in_channels
        self.out_channels = out_channels
        self.kernel_size = kernel_size
        self.stride = stride
        self.groups = groups
        self.cache_key = cache_key
        self.left_pad = kernel_size - stride
        self.left_pad_init = kernel_size - 1
        self.freq_pad = (kernel_size - 1, stride - 1)
        # MLX conv2d weight layout: [C_out, Kh, Kw, C_in // groups]
        self.weight = mx.zeros((out_channels, kernel_size, kernel_size, in_channels // groups))
        self.bias = mx.zeros((out_channels,))

    def __call__(
        self,
        x: mx.array,
        conv_states: dict[str, mx.array],
        *,
        is_first_chunk: bool,
    ) -> mx.array:
        # x: [B, T, F, C]
        x = mx.pad(x, [(0, 0), (0, 0), self.freq_pad, (0, 0)])
        prev = conv_states[self.cache_key]
        padded = mx.concatenate([prev, x], axis=1)
        if self.left_pad > 0:
            conv_states[self.cache_key] = padded[:, -self.left_pad :, :, :]
        if is_first_chunk and self.left_pad_init > self.left_pad:
            extra = self.left_pad_init - self.left_pad
            padded = mx.pad(padded, [(0, 0), (extra, 0), (0, 0), (0, 0)])
        out = mx.conv2d(padded, self.weight, stride=(self.stride, self.stride), groups=self.groups)
        return out + self.bias


class PointwiseConv2dMLX(nn.Module):
    def __init__(self, in_channels: int, out_channels: int) -> None:
        super().__init__()
        self.weight = mx.zeros((out_channels, 1, 1, in_channels))
        self.bias = mx.zeros((out_channels,))

    def __call__(self, x: mx.array) -> mx.array:
        # 1x1 conv2d in NHWC is equivalent to matmul on last dim
        w = self.weight[:, 0, 0, :]  # [C_out, C_in]
        return mx.matmul(x, w.T) + self.bias


class SubsamplingLayerMLX(nn.Module):
    def __init__(self, cfg: NemotronEncoderConfig, layer_idx: int) -> None:
        super().__init__()
        c = cfg.subsampling_conv_channels
        self.depthwise_conv = CausalConv2dMLX(
            c,
            c,
            kernel_size=cfg.subsampling_conv_kernel_size,
            stride=cfg.subsampling_conv_stride,
            groups=c,
            cache_key=f"subsampling.{layer_idx}",
        )
        self.pointwise_conv = PointwiseConv2dMLX(c, c)

    def __call__(
        self, x: mx.array, conv_states: dict[str, mx.array], *, is_first_chunk: bool
    ) -> mx.array:
        x = self.depthwise_conv(x, conv_states, is_first_chunk=is_first_chunk)
        return self.pointwise_conv(x)


class SubsamplingConv2dMLX(nn.Module):
    def __init__(self, cfg: NemotronEncoderConfig) -> None:
        super().__init__()
        c = cfg.subsampling_conv_channels
        n_layers = int(math.log2(cfg.subsampling_factor))
        self.conv_in = CausalConv2dMLX(
            1,
            c,
            kernel_size=cfg.subsampling_conv_kernel_size,
            stride=cfg.subsampling_conv_stride,
            groups=1,
            cache_key="subsampling.0",
        )
        self.layers = [SubsamplingLayerMLX(cfg, i) for i in range(1, n_layers)]
        self.linear = nn.Linear(cfg.subsampling_out_hidden_size, cfg.hidden_size, bias=True)

    def __call__(
        self,
        input_features: mx.array,
        conv_states: dict[str, mx.array],
        *,
        is_first_chunk: bool,
    ) -> mx.array:
        # input_features: [B, T_mel, F_mel] -> [B, T_mel, F_mel, 1]
        x = input_features[..., None]
        x = nn.relu(self.conv_in(x, conv_states, is_first_chunk=is_first_chunk))
        for layer in self.layers:
            x = nn.relu(layer(x, conv_states, is_first_chunk=is_first_chunk))
        # Match PyTorch flatten order: (B, C, T, F).transpose(1, 2).reshape(B, T, C*F)
        b, t, f, c = x.shape
        x = mx.transpose(x, (0, 1, 3, 2)).reshape(b, t, c * f)
        return self.linear(x)


class ConformerFeedForwardMLX(nn.Module):
    def __init__(self, cfg: NemotronEncoderConfig) -> None:
        super().__init__()
        self.linear1 = nn.Linear(cfg.hidden_size, cfg.intermediate_size, bias=cfg.attention_bias)
        self.linear2 = nn.Linear(cfg.intermediate_size, cfg.hidden_size, bias=cfg.attention_bias)

    def __call__(self, x: mx.array) -> mx.array:
        return self.linear2(nn.silu(self.linear1(x)))


class ConformerAttentionMLX(nn.Module):
    def __init__(self, cfg: NemotronEncoderConfig, layer_idx: int) -> None:
        super().__init__()
        self.layer_idx = layer_idx
        self.num_heads = cfg.num_attention_heads
        self.head_dim = cfg.head_dim
        self.scaling = self.head_dim**-0.5
        self.history_frames = cfg.history_frames

        self.q_proj = nn.Linear(cfg.hidden_size, cfg.hidden_size, bias=cfg.attention_bias)
        self.k_proj = nn.Linear(cfg.hidden_size, cfg.hidden_size, bias=cfg.attention_bias)
        self.v_proj = nn.Linear(cfg.hidden_size, cfg.hidden_size, bias=cfg.attention_bias)
        self.o_proj = nn.Linear(cfg.hidden_size, cfg.hidden_size, bias=cfg.attention_bias)
        self.relative_k_proj = nn.Linear(cfg.hidden_size, cfg.hidden_size, bias=False)
        self.bias_u = mx.zeros((self.num_heads, self.head_dim))
        self.bias_v = mx.zeros((self.num_heads, self.head_dim))
        self._relative_cache: tuple[mx.array, mx.array, mx.array] | None = None

    def _relative_keys(self, pos_emb: mx.array) -> mx.array:
        # The encoder reuses one position table for every fixed-size chunk.
        # Keep only its most recent projection, independent of microphone state.
        if self.training:
            return self.relative_k_proj(pos_emb)
        cached = self._relative_cache
        weight = self.relative_k_proj.weight
        if cached is not None and cached[0] is pos_emb and cached[1] is weight:
            return cached[2]
        keys = self.relative_k_proj(pos_emb)
        self._relative_cache = (pos_emb, weight, keys)
        return keys

    @staticmethod
    def _rel_shift(scores: mx.array) -> mx.array:
        b, h, q_len, pos_len = scores.shape
        scores = mx.pad(scores, [(0, 0), (0, 0), (0, 0), (1, 0)])
        scores = scores.reshape(b, h, pos_len + 1, q_len)
        scores = scores[:, :, 1:, :].reshape(b, h, q_len, pos_len)
        return scores

    def __call__(
        self,
        hidden_states: mx.array,
        pos_emb: mx.array,
        attn_mask: mx.array,
        cache: StreamingEncoderCache,
    ) -> mx.array:
        b, t, _ = hidden_states.shape
        q = self.q_proj(hidden_states).reshape(b, t, self.num_heads, self.head_dim).transpose(0, 2, 1, 3)
        k = self.k_proj(hidden_states).reshape(b, t, self.num_heads, self.head_dim).transpose(0, 2, 1, 3)
        v = self.v_proj(hidden_states).reshape(b, t, self.num_heads, self.head_dim).transpose(0, 2, 1, 3)

        k_all = mx.concatenate([cache.key_states[self.layer_idx], k], axis=2)
        v_all = mx.concatenate([cache.value_states[self.layer_idx], v], axis=2)
        cache.key_states[self.layer_idx] = k_all[:, :, -self.history_frames :, :]
        cache.value_states[self.layer_idx] = v_all[:, :, -self.history_frames :, :]

        total_k = k_all.shape[2]
        q_u = q + self.bias_u[None, :, None, :]
        q_v = q + self.bias_v[None, :, None, :]

        rel_k = self._relative_keys(pos_emb).reshape(b, -1, self.num_heads, self.head_dim)
        # matrix_bd: [B, H, T, 2*L-1] -> rel_shift -> [B, H, T, total_k]
        matrix_bd = mx.matmul(q_v, rel_k.transpose(0, 2, 3, 1))
        matrix_bd = self._rel_shift(matrix_bd)[..., :total_k] * self.scaling

        matrix_ac = mx.matmul(q_u, k_all.transpose(0, 1, 3, 2)) * self.scaling
        scores = matrix_ac + matrix_bd
        scores = mx.where(attn_mask, scores, mx.array(-1e9, dtype=scores.dtype))
        weights = mx.softmax(scores.astype(mx.float32), axis=-1).astype(q.dtype)
        out = mx.matmul(weights, v_all)  # [B, H, T, D]
        out = out.transpose(0, 2, 1, 3).reshape(b, t, -1)
        return self.o_proj(out)


class ConformerConvModuleMLX(nn.Module):
    def __init__(self, cfg: NemotronEncoderConfig, layer_idx: int) -> None:
        super().__init__()
        c = cfg.hidden_size
        k = cfg.conv_kernel_size
        self.cache_key = f"conv.{layer_idx}"
        self.left_pad = k - 1
        self.groups = c
        self.has_bias = cfg.convolution_bias

        # Store Conv1d weights in MLX NLC layout [C_out, K, C_in // groups]
        self.pointwise_conv1_weight = mx.zeros((2 * c, 1, c))
        self.pointwise_conv1_bias = mx.zeros((2 * c,)) if self.has_bias else None
        self.depthwise_conv_weight = mx.zeros((c, k, 1))
        self.depthwise_conv_bias = mx.zeros((c,)) if self.has_bias else None
        self.norm = nn.LayerNorm(c)
        self.pointwise_conv2_weight = mx.zeros((c, 1, c))
        self.pointwise_conv2_bias = mx.zeros((c,)) if self.has_bias else None

    def __call__(self, x: mx.array, conv_states: dict[str, mx.array]) -> mx.array:
        # x: [B, T, C]
        h = mx.matmul(x, self.pointwise_conv1_weight[:, 0, :].T)
        if self.pointwise_conv1_bias is not None:
            h = h + self.pointwise_conv1_bias
        a, b = mx.split(h, 2, axis=-1)
        h = a * mx.sigmoid(b)

        prev = conv_states[self.cache_key]  # [B, left_pad, C]
        padded = mx.concatenate([prev, h], axis=1)
        if self.left_pad > 0:
            conv_states[self.cache_key] = padded[:, -self.left_pad :, :]
        h = mx.conv1d(padded, self.depthwise_conv_weight, stride=1, groups=self.groups)
        if self.depthwise_conv_bias is not None:
            h = h + self.depthwise_conv_bias

        h = nn.silu(self.norm(h))
        h = mx.matmul(h, self.pointwise_conv2_weight[:, 0, :].T)
        if self.pointwise_conv2_bias is not None:
            h = h + self.pointwise_conv2_bias
        return h


class ConformerBlockMLX(nn.Module):
    def __init__(self, cfg: NemotronEncoderConfig, layer_idx: int) -> None:
        super().__init__()
        self.feed_forward1 = ConformerFeedForwardMLX(cfg)
        self.self_attn = ConformerAttentionMLX(cfg, layer_idx)
        self.conv = ConformerConvModuleMLX(cfg, layer_idx)
        self.feed_forward2 = ConformerFeedForwardMLX(cfg)

        self.norm_feed_forward1 = nn.LayerNorm(cfg.hidden_size)
        self.norm_self_att = nn.LayerNorm(cfg.hidden_size)
        self.norm_conv = nn.LayerNorm(cfg.hidden_size)
        self.norm_feed_forward2 = nn.LayerNorm(cfg.hidden_size)
        self.norm_out = nn.LayerNorm(cfg.hidden_size)

    def __call__(
        self,
        x: mx.array,
        pos_emb: mx.array,
        attn_mask: mx.array,
        cache: StreamingEncoderCache,
    ) -> mx.array:
        x = x + 0.5 * self.feed_forward1(self.norm_feed_forward1(x))
        x = x + self.self_attn(self.norm_self_att(x), pos_emb, attn_mask, cache)
        x = x + self.conv(self.norm_conv(x), cache.conv_states)
        x = x + 0.5 * self.feed_forward2(self.norm_feed_forward2(x))
        return self.norm_out(x)


class NemotronFastConformerMLX(nn.Module):
    """Pure-MLX Nemotron-3.5-0.6B streaming FastConformer encoder."""

    def __init__(self, cfg: NemotronEncoderConfig) -> None:
        super().__init__()
        self.cfg = cfg
        self.input_scale = math.sqrt(cfg.hidden_size) if cfg.scale_input else 1.0
        self.subsampling = SubsamplingConv2dMLX(cfg)
        self.layers = [ConformerBlockMLX(cfg, i) for i in range(cfg.num_hidden_layers)]

        inv_freq = 1.0 / (
            10000.0
            ** (np.arange(0, cfg.hidden_size, 2, dtype=np.float64) / cfg.hidden_size)
        )
        self._inv_freq = mx.array(inv_freq.astype(np.float32))
        self._pos_cache: dict[int, mx.array] = {}

    def _encode_positions(self, seq_length: int) -> mx.array:
        cached = self._pos_cache.get(seq_length)
        if cached is not None:
            return cached
        pos_ids = mx.arange(seq_length - 1, -seq_length, -1, dtype=mx.float32)  # [2L-1]
        freqs = pos_ids[:, None] * self._inv_freq[None, :]  # [2L-1, D/2]
        pos_emb = mx.stack([mx.sin(freqs), mx.cos(freqs)], axis=-1).reshape(
            1, 2 * seq_length - 1, self.cfg.hidden_size
        )
        mx.eval(pos_emb)
        self._pos_cache[seq_length] = pos_emb
        return pos_emb

    def _create_mask(
        self, seen_frames: int, chunk_frames: int, num_lookahead_tokens: int
    ) -> mx.array:
        hist = self.cfg.history_frames
        total_k = hist + chunk_frames
        cols = np.arange(total_k, dtype=np.int64)
        k_pos = seen_frames - hist + cols
        q_pos = seen_frames + np.arange(chunk_frames, dtype=np.int64)
        att_chunk = num_lookahead_tokens + 1
        # Match torch.div(..., rounding_mode='trunc'): valid keys all have k_pos >= 0
        q_chunk = np.trunc(q_pos / att_chunk).astype(np.int64)
        k_chunk = np.trunc(k_pos / att_chunk).astype(np.int64)
        diff = q_chunk[:, None] - k_chunk[None, :]
        mask = (k_pos >= 0)[None, :] & (diff >= 0) & (diff <= hist // att_chunk)
        return mx.array(mask[None, None, :, :])  # [1, 1, chunk_frames, total_k]

    def init_cache(self) -> StreamingEncoderCache:
        cfg = self.cfg
        hist = cfg.history_frames
        key_states = [
            mx.zeros((1, cfg.num_attention_heads, hist, cfg.head_dim), dtype=mx.float32)
            for _ in range(cfg.num_hidden_layers)
        ]
        value_states = [
            mx.zeros((1, cfg.num_attention_heads, hist, cfg.head_dim), dtype=mx.float32)
            for _ in range(cfg.num_hidden_layers)
        ]
        conv_states: dict[str, mx.array] = {}
        freq = cfg.num_mel_bins
        for conv2d in [self.subsampling.conv_in] + [l.depthwise_conv for l in self.subsampling.layers]:
            f_pad = freq + sum(conv2d.freq_pad)
            conv_states[conv2d.cache_key] = mx.zeros(
                (1, conv2d.left_pad, f_pad, conv2d.in_channels), dtype=mx.float32
            )
            freq = (f_pad - conv2d.kernel_size) // conv2d.stride + 1
        for i in range(cfg.num_hidden_layers):
            conv_states[f"conv.{i}"] = mx.zeros(
                (1, cfg.conv_kernel_size - 1, cfg.hidden_size), dtype=mx.float32
            )
        return StreamingEncoderCache(
            key_states=key_states,
            value_states=value_states,
            conv_states=conv_states,
            seen_frames=0,
        )

    def encode_chunk(
        self,
        mel_chunk: mx.array,
        cache: StreamingEncoderCache,
        *,
        is_first_chunk: bool,
        num_lookahead_tokens: int = 1,
    ) -> mx.array:
        """Encode one mel chunk [1, T_mel, 128] -> [1, T_enc, 1024] updating cache in place."""
        x = self.subsampling(mel_chunk, cache.conv_states, is_first_chunk=is_first_chunk)
        if self.input_scale != 1.0:
            x = x * self.input_scale
        chunk_frames = x.shape[1]
        attn_mask = self._create_mask(cache.seen_frames, chunk_frames, num_lookahead_tokens)
        pos_emb = self._encode_positions(self.cfg.history_frames + chunk_frames)
        for layer in self.layers:
            x = layer(x, pos_emb, attn_mask, cache)
        cache.seen_frames += chunk_frames
        return x

    @classmethod
    def from_pretrained(cls, encoder_dir: str | Path) -> NemotronFastConformerMLX:
        d = Path(encoder_dir).expanduser().resolve()
        cfg = NemotronEncoderConfig.from_encoder_dir(d)
        model = cls(cfg)

        mlx_weights = d / "encoder_mlx.safetensors"
        if mlx_weights.is_file():
            raw = mx.load(str(mlx_weights))
            model._load_mlx_dict(raw)
        else:
            raw = mx.load(str(d / "model.safetensors"))
            model._load_hf_dict(raw)
        mx.eval(model.parameters())
        return model

    def _load_mlx_dict(self, weights: dict[str, mx.array]) -> None:
        self.load_weights(list(weights.items()), strict=True)

    def _load_hf_dict(self, raw: dict[str, mx.array]) -> None:
        """Map HF Nemotron3_5AsrForRNNT encoder.* safetensors into MLX parameter layout."""
        mapped: list[tuple[str, mx.array]] = []
        for k, v in raw.items():
            if not k.startswith("encoder."):
                continue
            sk = k[len("encoder.") :]
            v = v.astype(mx.float32)

            # Conv2d weights: PyTorch (O, I, Kh, Kw) -> MLX (O, Kh, Kw, I)
            if sk in (
                "subsampling.conv_in.weight",
                *(f"subsampling.layers.{i}.depthwise_conv.weight" for i in range(len(self.subsampling.layers))),
                *(f"subsampling.layers.{i}.pointwise_conv.weight" for i in range(len(self.subsampling.layers))),
            ):
                v = mx.transpose(v, (0, 2, 3, 1))
                mapped.append((sk, v))
            # Conformer conv Conv1d weights: PyTorch (O, I, K) -> MLX (O, K, I)
            elif ".conv.pointwise_conv1.weight" in sk:
                mapped.append((sk.replace(".pointwise_conv1.weight", ".pointwise_conv1_weight"), mx.transpose(v, (0, 2, 1))))
            elif ".conv.pointwise_conv1.bias" in sk:
                mapped.append((sk.replace(".pointwise_conv1.bias", ".pointwise_conv1_bias"), v))
            elif ".conv.depthwise_conv.weight" in sk:
                mapped.append((sk.replace(".depthwise_conv.weight", ".depthwise_conv_weight"), mx.transpose(v, (0, 2, 1))))
            elif ".conv.depthwise_conv.bias" in sk:
                mapped.append((sk.replace(".depthwise_conv.bias", ".depthwise_conv_bias"), v))
            elif ".conv.pointwise_conv2.weight" in sk:
                mapped.append((sk.replace(".pointwise_conv2.weight", ".pointwise_conv2_weight"), mx.transpose(v, (0, 2, 1))))
            elif ".conv.pointwise_conv2.bias" in sk:
                mapped.append((sk.replace(".pointwise_conv2.bias", ".pointwise_conv2_bias"), v))
            else:
                mapped.append((sk, v))
        self.load_weights(mapped, strict=True)


@dataclass(frozen=True)
class SilencePrimeSnapshot:
    prime_frames: int
    cache: StreamingEncoderCache
    audio_tail: np.ndarray
    audio_base_samples: int
    mel_used_frames: int


@dataclass(frozen=True)
class PerceptionFrameResult:
    """Output for one 80 ms input PCM block."""

    encoder_frame: mx.array | None  # [1024] float32 or None while priming/buffering
    frame_index: int  # -1 if no frame emitted
    block_rms: float
    speech_probability: float
    is_listening_speech: bool
    is_talking_over_speech: bool
    mel_ms: float = 0.0
    conformer_ms: float = 0.0
    total_ms: float = 0.0


@dataclass
class PerceptionSession:
    """Per-session streaming audio buffer, FastConformer cache, and emitted frame queue."""

    cache: StreamingEncoderCache
    audio_buffer: np.ndarray
    audio_base_samples: int
    mel_used_frames: int
    ready_frames: deque[mx.array] = field(default_factory=deque)
    emitted_frame_count: int = 0
    # Share only the ONNX model. Window tails and recurrent state belong to the call.
    detector: speech.SpeechBlocks = field(default_factory=_speech_detector)

    @property
    def total_samples(self) -> int:
        return self.audio_base_samples + int(self.audio_buffer.shape[0])


class MLXPerceptionStage:
    """Streaming Stage 0 Perception matching AmphionLive V4.3 ([56, 1], 76-frame prime, lag=1)."""

    def __init__(
        self,
        encoder: NemotronFastConformerMLX,
        mel_extractor: StreamingMelExtractor,
        *,
        encoder_prime_frames: int = 76,
        user_frame_lag: int = 1,
        num_lookahead_tokens: int = 1,
    ) -> None:
        self.encoder = encoder
        self.mel_extractor = mel_extractor
        self.subsampling_factor = encoder.cfg.subsampling_factor
        self.num_lookahead_tokens = int(num_lookahead_tokens)
        self.chunk_encoder_frames = self.num_lookahead_tokens + 1
        self.first_mel_frames = 1 + self.subsampling_factor * self.num_lookahead_tokens
        self.subsequent_mel_frames = self.subsampling_factor * self.chunk_encoder_frames
        self.user_frame_lag = int(user_frame_lag)
        self.encoder_prime_frames = int(encoder_prime_frames)
        self.silence_prime = self._build_silence_prime(self.encoder_prime_frames)

    @classmethod
    def from_model_dir(
        cls,
        encoder_dir: str | Path,
        *,
        encoder_prime_frames: int = 76,
        user_frame_lag: int = 1,
        num_lookahead_tokens: int = 1,
        quantize_bits: int | None = None,
        quantize_group_size: int = 64,
    ) -> MLXPerceptionStage:
        encoder = NemotronFastConformerMLX.from_pretrained(encoder_dir)
        if quantize_bits in (4, 8):
            nn.quantize(encoder, group_size=quantize_group_size, bits=int(quantize_bits))
            mx.eval(encoder.parameters())
        encoder.eval()
        mel_extractor = StreamingMelExtractor.from_encoder_dir(encoder_dir)
        return cls(
            encoder,
            mel_extractor,
            encoder_prime_frames=encoder_prime_frames,
            user_frame_lag=user_frame_lag,
            num_lookahead_tokens=num_lookahead_tokens,
        )

    def _build_silence_prime(self, prime_frames: int) -> SilencePrimeSnapshot | None:
        if prime_frames <= 0:
            return None
        if prime_frames % self.chunk_encoder_frames != 0:
            raise ValueError("encoder_prime_frames must be a multiple of chunk_encoder_frames")

        cache = self.encoder.init_cache()
        audio_buffer = np.zeros(prime_frames * FRAME_SAMPLES, dtype=np.float32)
        audio_base = 0
        mel_used = 0
        produced = 0

        while True:
            is_first = mel_used == 0
            chunk_mels = self.first_mel_frames if is_first else self.subsequent_mel_frames
            mel_end = mel_used + chunk_mels
            req_samples = (
                (mel_end - 1) * self.mel_extractor.hop_length_samples
                + self.mel_extractor.half_window_samples
            )
            if audio_base + audio_buffer.shape[0] < req_samples:
                break
            seg_start = max(
                0, (mel_used - MEL_OVERLAP_FRAMES) * self.mel_extractor.hop_length_samples
            )
            seg_first_mel = seg_start // self.mel_extractor.hop_length_samples
            segment = audio_buffer[seg_start - audio_base : req_samples - audio_base]
            mel = self.mel_extractor.extract(segment, center=True)
            mel_slice = mel[mel_used - seg_first_mel : mel_end - seg_first_mel]
            encoded = self.encoder.encode_chunk(
                mx.array(mel_slice[None, :, :]),
                cache,
                is_first_chunk=is_first,
                num_lookahead_tokens=self.num_lookahead_tokens,
            )
            mx.eval(encoded, cache.key_states, cache.value_states, list(cache.conv_states.values()))
            produced += int(encoded.shape[1])
            mel_used = mel_end
            keep_from = max(
                0, (mel_used - MEL_OVERLAP_FRAMES) * self.mel_extractor.hop_length_samples
            )
            drop = keep_from - audio_base
            if drop > 0:
                audio_buffer = audio_buffer[drop:]
                audio_base += drop

        if produced != prime_frames:
            raise RuntimeError(f"Silence prime expected {prime_frames} frames, got {produced}")

        return SilencePrimeSnapshot(
            prime_frames=prime_frames,
            cache=cache,
            audio_tail=audio_buffer.copy(),
            audio_base_samples=audio_base,
            mel_used_frames=mel_used,
        )

    def new_session(self) -> PerceptionSession:
        lag_silence = np.zeros(self.user_frame_lag * FRAME_SAMPLES, dtype=np.float32)
        if self.silence_prime is not None:
            buf = np.concatenate([self.silence_prime.audio_tail.copy(), lag_silence])
            return PerceptionSession(
                cache=self.silence_prime.cache.clone(),
                audio_buffer=buf,
                audio_base_samples=self.silence_prime.audio_base_samples,
                mel_used_frames=self.silence_prime.mel_used_frames,
            )
        return PerceptionSession(
            cache=self.encoder.init_cache(),
            audio_buffer=lag_silence,
            audio_base_samples=0,
            mel_used_frames=0,
        )

    def _has_ready_chunk(self, session: PerceptionSession) -> bool:
        chunk_mels = (
            self.first_mel_frames
            if session.mel_used_frames == 0
            else self.subsequent_mel_frames
        )
        mel_end = session.mel_used_frames + chunk_mels
        req_samples = (
            (mel_end - 1) * self.mel_extractor.hop_length_samples
            + self.mel_extractor.half_window_samples
        )
        return session.total_samples >= req_samples

    def step_block(
        self,
        session: PerceptionSession,
        pcm_f32: np.ndarray,
    ) -> PerceptionFrameResult:
        """Process one 80 ms (1280-sample) float32 16 kHz mono block."""
        t0 = time.perf_counter()
        block = np.asarray(pcm_f32, dtype=np.float32).reshape(-1)
        if block.shape[0] != FRAME_SAMPLES:
            raise ValueError(f"Expected {FRAME_SAMPLES} samples (80 ms), got {block.shape[0]}")

        # Exactly one 80 ms input block. The encoder's silence prime and
        # alignment padding must never advance the microphone detector.
        [(probability, block_rms)] = session.detector.push(block)

        session.audio_buffer = np.concatenate([session.audio_buffer, block])
        mel_ms = 0.0
        conformer_ms = 0.0

        while self._has_ready_chunk(session):
            is_first = session.mel_used_frames == 0
            chunk_mels = self.first_mel_frames if is_first else self.subsequent_mel_frames
            mel_end = session.mel_used_frames + chunk_mels
            req_samples = (
                (mel_end - 1) * self.mel_extractor.hop_length_samples
                + self.mel_extractor.half_window_samples
            )
            seg_start = max(
                0,
                (session.mel_used_frames - MEL_OVERLAP_FRAMES)
                * self.mel_extractor.hop_length_samples,
            )
            seg_first_mel = seg_start // self.mel_extractor.hop_length_samples
            slice_start = session.mel_used_frames - seg_first_mel
            slice_end = mel_end - seg_first_mel
            segment = session.audio_buffer[
                seg_start - session.audio_base_samples : req_samples - session.audio_base_samples
            ]

            t_mel = time.perf_counter()
            mel = self.mel_extractor.extract(segment, center=True)
            mel_slice = mel[slice_start:slice_end]
            mel_ms += (time.perf_counter() - t_mel) * 1000.0

            session.mel_used_frames = mel_end
            keep_from = max(
                0,
                (session.mel_used_frames - MEL_OVERLAP_FRAMES)
                * self.mel_extractor.hop_length_samples,
            )
            drop = keep_from - session.audio_base_samples
            if drop > 0:
                session.audio_buffer = session.audio_buffer[drop:]
                session.audio_base_samples += drop

            t_enc = time.perf_counter()
            encoded = self.encoder.encode_chunk(
                mx.array(mel_slice[None, :, :]),
                session.cache,
                is_first_chunk=is_first,
                num_lookahead_tokens=self.num_lookahead_tokens,
            )
            mx.eval(encoded)
            conformer_ms += (time.perf_counter() - t_enc) * 1000.0

            for i in range(int(encoded.shape[1])):
                session.ready_frames.append(encoded[0, i])

        if session.ready_frames:
            frame = session.ready_frames.popleft()
            frame_idx = session.emitted_frame_count
            session.emitted_frame_count += 1
        else:
            frame = None
            frame_idx = -1

        total_ms = (time.perf_counter() - t0) * 1000.0
        return PerceptionFrameResult(
            encoder_frame=frame,
            frame_index=frame_idx,
            block_rms=block_rms,
            speech_probability=probability,
            is_listening_speech=speech.listening(probability, block_rms),
            is_talking_over_speech=speech.talking_over(probability, block_rms),
            mel_ms=mel_ms,
            conformer_ms=conformer_ms,
            total_ms=total_ms,
        )

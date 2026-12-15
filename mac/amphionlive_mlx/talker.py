"""Pure-MLX Stage 2 Talker: native dots.tts (48 kHz) + pluggable mlx-audio Flash TTS.

Pure-MLX dots.tts implements the complete continuous flow-matching TTS stack:
- DotsQwen2MLX (Qwen2-1.5B, fp16/bf16 or 4-bit/8-bit quantized)
- DotsCoreProjectionsMLX (hidden_proj, latent_proj, coordinate_proj, xvec_proj, eos_proj)
- PatchEncoderMLX (24-layer causal transformer + causal downsample conv1d with KV cache)
- DiTMLX (18-layer flow-matching DiT with CFG, configurable ODE steps 10/6/4, cached KV)
- StreamingVocoderMLX (48 kHz AudioVAE decoder: ResidualLSTM + 6-stage causal HiFi-GAN/SnakeBeta)
- Voice conditioning cache (precomputed .npy speaker embeddings + runtime fallback)
- 160 ms LeadSilenceTrimmer, spoken number normalization, and instant yield abort.

Also provides MlxAudioTalkerBackend (--talker-backend mlx-audio) for ultra-low-latency
pluggable Flash TTS on Apple Silicon via mlx-audio.
"""

from __future__ import annotations

import json
import logging
import math
import re
import time
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

import mlx.core as mx
import mlx.nn as nn
import numpy as np
from scipy.signal import resample_poly
from transformers import AddedToken, AutoTokenizer

from .spec import DEFAULT_VOICE, FRAME_DURATION_MS

logger = logging.getLogger(__name__)

TTS_INTERLEAVE_PREFIX = "[流式语音合成]"
DOTS_YIELD_TOKEN = "<|audio_gen_yield|>"
TEXT_COND_END_TOKEN = "<|text_cond_end|>"
DOTS_SAMPLE_RATE_HZ = 48000
SPEAKER_SAMPLE_RATE_HZ = 16000
FRAMES_PER_PATCH = 2
PATCH_DURATION_MS = 160
PCM16_OUTPUT_SCALE = 32767.0
PCM16_SAMPLE_BYTES = 2
DEFAULT_SPEECH_DELAY_FRAMES = 1
DEFAULT_SPEAKER_SCALE = 1.5
DEFAULT_GUIDANCE_SCALE = 1.2
DEFAULT_ODE_STEPS = 10
DEFAULT_EOS_THRESHOLD = 0.8
DEFAULT_INITIAL_SILENCE_PATCHES = 1
DEFAULT_LEAD_TRIM_MS = 160
DEFAULT_MAX_PATCHES = 500
DEFAULT_REPLY_GAP_MS = 200
LEAD_SILENCE_THRESHOLD = 0.002
LEAD_PREROLL_DIVISOR = 50
SNAKE_EPS = 1e-9

FLASH_CLAUSE_BOUNDARY = re.compile(r"[.!?,;:\u3002\uff01\uff1f\uff0c\uff1b\uff1a\n]")

# ---------------------------------------------------------------------------
# Number-to-spoken-words normalization & word boundary helpers
# ---------------------------------------------------------------------------

_CJK_RE = re.compile(r"[\u3400-\u9fff]")
_EN_OPERATORS = {"+": "plus", "×": "times", "÷": "divided by", "=": "equals"}
# Match the native Talker's hold for a pending operator, including ordinals that may grow into identifiers.
_OPERATOR_TAIL_RE = re.compile(r"(?<=[\w%℃℉])[ \t]*([+×÷=])[ \t]*(?:\d[\d,]*(?:st?|nd?|rd?|th?))?\Z")
_NUM_RE = re.compile(
    r"(?P<cur>[$\u20ac\u00a3\u00a5])?(?P<num>\d+(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)"
    r"(?P<scale> (?:thousand|million|billion|trillion)\b)?"
    r"(?:(?P<time>:\d{2})|(?P<ord>st|nd|rd|th)\b|(?P<pct>\s?%)|(?P<deg>\s?\u00b0\s?[CF])\b)?"
)
_RANGE_RE = re.compile(r"\s?[-\u2013~]\s?(?=[$\u20ac\u00a3\u00a5]?\d)")
_GROW_TAIL_RE = re.compile(
    r"(?:[$\u20ac\u00a3\u00a5]?\d[\d,.:]*(?:\s?[-\u2013~]\s?[$\u20ac\u00a3\u00a5]?[\d,.:]*)?(?:\s?\u00b0\s?[CF]?)?|[$\u20ac\u00a3\u00a5])$"
)
_SCALE_TAIL_RE = re.compile(r"[$\u20ac\u00a3\u00a5]?\d[\d,.]* ([a-z]{0,9})$")
_SCALE_WORDS = ("thousand", "million", "billion", "trillion")
_EN_ONES = (
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
    "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
    "seventeen", "eighteen", "nineteen",
)
_EN_TENS = ("", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety")
_EN_SCALES = ((10**12, "trillion"), (10**9, "billion"), (10**6, "million"), (1000, "thousand"))
_EN_ORD = {"one": "first", "two": "second", "three": "third", "five": "fifth", "eight": "eighth", "nine": "ninth", "twelve": "twelfth"}
_EN_CUR = {"$": ("dollar", "dollars", "cent", "cents"), "\u20ac": ("euro", "euros", "cent", "cents"), "\u00a3": ("pound", "pounds", "penny", "pence"), "\u00a5": ("yuan", "yuan", "fen", "fen")}
_ZH_DIGITS = "零一二三四五六七八九"
_ZH_CUR = {"$": "美元", "\u20ac": "欧元", "\u00a3": "英镑", "\u00a5": "元"}
_ZH_TWO_CLS = "个只件位条次天年月岁本台张辆"


def _en_int(n: int) -> str:
    if n < 20:
        return _EN_ONES[n]
    if n < 100:
        r = n % 10
        return _EN_TENS[n // 10] if r == 0 else f"{_EN_TENS[n // 10]}-{_EN_ONES[r]}"
    if n < 1000:
        r = n % 100
        return f"{_EN_ONES[n // 100]} hundred" if r == 0 else f"{_EN_ONES[n // 100]} hundred {_en_int(r)}"
    for sv, sn in _EN_SCALES:
        if n >= sv:
            r = n % sv
            pref = f"{_en_int(n // sv)} {sn}"
            return pref if r == 0 else f"{pref} {_en_int(r)}"
    return str(n)


def _en_year(y: int) -> str:
    if 2000 <= y <= 2009:
        return "two thousand" if y == 2000 else f"two thousand {_EN_ONES[y - 2000]}"
    hi, lo = divmod(y, 100)
    hw = _en_int(hi)
    if lo == 0:
        return f"{hw} hundred"
    if lo < 10:
        return f"{hw} oh {_EN_ONES[lo]}"
    return f"{hw} {_en_int(lo)}"


def _en_ord(n: int) -> str:
    w = _en_int(n)
    head, _, last = w.rpartition(" ")
    lh, dash, lt = last.rpartition("-")
    base = lt if dash else last
    ow = _EN_ORD.get(base, f"{base[:-1]}ieth" if base.endswith("y") else f"{base}th")
    fl = f"{lh}-{ow}" if dash else ow
    return f"{head} {fl}" if head else fl


def _en_num(raw: str, *, allow_year: bool) -> str:
    whole, _, frac = raw.replace(",", "").partition(".")
    if len(whole) > 15:
        return " ".join(_EN_ONES[int(c)] for c in whole)
    if allow_year and not frac and "," not in raw and len(whole) == 4 and 1100 <= int(whole) <= 2099:
        w = _en_year(int(whole))
    else:
        w = _en_int(int(whole))
    return f"{w} point {' '.join(_EN_ONES[int(c)] for c in frac)}" if frac else w


def _zh_chunk(chunk: int) -> str:
    units = ("", "十", "百", "千")
    out, pz = "", False
    for p in range(3, -1, -1):
        d = (chunk // (10**p)) % 10
        if d != 0:
            if pz and out:
                out += "零"
            out += _ZH_DIGITS[d] + units[p]
            pz = False
        else:
            pz = True
    return out


def _zh_int(n: int) -> str:
    if n == 0:
        return "零"
    parts: list[str] = []
    big = ("", "万", "亿", "万亿")
    idx, rem = 0, n
    while rem > 0:
        rem, ch = divmod(rem, 10000)
        if ch != 0:
            ct = _zh_chunk(ch)
            if parts and ch < 1000:
                ct = "零" + ct
            parts.append(ct + big[idx])
        elif parts and not parts[-1].startswith("零"):
            parts.append("零")
        idx += 1
    txt = "".join(reversed(parts)).rstrip("零")
    return txt[1:] if txt.startswith("一十") else txt


def _zh_num(raw: str, following: str) -> str:
    whole, _, frac = raw.replace(",", "").partition(".")
    if following.startswith("年") and len(whole) == 4 and not frac:
        return "".join(_ZH_DIGITS[int(c)] for c in whole)
    if len(whole) > 12 or (len(whole) >= 7 and whole.startswith("1") and not frac and "," not in raw):
        return "".join(_ZH_DIGITS[int(c)] for c in whole)
    w = _zh_int(int(whole)) if len(whole) < 16 else "".join(_ZH_DIGITS[int(c)] for c in whole)
    if whole == "2" and not frac and following[:1] in _ZH_TWO_CLS:
        w = "两"
    return f"{w}点{''.join(_ZH_DIGITS[int(c)] for c in frac)}" if frac else w


def _fmt_match(m: re.Match[str], full: str, is_zh: bool) -> str:
    cur, raw = m.group("cur"), m.group("num")
    foll = full[m.end() : m.end() + 2]
    if is_zh:
        w = _zh_num(raw, foll)
        if m.group("pct"):
            return f"百分之{w}"
        if m.group("time"):
            mins = int(m.group("time")[1:])
            return f"{w}点" if mins == 0 else (f"{w}点零{_zh_int(mins)}分" if mins < 10 else f"{w}点{_zh_int(mins)}分")
        if m.group("deg"):
            return f"{w}{'摄氏度' if m.group('deg').strip().endswith('C') else '华氏度'}"
        return f"{w}{_ZH_CUR[cur] if cur else ''}"
    if m.group("time"):
        hrs = int(raw.replace(",", "").split(".")[0])
        mins = int(m.group("time")[1:])
        hw = _en_int(hrs)
        return hw if mins == 0 else (f"{hw} oh {_EN_ONES[mins]}" if mins < 10 else f"{hw} {_en_int(mins)}")
    if m.group("ord"):
        return _en_ord(int(raw.replace(",", "")))
    sc = m.group("scale") or ""
    if cur and sc:
        return f"{_en_num(raw, allow_year=False)}{sc} {_EN_CUR[cur][1]}"
    if cur:
        one, many, sone, smany = _EN_CUR[cur]
        whole, _, frac = raw.replace(",", "").partition(".")
        w = f"{_en_int(int(whole))} {one if whole == '1' else many}"
        if frac and len(frac) == 2 and int(frac) != 0:
            w = f"{w} and {_en_int(int(frac))} {sone if frac == '01' else smany}"
        return w
    w = _en_num(raw, allow_year=(not m.group("pct") and not m.group("deg") and not sc)) + sc
    if m.group("pct"):
        return f"{w} percent"
    if m.group("deg"):
        return f"{w} degrees {'Celsius' if m.group('deg').strip().endswith('C') else 'Fahrenheit'}"
    return w


def spoken_number_words(text: str) -> str:
    is_zh = bool(_CJK_RE.search(text))
    out: list[str] = []
    cur = 0
    matches = list(_NUM_RE.finditer(text))
    for i, m in enumerate(matches):
        if m.start() < cur:
            continue
        gl = m.start() > 0 and text[m.start() - 1].isalpha() and not is_zh
        gr = m.end() < len(text) and text[m.end()].isalpha() and not is_zh and not m.group("ord")
        if gl or gr:
            continue
        # Only the gap between two accepted numbers is arithmetic.
        between = text[cur : m.start()]
        sign = between.strip(" \t") if cur and not is_zh else ""
        if sign in _EN_OPERATORS:
            left, _, right = between.partition(sign)
            between = (left or " ") + _EN_OPERATORS[sign] + (right or " ")
        out.append(between)
        w = _fmt_match(m, text, is_zh)
        se = m.end()
        nm = matches[i + 1] if i + 1 < len(matches) else None
        rg = _RANGE_RE.match(text, se)
        if nm is not None and rg is not None and rg.end() == nm.start():
            w = f"{w}{'到' if is_zh else ' to '}{_fmt_match(nm, text, is_zh)}"
            se = nm.end()
        if not is_zh and out and out[-1] and out[-1][-1].isdigit():
            w = f" {w}"
        out.append(w)
        cur = se
    out.append(text[cur:])
    return "".join(out)


def stable_text_length(text: str, finished: bool = False) -> int:
    if finished:
        return len(text)
    m = _GROW_TAIL_RE.search(text)
    if m is None:
        m = _SCALE_TAIL_RE.search(text)
        if m is not None and not any(w.startswith(m.group(1)) for w in _SCALE_WORDS):
            m = None
    start = m.start() if m is not None else len(text)
    op = _OPERATOR_TAIL_RE.search(text, 0, start)
    return op.start(1) if op and not _CJK_RE.search(text) else start


def is_cjk_char(ch: str) -> bool:
    return ("\u4e00" <= ch <= "\u9fff") or ("\u3400" <= ch <= "\u4dbf")


def is_word_boundary_after(text: str, end_offset: int) -> bool:
    rem = text[end_offset:]
    if any(not c.isalnum() for c in rem):
        return True
    if (
        end_offset > 0
        and not (text[end_offset - 1].isascii() and text[end_offset - 1].isalnum())
        and len(rem) >= 2
        and is_cjk_char(rem[0])
        and is_cjk_char(rem[1])
    ):
        return True
    return False


def resample_audio_np(wave: np.ndarray, orig_sr: int, target_sr: int) -> np.ndarray:
    x = np.asarray(wave, dtype=np.float32).reshape(-1)
    if x.size == 0 or orig_sr == target_sr:
        return x
    g = math.gcd(orig_sr, target_sr)
    return resample_poly(x, target_sr // g, orig_sr // g).astype(np.float32)


def waveform_to_pcm16_bytes(
    wave: np.ndarray, *, source_sr: int, target_sr: int
) -> bytes:
    x = resample_audio_np(wave, source_sr, target_sr)
    if x.size == 0:
        return b""
    return (np.clip(x, -1.0, 1.0) * PCM16_OUTPUT_SCALE).astype("<i2").tobytes()


@dataclass
class LeadSilenceTrimmer:
    budget_samples: int
    sample_rate_hz: int = DOTS_SAMPLE_RATE_HZ
    trimmed_samples: int = 0
    is_voiced: bool = False

    def trim(self, wave: np.ndarray) -> np.ndarray | None:
        if self.budget_samples <= 0 or self.is_voiced:
            return wave
        rem = self.budget_samples - self.trimmed_samples
        loud = np.flatnonzero(np.abs(wave) > LEAD_SILENCE_THRESHOLD)
        if loud.size == 0 and wave.size <= rem:
            self.trimmed_samples += int(wave.size)
            return None
        if loud.size > 0:
            first_loud = int(loud[0])
            preroll = self.sample_rate_hz // LEAD_PREROLL_DIVISOR
            cut = max(0, min(first_loud - preroll, rem))
        else:
            cut = 0
        self.trimmed_samples += cut
        self.is_voiced = True
        return wave[cut:]


# ---------------------------------------------------------------------------
# Pure-MLX dots.tts Architecture
# ---------------------------------------------------------------------------


def _rotate_half(x: mx.array) -> mx.array:
    half = x.shape[-1] // 2
    return mx.concatenate([-x[..., half:], x[..., :half]], axis=-1)


def _apply_rope(q: mx.array, k: mx.array, cos: mx.array, sin: mx.array) -> tuple[mx.array, mx.array]:
    # q, k: [B, H, T, D]; cos, sin: [B or 1, 1, T, D]
    return (q * cos + _rotate_half(q) * sin).astype(q.dtype), (
        k * cos + _rotate_half(k) * sin
    ).astype(k.dtype)


class DotsQwen2AttentionMLX(nn.Module):
    def __init__(
        self,
        hidden_size: int,
        num_heads: int,
        num_kv_heads: int,
    ) -> None:
        super().__init__()
        self.num_heads = num_heads
        self.num_kv_heads = num_kv_heads
        self.head_dim = hidden_size // num_heads
        self.scale = self.head_dim**-0.5
        self.q_proj = nn.Linear(hidden_size, num_heads * self.head_dim, bias=True)
        self.k_proj = nn.Linear(hidden_size, num_kv_heads * self.head_dim, bias=True)
        self.v_proj = nn.Linear(hidden_size, num_kv_heads * self.head_dim, bias=True)
        self.o_proj = nn.Linear(num_heads * self.head_dim, hidden_size, bias=False)

    def __call__(
        self,
        x: mx.array,
        cos: mx.array,
        sin: mx.array,
        cache: list[mx.array | None],
        layer_idx: int,
        mask: mx.array | str | None,
    ) -> mx.array:
        b, t, _ = x.shape
        q = self.q_proj(x).reshape(b, t, self.num_heads, self.head_dim).transpose(0, 2, 1, 3)
        k = self.k_proj(x).reshape(b, t, self.num_kv_heads, self.head_dim).transpose(0, 2, 1, 3)
        v = self.v_proj(x).reshape(b, t, self.num_kv_heads, self.head_dim).transpose(0, 2, 1, 3)
        q, k = _apply_rope(q, k, cos, sin)
        prev = cache[layer_idx]
        if prev is not None:
            k = mx.concatenate([prev[0], k], axis=2)
            v = mx.concatenate([prev[1], v], axis=2)
        cache[layer_idx] = (k, v)
        out = mx.fast.scaled_dot_product_attention(q, k, v, scale=self.scale, mask=mask)
        return self.o_proj(out.transpose(0, 2, 1, 3).reshape(b, t, -1))


class DotsQwen2MlpMLX(nn.Module):
    def __init__(self, hidden_size: int, intermediate_size: int) -> None:
        super().__init__()
        self.gate_proj = nn.Linear(hidden_size, intermediate_size, bias=False)
        self.up_proj = nn.Linear(hidden_size, intermediate_size, bias=False)
        self.down_proj = nn.Linear(intermediate_size, hidden_size, bias=False)

    def __call__(self, x: mx.array) -> mx.array:
        return self.down_proj(nn.silu(self.gate_proj(x)) * self.up_proj(x))


class DotsQwen2LayerMLX(nn.Module):
    def __init__(
        self,
        hidden_size: int,
        intermediate_size: int,
        num_heads: int,
        num_kv_heads: int,
        rms_norm_eps: float,
    ) -> None:
        super().__init__()
        self.input_layernorm = nn.RMSNorm(hidden_size, eps=rms_norm_eps)
        self.self_attn = DotsQwen2AttentionMLX(hidden_size, num_heads, num_kv_heads)
        self.post_attention_layernorm = nn.RMSNorm(hidden_size, eps=rms_norm_eps)
        self.mlp = DotsQwen2MlpMLX(hidden_size, intermediate_size)

    def __call__(
        self,
        x: mx.array,
        cos: mx.array,
        sin: mx.array,
        cache: list[Any],
        layer_idx: int,
        mask: mx.array | str | None,
    ) -> mx.array:
        x = x + self.self_attn(self.input_layernorm(x), cos, sin, cache, layer_idx, mask)
        return x + self.mlp(self.post_attention_layernorm(x))


class DotsQwen2MLX(nn.Module):
    """Pure-MLX Qwen2-1.5B backbone for dots.tts (supports fp16/bf16 or quantized weights)."""

    def __init__(self, llm_cfg: Mapping[str, Any], vocab_size: int) -> None:
        super().__init__()
        self.hidden_size = int(llm_cfg["hidden_size"])
        self.intermediate_size = int(llm_cfg["intermediate_size"])
        self.num_layers = int(llm_cfg["num_hidden_layers"])
        self.num_heads = int(llm_cfg["num_attention_heads"])
        self.num_kv_heads = int(llm_cfg["num_key_value_heads"])
        self.rms_norm_eps = float(llm_cfg.get("rms_norm_eps", 1e-6))
        self.rope_theta = float(llm_cfg.get("rope_theta", 1000000.0))
        self.head_dim = self.hidden_size // self.num_heads

        self.embed_tokens = nn.Embedding(vocab_size, self.hidden_size)
        self.layers = [
            DotsQwen2LayerMLX(
                self.hidden_size,
                self.intermediate_size,
                self.num_heads,
                self.num_kv_heads,
                self.rms_norm_eps,
            )
            for _ in range(self.num_layers)
        ]
        self.norm = nn.RMSNorm(self.hidden_size, eps=self.rms_norm_eps)
        inv_freq = 1.0 / (
            self.rope_theta ** (np.arange(0, self.head_dim, 2, dtype=np.float64) / self.head_dim)
        )
        self._inv_freq = mx.array(inv_freq.astype(np.float32))

    def init_cache(self) -> tuple[list[Any], int]:
        return [None] * self.num_layers, 0

    def __call__(
        self,
        inputs_embeds: mx.array,
        cache: list[Any],
        offset: int,
    ) -> tuple[mx.array, int]:
        t = int(inputs_embeds.shape[1])
        pos = mx.arange(offset, offset + t, dtype=mx.float32)
        freqs = pos[:, None] * self._inv_freq[None, :]
        angles = mx.concatenate([freqs, freqs], axis=-1)  # [T, D]
        cos = mx.cos(angles)[None, None, :, :].astype(inputs_embeds.dtype)
        sin = mx.sin(angles)[None, None, :, :].astype(inputs_embeds.dtype)
        mask: str | None = "causal" if t > 1 else None
        h = inputs_embeds
        for idx, layer in enumerate(self.layers):
            h = layer(h, cos, sin, cache, idx, mask)
        return self.norm(h), offset + t


class DotsCoreProjectionsMLX(nn.Module):
    def __init__(self, llm_hidden: int, dit_hidden: int, latent_dim: int, spk_dim: int) -> None:
        super().__init__()
        self.hidden_proj = nn.Linear(llm_hidden, dit_hidden)
        self.latent_proj = nn.Linear(latent_dim, dit_hidden)
        self.coordinate_proj = nn.Linear(latent_dim, dit_hidden)
        self.xvec_proj = [nn.Linear(spk_dim, dit_hidden), nn.LayerNorm(dit_hidden)]
        self.eos_proj = [nn.Linear(llm_hidden, llm_hidden), nn.SiLU(), nn.Linear(llm_hidden, 2)]

    def project_xvec(self, xvec: mx.array) -> mx.array:
        return self.xvec_proj[1](self.xvec_proj[0](xvec))

    def eos_probability(self, hidden_states: mx.array) -> float:
        h = self.eos_proj[0](hidden_states[:, -1:, :])
        h = nn.silu(h)
        logits = self.eos_proj[2](h).astype(mx.float32)
        probs = mx.softmax(logits, axis=-1)
        return float(probs[0, 0, 1].item())


class PatchEncoderLayerMLX(nn.Module):
    def __init__(self, hidden_size: int, num_heads: int, ffn_hidden: int) -> None:
        super().__init__()
        self.num_heads = num_heads
        self.head_dim = hidden_size // num_heads
        self.scale = self.head_dim**-0.5
        self.attn_norm = nn.RMSNorm(hidden_size)
        self.q_proj = nn.Linear(hidden_size, hidden_size, bias=False)
        self.k_proj = nn.Linear(hidden_size, hidden_size, bias=False)
        self.v_proj = nn.Linear(hidden_size, hidden_size, bias=False)
        self.o_proj = nn.Linear(hidden_size, hidden_size, bias=True)
        self.ffn_norm = nn.RMSNorm(hidden_size)
        self.fc1 = nn.Linear(hidden_size, ffn_hidden, bias=True)
        self.fc2 = nn.Linear(ffn_hidden, hidden_size, bias=True)

    def __call__(self, x: mx.array, cache: list[Any], layer_idx: int, mask: mx.array) -> mx.array:
        b, t, d = x.shape
        normed = self.attn_norm(x)
        q = self.q_proj(normed).reshape(b, t, self.num_heads, self.head_dim).transpose(0, 2, 1, 3)
        k = self.k_proj(normed).reshape(b, t, self.num_heads, self.head_dim).transpose(0, 2, 1, 3)
        v = self.v_proj(normed).reshape(b, t, self.num_heads, self.head_dim).transpose(0, 2, 1, 3)
        prev = cache[layer_idx]
        if prev is not None:
            k = mx.concatenate([prev[0], k], axis=2)
            v = mx.concatenate([prev[1], v], axis=2)
        cache[layer_idx] = (k, v)
        out = mx.fast.scaled_dot_product_attention(q, k, v, scale=self.scale, mask=mask)
        x = x + self.o_proj(out.transpose(0, 2, 1, 3).reshape(b, t, d))
        return x + self.fc2(nn.silu(self.fc1(self.ffn_norm(x))))


class PatchEncoderMLX(nn.Module):
    """24-layer causal PatchEncoder matching patch_encoder.* weights."""

    def __init__(self, cfg: Mapping[str, Any], llm_hidden: int) -> None:
        super().__init__()
        pe = cfg["PatchEncoder"]
        self.patch_size = int(cfg.get("patch_size", 4))
        self.latent_dim = int(cfg.get("latent_dim", 128))
        self.in_ds = 2
        self.out_ds = self.patch_size // self.in_ds
        self.hidden_size = int(pe["hidden_size"])
        self.num_layers = int(pe["num_layers"])
        self.num_heads = int(pe["num_heads"])
        self.ffn_hidden = int(pe["ffn_hidden_size"])

        # Causal Conv1d(128, 128, k=2, s=2) -> MLX weight (128, 2, 128)
        self.ds_weight = mx.zeros((self.latent_dim, self.in_ds, self.latent_dim))
        self.ds_bias = mx.zeros((self.latent_dim,))
        self.in_proj = nn.Linear(self.latent_dim, self.hidden_size, bias=True)
        self.layers = [
            PatchEncoderLayerMLX(self.hidden_size, self.num_heads, self.ffn_hidden)
            for _ in range(self.num_layers)
        ]
        self.out_proj = nn.Linear(self.hidden_size * self.out_ds, llm_hidden, bias=True)

    def init_state(self, dtype: mx.Dtype) -> dict[str, Any]:
        return {
            "conv_tail": mx.zeros((1, self.in_ds - 1, self.latent_dim), dtype=dtype),
            "kv": [None] * self.num_layers,
            "offset": 0,
        }

    def encode_patch(self, denorm_patch: mx.array, state: dict[str, Any]) -> mx.array:
        """Encode one [1, 4, 128] denormalized latent patch -> [1, 1, llm_hidden]."""
        dtype = self.in_proj.weight.dtype
        x = denorm_patch.astype(dtype)
        conv_in = mx.concatenate([state["conv_tail"], x], axis=1)  # [1, 5, 128]
        state["conv_tail"] = x[:, -(self.in_ds - 1) :, :]
        ds = mx.conv1d(conv_in, self.ds_weight, stride=self.in_ds) + self.ds_bias  # [1, 2, 128]
        h = self.in_proj(ds)  # [1, 2, 1024]

        offset = state["offset"]
        t = self.out_ds
        total_k = offset + t
        q_pos = mx.arange(offset, offset + t)[:, None]
        k_pos = mx.arange(total_k)[None, :]
        mask = k_pos <= q_pos  # [t, total_k] boolean

        for idx, layer in enumerate(self.layers):
            h = layer(h, state["kv"], idx, mask)
        state["offset"] = total_k
        return self.out_proj(h.reshape(1, 1, self.out_ds * self.hidden_size))


class TimestepEmbedderMLX(nn.Module):
    def __init__(self, hidden_size: int, freq_dim: int = 256) -> None:
        super().__init__()
        self.freq_dim = freq_dim
        self.fc1 = nn.Linear(freq_dim, hidden_size, bias=True)
        self.fc2 = nn.Linear(hidden_size, hidden_size, bias=True)
        half = freq_dim // 2
        freqs = np.exp(-math.log(10000.0) * np.arange(0, half, dtype=np.float64) / half)
        self._freqs = mx.array(freqs.astype(np.float32))

    def __call__(self, timesteps: mx.array) -> mx.array:
        angles = timesteps[:, None].astype(mx.float32) * self._freqs[None, :]
        emb = mx.concatenate([mx.cos(angles), mx.sin(angles)], axis=-1)
        dtype = self.fc1.weight.dtype
        return self.fc2(nn.silu(self.fc1(emb.astype(dtype))))


class DiTBlockMLX(nn.Module):
    def __init__(self, hidden_size: int, num_heads: int, ffn_hidden: int) -> None:
        super().__init__()
        self.num_heads = num_heads
        self.head_dim = hidden_size // num_heads
        self.scale = self.head_dim**-0.5
        self.q_proj = nn.Linear(hidden_size, hidden_size, bias=False)
        self.k_proj = nn.Linear(hidden_size, hidden_size, bias=False)
        self.v_proj = nn.Linear(hidden_size, hidden_size, bias=False)
        self.q_norm = nn.RMSNorm(self.head_dim)
        self.k_norm = nn.RMSNorm(self.head_dim)
        self.o_proj = nn.Linear(hidden_size, hidden_size, bias=True)
        self.fc1 = nn.Linear(hidden_size, ffn_hidden, bias=True)
        self.fc2 = nn.Linear(ffn_hidden, hidden_size, bias=True)
        self.adaln = nn.Linear(hidden_size, 6 * hidden_size, bias=True)
        self._compiled_pre: Any | None = None
        self._compiled_post: Any | None = None

    @staticmethod
    def _layer_norm_no_affine(x: mx.array, eps: float = 1e-5) -> mx.array:
        return mx.fast.layer_norm(x, weight=None, bias=None, eps=eps)

    def _pre_attn(
        self, x: mx.array, mod: mx.array, cos: mx.array, sin: mx.array
    ) -> tuple[mx.array, mx.array, mx.array, mx.array, mx.array, mx.array, mx.array]:
        b, q_len, d = x.shape
        m = mod.reshape(b, 6, d)
        shift_a, scale_a, gate_a = m[:, 0:1, :], m[:, 1:2, :], m[:, 2:3, :]
        shift_f, scale_f, gate_f = m[:, 3:4, :], m[:, 4:5, :], m[:, 5:6, :]
        normed = self._layer_norm_no_affine(x) * (1.0 + scale_a) + shift_a
        q = self.q_proj(normed).reshape(b, q_len, self.num_heads, self.head_dim).transpose(0, 2, 1, 3)
        k = self.k_proj(normed).reshape(b, q_len, self.num_heads, self.head_dim).transpose(0, 2, 1, 3)
        v = self.v_proj(normed).reshape(b, q_len, self.num_heads, self.head_dim).transpose(0, 2, 1, 3)
        q = self.q_norm(q)
        k = self.k_norm(k)
        q, k = _apply_rope(q, k, cos, sin)
        return q, k, v, gate_a, shift_f, scale_f, gate_f

    def _post_attn(
        self,
        x: mx.array,
        attn_out: mx.array,
        gate_a: mx.array,
        shift_f: mx.array,
        scale_f: mx.array,
        gate_f: mx.array,
    ) -> mx.array:
        b, q_len, d = x.shape
        attn_proj = self.o_proj(attn_out.transpose(0, 2, 1, 3).reshape(b, q_len, d))
        x = x + gate_a * attn_proj
        normed_f = self._layer_norm_no_affine(x) * (1.0 + scale_f) + shift_f
        ffn_out = self.fc2(nn.gelu_approx(self.fc1(normed_f)))
        return x + gate_f * ffn_out

    def enable_compile(self) -> None:
        if self._compiled_pre is None:
            self._compiled_pre = mx.compile(self._pre_attn)
            self._compiled_post = mx.compile(self._post_attn)

    def reset_compile(self) -> None:
        self._compiled_pre = None
        self._compiled_post = None

    def __call__(
        self,
        x: mx.array,
        mod: mx.array,
        cos: mx.array,
        sin: mx.array,
        hist_kv: tuple[mx.array, mx.array] | None,
        mask: mx.array,
        commit_len: int,
    ) -> tuple[mx.array, tuple[mx.array, mx.array] | None]:
        pre_fn = self._compiled_pre if self._compiled_pre is not None else self._pre_attn
        post_fn = self._compiled_post if self._compiled_post is not None else self._post_attn
        q, k, v, gate_a, shift_f, scale_f, gate_f = pre_fn(x, mod, cos, sin)

        if hist_kv is not None:
            k_all = mx.concatenate([hist_kv[0], k], axis=2)
            v_all = mx.concatenate([hist_kv[1], v], axis=2)
            if commit_len > 0:
                new_hist: tuple[mx.array, mx.array] | None = (
                    mx.concatenate([hist_kv[0], k[:, :, :commit_len, :]], axis=2),
                    mx.concatenate([hist_kv[1], v[:, :, :commit_len, :]], axis=2),
                )
            else:
                new_hist = hist_kv
        else:
            k_all, v_all = k, v
            new_hist = (k[:, :, :commit_len, :], v[:, :, :commit_len, :]) if commit_len > 0 else None

        attn_out = mx.fast.scaled_dot_product_attention(q, k_all, v_all, scale=self.scale, mask=mask)
        x = post_fn(x, attn_out, gate_a, shift_f, scale_f, gate_f)
        return x, new_hist


class DiTMLX(nn.Module):
    """18-layer flow-matching DiT with CFG, configurable ODE steps, and exact causal KV caching."""

    def __init__(self, cfg: Mapping[str, Any]) -> None:
        super().__init__()
        dc = cfg["DiT"]
        self.latent_dim = int(cfg.get("latent_dim", 128))
        self.patch_size = int(cfg.get("patch_size", 4))
        self.unit_length = 1 + self.patch_size  # 1 hidden + 4 latents = 5
        self.num_layers = int(dc["num_layers"])
        self.num_heads = int(dc["num_heads"])
        self.hidden_size = int(dc["hidden_size"])
        self.ffn_hidden = int(dc["ffn_hidden_size"])
        self.head_dim = self.hidden_size // self.num_heads
        self.rotary_theta = float(dc.get("rotary_theta", 10000.0))

        self.input_layer = nn.Linear(self.hidden_size, self.hidden_size, bias=True)
        self.time_embedder = TimestepEmbedderMLX(self.hidden_size)
        self.blocks = [
            DiTBlockMLX(self.hidden_size, self.num_heads, self.ffn_hidden)
            for _ in range(self.num_layers)
        ]
        self.final_adaln = nn.Linear(self.hidden_size, 2 * self.hidden_size, bias=True)
        self.output_linear = nn.Linear(self.hidden_size, self.latent_dim, bias=True)

        inv_freq = 1.0 / (
            self.rotary_theta ** (np.arange(0, self.head_dim, 2, dtype=np.float64) / self.head_dim)
        )
        self._inv_freq = mx.array(inv_freq.astype(np.float32))
        self._compile_enabled = True
        self._compiled_final: Any | None = None

    @property
    def act_dtype(self) -> mx.Dtype:
        # output_linear stays unquantized (fp16/bf16), even when inner block linears are 8-bit quantized.
        return self.output_linear.weight.dtype

    def _final_out(self, h: mx.array, f_shift: mx.array, f_scale: mx.array) -> mx.array:
        final_tok = h[:, -self.patch_size :, :]
        normed_final = mx.fast.layer_norm(final_tok, weight=None, bias=None, eps=1e-5)
        normed_final = normed_final * (1.0 + f_scale[:, None, :]) + f_shift[:, None, :]
        return self.output_linear(normed_final)

    def set_compile(self, enabled: bool) -> None:
        self._compile_enabled = enabled
        if enabled:
            for blk in self.blocks:
                blk.enable_compile()
            if self._compiled_final is None:
                self._compiled_final = mx.compile(self._final_out)
        else:
            for blk in self.blocks:
                blk.reset_compile()
            self._compiled_final = None

    def reset_compile(self) -> None:
        for blk in self.blocks:
            blk.reset_compile()
        self._compiled_final = None

    def compute_modulations(
        self, speaker_cond: mx.array | None, ode_steps: int
    ) -> tuple[list[list[mx.array]], list[tuple[mx.array, mx.array]]]:
        """Precompute per-ODE-step block and final adaLN modulations for [cond, uncond]."""
        dtype = self.act_dtype
        if speaker_cond is None:
            cond = mx.zeros((1, self.hidden_size), dtype=dtype)
        else:
            cond = speaker_cond.reshape(1, self.hidden_size).astype(dtype)
        branches = mx.concatenate([cond, mx.zeros_like(cond)], axis=0)  # [2, H]
        t_vals = mx.arange(ode_steps, dtype=mx.float32) / float(ode_steps)

        block_mods: list[list[mx.array]] = []
        final_mods: list[tuple[mx.array, mx.array]] = []
        for s in range(ode_steps):
            t_vec = self.time_embedder(mx.array([t_vals[s], t_vals[s]]))  # [2, H]
            c = nn.silu(t_vec + branches)
            block_mods.append([blk.adaln(c) for blk in self.blocks])
            f_shift, f_scale = mx.split(self.final_adaln(c), 2, axis=-1)
            final_mods.append((f_shift, f_scale))
        mx.eval(block_mods, final_mods)
        return block_mods, final_mods

    def init_state(self, speaker_cond: mx.array | None, ode_steps: int) -> dict[str, Any]:
        block_mods, final_mods = self.compute_modulations(speaker_cond, ode_steps)
        return {
            "ode_steps": ode_steps,
            "block_mods": block_mods,
            "final_mods": final_mods,
            # kv[ode_step][layer] = (k, v) with shape [2, num_heads, cached_len, head_dim]
            "kv": [[None] * self.num_layers for _ in range(ode_steps)],
        }

    def _rotary(self, start_pos: int, length: int, dtype: mx.Dtype) -> tuple[mx.array, mx.array]:
        pos = mx.arange(start_pos, start_pos + length, dtype=mx.float32)
        freqs = pos[:, None] * self._inv_freq[None, :]
        angles = mx.concatenate([freqs, freqs], axis=-1)
        return mx.cos(angles)[None, None, :, :].astype(dtype), mx.sin(angles)[None, None, :, :].astype(dtype)

    def decode_patch(
        self,
        fm_sequence: list[mx.array],
        fm_cfg_sequence: list[mx.array],
        coordinate_proj: nn.Linear,
        noise_patch: mx.array,
        state: dict[str, Any],
        *,
        guidance_scale: float = DEFAULT_GUIDANCE_SCALE,
    ) -> mx.array:
        """Run Euler ODE for one patch [1, 4, 128] with exact KV cache matching BatchedDiT."""
        dtype = self.act_dtype
        ode_steps = state["ode_steps"]
        dt = 1.0 / float(ode_steps)

        # fm_sequence entries: [hidden_0 (1), latent_0 (4), hidden_1 (1), ..., current_hidden (1)]
        fm_cat = mx.concatenate(fm_sequence, axis=1).astype(dtype)       # [1, L_fm, H]
        cfg_cat = mx.concatenate(fm_cfg_sequence, axis=1).astype(dtype)  # [1, L_fm, H]
        fm_len = int(fm_cat.shape[1])
        prefix_len = fm_len - 1
        has_prev = prefix_len > 0

        if has_prev:
            # Commit newly finalized previous unit (5 tokens) + current hidden (1 token)
            prev_start = prefix_len - self.unit_length
            ctx_cond = fm_cat[:, prev_start : prefix_len + 1, :]    # [1, 6, H]
            ctx_uncond = cfg_cat[:, prev_start : prefix_len + 1, :]  # [1, 6, H]
            ctx = mx.concatenate([ctx_cond, ctx_uncond], axis=0)     # [2, 6, H]
            commit_len = self.unit_length
            q_len = 2 * self.unit_length  # 10
            cos, sin = self._rotary(prev_start, q_len, dtype)
            # Attention mask over [cached_prefix (prev_start) + prev_unit (5) + cur_unit (5)]
            total_k = prev_start + q_len
            # Rows 0..4 (prev_unit): attend to 0..prev_start-1 AND causally to 0..4
            # Rows 5..9 (cur_unit): attend to ALL 0..total_k-1
            q_idx = mx.arange(q_len)[:, None]
            k_idx = mx.arange(total_k)[None, :]
            is_cur = q_idx >= self.unit_length
            mask = is_cur | (k_idx <= (prev_start + q_idx))
        else:
            ctx = mx.concatenate([fm_cat[:, :1, :], cfg_cat[:, :1, :]], axis=0)  # [2, 1, H]
            commit_len = 0
            q_len = self.unit_length  # 5
            cos, sin = self._rotary(0, q_len, dtype)
            mask = mx.ones((q_len, q_len), dtype=mx.bool_)

        latent = noise_patch.reshape(1, self.patch_size, self.latent_dim).astype(dtype)
        if self._compile_enabled and self._compiled_final is None:
            self.set_compile(True)
        final_fn = self._compiled_final if self._compiled_final is not None else self._final_out

        for s in range(ode_steps):
            proj_noise = coordinate_proj(latent)  # [1, 4, H]
            noise_2 = mx.broadcast_to(proj_noise, (2, self.patch_size, self.hidden_size))
            inp = mx.concatenate([ctx, noise_2], axis=1)  # [2, q_len, H]
            h = self.input_layer(inp)
            b_mods = state["block_mods"][s]
            f_shift, f_scale = state["final_mods"][s]
            kv_step = state["kv"][s]
            for li, blk in enumerate(self.blocks):
                h, kv_step[li] = blk(h, b_mods[li], cos, sin, kv_step[li], mask, commit_len)

            vel = final_fn(h, f_shift, f_scale)
            v_cond = vel[0:1]
            v_uncond = vel[1:2]
            guided = v_cond + guidance_scale * (v_cond - v_uncond)
            latent = latent + dt * guided

        return latent


# ---------------------------------------------------------------------------
# Pure-MLX 48 kHz StreamingVocoder (AudioVAE Decoder)
# ---------------------------------------------------------------------------


def _kaiser_sinc_filter1d(cutoff: float, half_width: float, kernel_size: int) -> np.ndarray:
    is_even = kernel_size % 2 == 0
    half_size = kernel_size // 2
    delta_freq = 4.0 * half_width
    attenuation = 2.285 * (half_size - 1) * math.pi * delta_freq + 7.95
    if attenuation > 50.0:
        beta = 0.1102 * (attenuation - 8.7)
    elif attenuation >= 21.0:
        beta = 0.5842 * (attenuation - 21.0) ** 0.4 + 0.07886 * (attenuation - 21.0)
    else:
        beta = 0.0
    window = np.kaiser(kernel_size, beta).astype(np.float64)
    time_axis = (
        np.arange(-half_size, half_size, dtype=np.float64) + 0.5
        if is_even
        else np.arange(kernel_size, dtype=np.float64) - half_size
    )
    if cutoff == 0.0:
        w = np.zeros_like(time_axis)
    else:
        w = 2.0 * cutoff * window * np.sinc(2.0 * cutoff * time_axis)
        w = w / w.sum()
    return w.astype(np.float32)  # [K]


class ResidualLstmMLX(nn.Module):
    """4-layer unidirectional LSTM with skip connection matching AudioVaeModel.dec_mi_layer[1]."""

    def __init__(self, dim: int, num_layers: int = 4, skip: bool = True) -> None:
        super().__init__()
        self.dim = dim
        self.num_layers = num_layers
        self.skip = skip
        self.weight_ih = [mx.zeros((4 * dim, dim)) for _ in range(num_layers)]
        self.weight_hh = [mx.zeros((4 * dim, dim)) for _ in range(num_layers)]
        self.bias_ih = [mx.zeros((4 * dim,)) for _ in range(num_layers)]
        self.bias_hh = [mx.zeros((4 * dim,)) for _ in range(num_layers)]

    def init_state(self, dtype: mx.Dtype = mx.float32) -> tuple[list[mx.array], list[mx.array]]:
        hs = [mx.zeros((1, self.dim), dtype=dtype) for _ in range(self.num_layers)]
        cs = [mx.zeros((1, self.dim), dtype=dtype) for _ in range(self.num_layers)]
        return hs, cs

    def __call__(
        self, x: mx.array, state: tuple[list[mx.array], list[mx.array]]
    ) -> tuple[mx.array, tuple[list[mx.array], list[mx.array]]]:
        # x: [1, T, dim] (T = 4 per patch)
        hs, cs = list(state[0]), list(state[1])
        t_steps = int(x.shape[1])
        cur = x
        for li in range(self.num_layers):
            w_ih, w_hh = self.weight_ih[li], self.weight_hh[li]
            b = self.bias_ih[li] + self.bias_hh[li]
            # Precompute input projections for all T steps in one matmul
            x_proj = mx.matmul(cur, w_ih.T) + b  # [1, T, 4*dim]
            h, c = hs[li], cs[li]
            outs: list[mx.array] = []
            for t in range(t_steps):
                gates = x_proj[:, t, :] + mx.matmul(h, w_hh.T)
                i_g, f_g, g_g, o_g = mx.split(gates, 4, axis=-1)
                c = mx.sigmoid(f_g) * c + mx.sigmoid(i_g) * mx.tanh(g_g)
                h = mx.sigmoid(o_g) * mx.tanh(c)
                outs.append(h)
            hs[li], cs[li] = h, c
            cur = mx.stack(outs, axis=1)  # [1, T, dim]
        if self.skip:
            cur = cur + x
        return cur, (hs, cs)


class Activation1dMLX(nn.Module):
    """Streaming causal UpSample1d -> SnakeBeta -> DownSample1d in MLX NLC layout."""

    def __init__(
        self,
        channels: int,
        *,
        snake_logscale: bool = True,
        up_ratio: int = 2,
        down_ratio: int = 2,
        up_kernel: int = 12,
        down_kernel: int = 12,
        fixed_filter: bool = True,
    ) -> None:
        super().__init__()
        self.channels = channels
        self.snake_logscale = snake_logscale
        self.up_ratio = up_ratio
        self.down_ratio = down_ratio
        self.up_kernel = up_kernel
        self.down_kernel = down_kernel
        self.fixed_filter = fixed_filter
        self.up_keep = up_kernel // up_ratio - 1
        self.down_keep = down_kernel - 1

        self.alpha = mx.zeros((channels,))
        self.beta = mx.zeros((channels,))
        up_k = _kaiser_sinc_filter1d(0.5 / up_ratio, 0.6 / up_ratio, up_kernel)
        dn_k = _kaiser_sinc_filter1d(0.5 / down_ratio, 0.6 / down_ratio, down_kernel)
        if fixed_filter:
            self._up_filter_fixed = mx.broadcast_to(
                mx.array(up_k)[None, :, None], (channels, up_kernel, 1)
            )
            self._dn_filter_fixed = mx.broadcast_to(
                mx.array(dn_k)[None, :, None], (channels, down_kernel, 1)
            )
            self.up_filter = None
            self.dn_filter = None
        else:
            self.up_filter = mx.broadcast_to(
                mx.array(up_k)[None, :, None], (channels, up_kernel, 1)
            )
            self.dn_filter = mx.broadcast_to(
                mx.array(dn_k)[None, :, None], (channels, down_kernel, 1)
            )
            self._up_filter_fixed = None
            self._dn_filter_fixed = None

    def step(self, x: mx.array, cache: dict[str, mx.array], key: str) -> mx.array:
        # x: [1, T, C]
        t_in = int(x.shape[1])
        # 1) Streaming UpSample1d (depthwise conv_transpose1d)
        up_key = f"{key}.up"
        prev_up = cache.get(up_key)
        if prev_up is None:
            prev_up = mx.zeros((1, self.up_keep, self.channels), dtype=x.dtype)
        comb_up = mx.concatenate([prev_up, x], axis=1)
        cache[up_key] = comb_up[:, -self.up_keep :, :]
        up_w = (self._up_filter_fixed if self.fixed_filter else self.up_filter).astype(x.dtype)
        up = float(self.up_ratio) * mx.conv_transpose1d(
            comb_up, up_w, stride=self.up_ratio, groups=self.channels
        )
        start = self.up_keep * self.up_ratio
        up = up[:, start : start + t_in * self.up_ratio, :]

        # 2) SnakeBeta
        a = mx.exp(self.alpha) if self.snake_logscale else self.alpha
        b = mx.exp(self.beta) if self.snake_logscale else self.beta
        act = up + (1.0 / (b[None, None, :] + SNAKE_EPS)) * (mx.sin(up * a[None, None, :]) ** 2)

        # 3) Streaming DownSample1d (depthwise conv1d)
        dn_key = f"{key}.dn"
        prev_dn = cache.get(dn_key)
        if prev_dn is None:
            prev_dn = mx.broadcast_to(act[:, :1, :], (1, self.down_keep, self.channels))
        comb_dn = mx.concatenate([prev_dn, act], axis=1)
        cache[dn_key] = comb_dn[:, -self.down_keep :, :]
        dn_w = (self._dn_filter_fixed if self.fixed_filter else self.dn_filter).astype(x.dtype)
        return mx.conv1d(comb_dn, dn_w, stride=self.down_ratio, groups=self.channels)


class CausalConv1dVocoderMLX(nn.Module):
    def __init__(
        self,
        in_ch: int,
        out_ch: int,
        kernel_size: int,
        dilation: int = 1,
        bias: bool = True,
    ) -> None:
        super().__init__()
        self.in_ch = in_ch
        self.out_ch = out_ch
        self.kernel_size = kernel_size
        self.dilation = dilation
        self.left_pad = dilation * (kernel_size - 1)
        self.has_bias = bias
        self.weight = mx.zeros((out_ch, kernel_size, in_ch))
        self.bias = mx.zeros((out_ch,)) if bias else None

    def step(self, x: mx.array, cache: dict[str, mx.array], key: str) -> mx.array:
        if self.left_pad == 0:
            y = mx.conv1d(x, self.weight, stride=1, dilation=self.dilation)
            return y + self.bias if self.bias is not None else y
        prev = cache.get(key)
        if prev is None:
            prev = mx.zeros((1, self.left_pad, self.in_ch), dtype=x.dtype)
        comb = mx.concatenate([prev, x], axis=1)
        cache[key] = comb[:, -self.left_pad :, :]
        y = mx.conv1d(comb, self.weight, stride=1, dilation=self.dilation)
        return y + self.bias if self.bias is not None else y


class CausalConvTranspose1dVocoderMLX(nn.Module):
    def __init__(self, in_ch: int, out_ch: int, kernel_size: int, stride: int) -> None:
        super().__init__()
        self.in_ch = in_ch
        self.out_ch = out_ch
        self.kernel_size = kernel_size
        self.stride = stride
        # MLX conv_transpose1d weight: [C_out, K, C_in]
        self.weight = mx.zeros((out_ch, kernel_size, in_ch))
        self.bias = mx.zeros((out_ch,))

    def step(self, x: mx.array, cache: dict[str, mx.array], key: str) -> mx.array:
        t_in = int(x.shape[1])
        prev = cache.get(key)
        if prev is None:
            prev = mx.zeros((1, 1, self.in_ch), dtype=x.dtype)
        comb = mx.concatenate([prev, x], axis=1)
        cache[key] = comb[:, -1:, :]
        y = mx.conv_transpose1d(comb, self.weight, stride=self.stride) + self.bias
        return y[:, self.stride : self.stride + t_in * self.stride, :]


class AmpBlock1MLX(nn.Module):
    def __init__(
        self,
        channels: int,
        kernel_size: int,
        dilations: tuple[int, ...],
        snake_logscale: bool = True,
    ) -> None:
        super().__init__()
        self.convs1 = [
            CausalConv1dVocoderMLX(channels, channels, kernel_size, dilation=d, bias=True)
            for d in dilations
        ]
        self.convs2 = [
            CausalConv1dVocoderMLX(channels, channels, kernel_size, dilation=1, bias=True)
            for _ in dilations
        ]
        self.activations = [
            Activation1dMLX(channels, snake_logscale=snake_logscale, fixed_filter=True)
            for _ in range(2 * len(dilations))
        ]

    def step(self, x: mx.array, cache: dict[str, mx.array], key: str) -> mx.array:
        h = x
        for i, (c1, c2) in enumerate(zip(self.convs1, self.convs2)):
            b = self.activations[2 * i].step(h, cache, f"{key}.{i}.a1")
            b = c1.step(b, cache, f"{key}.{i}.c1")
            b = self.activations[2 * i + 1].step(b, cache, f"{key}.{i}.a2")
            b = c2.step(b, cache, f"{key}.{i}.c2")
            h = h + b
        return h


class AudioVaeDecoderMLX(nn.Module):
    """Pure-MLX streaming 48 kHz AudioVAE decoder matching vocoder.safetensors."""

    def __init__(self, vcfg: Mapping[str, Any]) -> None:
        super().__init__()
        self.sample_rate = int(vcfg.get("sample_rate", 48000))
        self.latent_dim = int(vcfg.get("latent_dim", 128))
        self.lookahead = int(vcfg.get("num_decoder_lookahead", 2))
        self.upsample_rates = tuple(int(x) for x in vcfg["upsample_rates"])
        self.upsample_kernels = tuple(int(x) for x in vcfg["upsample_kernel_sizes"])
        self.init_ch = int(vcfg["upsample_initial_channel"])
        self.res_kernels = tuple(int(x) for x in vcfg["resblock_kernel_sizes"])
        self.res_dilations = tuple(tuple(int(y) for y in x) for x in vcfg["resblock_dilation_sizes"])
        self.snake_logscale = bool(vcfg.get("snake_logscale", True))
        self.use_tanh = bool(vcfg.get("use_tanh_at_final", False))
        self.use_bias_final = bool(vcfg.get("use_bias_at_final", False))
        self.mi_num_layers = int(vcfg.get("mi_num_layers", 4))
        self.hop_size = math.prod(self.upsample_rates)

        # Front: post_proj (1x1 conv) + dec_mi_layer (Linear -> 4-layer ResidualLstm -> Linear)
        self.post_proj_weight = mx.zeros((self.latent_dim, 1, self.latent_dim))
        self.post_proj_bias = mx.zeros((self.latent_dim,))
        inter = self.latent_dim * 4
        self.dec_mi_in = nn.Linear(self.latent_dim, inter)
        self.dec_mi_lstm = ResidualLstmMLX(inter, num_layers=self.mi_num_layers, skip=True)
        self.dec_mi_out = nn.Linear(inter, self.latent_dim)

        # Decoder stack
        self.conv_pre_weight = mx.zeros((self.init_ch, 2 * self.lookahead + 1, self.latent_dim))
        self.conv_pre_bias = mx.zeros((self.init_ch,))

        self.ups: list[CausalConvTranspose1dVocoderMLX] = []
        self.resblocks: list[AmpBlock1MLX] = []
        final_ch = self.init_ch
        for si, (rate, ks) in enumerate(zip(self.upsample_rates, self.upsample_kernels)):
            in_ch = self.init_ch // (2**si)
            out_ch = self.init_ch // (2 ** (si + 1))
            final_ch = out_ch
            self.ups.append(CausalConvTranspose1dVocoderMLX(in_ch, out_ch, ks, rate))
            for rk, rd in zip(self.res_kernels, self.res_dilations):
                self.resblocks.append(AmpBlock1MLX(out_ch, rk, rd, snake_logscale=self.snake_logscale))

        self.activation_post = Activation1dMLX(
            final_ch, snake_logscale=self.snake_logscale, fixed_filter=False
        )
        self.conv_post = CausalConv1dVocoderMLX(
            final_ch, 1, kernel_size=7, dilation=1, bias=self.use_bias_final
        )
        self._compiled_cache_keys: list[str] | None = None
        self._compiled_step_fn: Any = None

    def init_stream_state(self, dtype: mx.Dtype = mx.float16) -> dict[str, Any]:
        return {
            "lstm": self.dec_mi_lstm.init_state(dtype=dtype),
            "cache": {},
            "frames_seen": 0,
        }

    def _step_patch_eager(self, denorm_patch: mx.array, state: dict[str, Any]) -> mx.array:
        """Decode one [1, 4, 128] denormalized latent patch -> [num_samples] float32 waveform."""
        dtype = self.conv_pre_weight.dtype
        x = denorm_patch.astype(dtype)
        # Front: post_proj + dec_mi_layer
        h = mx.matmul(x, self.post_proj_weight[:, 0, :].T) + self.post_proj_bias
        h = self.dec_mi_in(h)
        h, state["lstm"] = self.dec_mi_lstm(h, state["lstm"])
        h = self.dec_mi_out(h)

        # Streaming conv_pre with lookahead buffering
        cache: dict[str, mx.array] = state["cache"]
        la = self.lookahead
        pre_buf = cache.get("pre")
        if pre_buf is None:
            pre_buf = mx.zeros((1, la, self.latent_dim), dtype=dtype)
        comb_pre = mx.concatenate([pre_buf, h], axis=1)
        out_frames = int(comb_pre.shape[1]) - 2 * la
        if out_frames <= 0:
            cache["pre"] = comb_pre
            return mx.zeros((0,), dtype=mx.float32)
        h = mx.conv1d(comb_pre, self.conv_pre_weight, stride=1) + self.conv_pre_bias
        cache["pre"] = comb_pre[:, -2 * la :, :]

        num_k = len(self.res_kernels)
        for si, up in enumerate(self.ups):
            h = up.step(h, cache, f"ups.{si}")
            acc = self.resblocks[si * num_k].step(h, cache, f"res.{si}.0")
            for ki in range(1, num_k):
                acc = acc + self.resblocks[si * num_k + ki].step(h, cache, f"res.{si}.{ki}")
            h = acc / float(num_k)

        h = self.activation_post.step(h, cache, "post")
        h = self.conv_post.step(h, cache, "conv_post")
        if self.use_tanh:
            h = mx.tanh(h)
        else:
            h = mx.clip(h, -1.0, 1.0)
        return h[0, :, 0].astype(mx.float32)

    def _get_compiled_step(self, keys: list[str]) -> Any:
        if self._compiled_step_fn is not None and self._compiled_cache_keys == keys:
            return self._compiled_step_fn

        def _fn(patch: mx.array, hs: list[mx.array], cs: list[mx.array], *cvals: mx.array):
            tmp_st = {"lstm": (list(hs), list(cs)), "cache": dict(zip(keys, cvals))}
            wave = self._step_patch_eager(patch, tmp_st)
            return (wave, tmp_st["lstm"][0], tmp_st["lstm"][1], *[tmp_st["cache"][k] for k in keys])

        self._compiled_cache_keys = list(keys)
        self._compiled_step_fn = mx.compile(_fn)
        return self._compiled_step_fn

    def step_patch(self, denorm_patch: mx.array, state: dict[str, Any]) -> mx.array:
        """Decode one [1, 4, 128] patch using mx.compile once streaming caches reach steady state."""
        frames_seen = int(state.get("frames_seen", 0))
        cache: dict[str, mx.array] = state["cache"]
        if frames_seen >= 2 and "conv_post" in cache:
            keys = self._compiled_cache_keys if self._compiled_cache_keys is not None else list(cache.keys())
            fn = self._get_compiled_step(keys)
            hs, cs = state["lstm"]
            res = fn(denorm_patch, hs, cs, *[cache[k] for k in keys])
            wave, new_hs, new_cs, *new_cvals = res
            state["lstm"] = (new_hs, new_cs)
            state["cache"] = dict(zip(keys, new_cvals))
            state["frames_seen"] = frames_seen + 1
            return wave
        wave = self._step_patch_eager(denorm_patch, state)
        state["frames_seen"] = frames_seen + 1
        return wave

    def load_from_vocoder_safetensors(self, raw: dict[str, mx.array], dtype: mx.Dtype = mx.float32) -> None:
        """Fold weight_norm (weight_g/weight_v) and load AudioVAE decoder keys into MLX layout."""
        folded: dict[str, mx.array] = {}
        consumed: set[str] = set()
        for k, v in raw.items():
            if k.endswith(".weight_g"):
                pref = k[: -len(".weight_g")]
                vk = f"{pref}.weight_v"
                wv = raw[vk].astype(mx.float32)
                wg = v.astype(mx.float32)
                consumed.add(vk)
                axes = tuple(range(1, wv.ndim))
                norm = mx.sqrt(mx.sum(wv * wv, axis=axes, keepdims=True) + 1e-12)
                folded[f"{pref}.weight"] = (wg * (wv / norm)).astype(dtype)
            elif k.endswith(".weight_v"):
                continue
            else:
                folded[k] = v.astype(dtype)

        mapped: list[tuple[str, mx.array]] = []
        # post_proj
        mapped.append(("post_proj_weight", mx.transpose(folded["post_proj.weight"], (0, 2, 1))))
        mapped.append(("post_proj_bias", folded["post_proj.bias"]))
        # dec_mi_layer
        mapped.append(("dec_mi_in.weight", folded["dec_mi_layer.0.weight"]))
        mapped.append(("dec_mi_in.bias", folded["dec_mi_layer.0.bias"]))
        for li in range(self.mi_num_layers):
            mapped.append((f"dec_mi_lstm.weight_ih.{li}", folded[f"dec_mi_layer.1.lstm.weight_ih_l{li}"]))
            mapped.append((f"dec_mi_lstm.weight_hh.{li}", folded[f"dec_mi_layer.1.lstm.weight_hh_l{li}"]))
            mapped.append((f"dec_mi_lstm.bias_ih.{li}", folded[f"dec_mi_layer.1.lstm.bias_ih_l{li}"]))
            mapped.append((f"dec_mi_lstm.bias_hh.{li}", folded[f"dec_mi_layer.1.lstm.bias_hh_l{li}"]))
        mapped.append(("dec_mi_out.weight", folded["dec_mi_layer.2.weight"]))
        mapped.append(("dec_mi_out.bias", folded["dec_mi_layer.2.bias"]))
        # decoder.conv_pre
        mapped.append(("conv_pre_weight", mx.transpose(folded["decoder.conv_pre.weight"], (0, 2, 1))))
        mapped.append(("conv_pre_bias", folded["decoder.conv_pre.bias"]))
        # decoder.ups
        for si in range(len(self.ups)):
            # PyTorch ConvTranspose1d (C_in, C_out, K) -> MLX (C_out, K, C_in)
            mapped.append(
                (f"ups.{si}.weight", mx.transpose(folded[f"decoder.ups.{si}.0.weight"], (1, 2, 0)))
            )
            mapped.append((f"ups.{si}.bias", folded[f"decoder.ups.{si}.0.bias"]))
        # decoder.resblocks
        for ri, rb in enumerate(self.resblocks):
            for ci in range(len(rb.convs1)):
                mapped.append(
                    (
                        f"resblocks.{ri}.convs1.{ci}.weight",
                        mx.transpose(folded[f"decoder.resblocks.{ri}.convs1.{ci}.weight"], (0, 2, 1)),
                    )
                )
                mapped.append((f"resblocks.{ri}.convs1.{ci}.bias", folded[f"decoder.resblocks.{ri}.convs1.{ci}.bias"]))
                mapped.append(
                    (
                        f"resblocks.{ri}.convs2.{ci}.weight",
                        mx.transpose(folded[f"decoder.resblocks.{ri}.convs2.{ci}.weight"], (0, 2, 1)),
                    )
                )
                mapped.append((f"resblocks.{ri}.convs2.{ci}.bias", folded[f"decoder.resblocks.{ri}.convs2.{ci}.bias"]))
            for ai in range(len(rb.activations)):
                mapped.append((f"resblocks.{ri}.activations.{ai}.alpha", folded[f"decoder.resblocks.{ri}.activations.{ai}.act.alpha"]))
                mapped.append((f"resblocks.{ri}.activations.{ai}.beta", folded[f"decoder.resblocks.{ri}.activations.{ai}.act.beta"]))
        # decoder.activation_post (fixed_filter=False -> learned filters!)
        mapped.append(("activation_post.alpha", folded["decoder.activation_post.act.alpha"]))
        mapped.append(("activation_post.beta", folded["decoder.activation_post.act.beta"]))
        mapped.append(
            (
                "activation_post.up_filter",
                mx.transpose(folded["decoder.activation_post.upsample.filter"], (0, 2, 1)),
            )
        )
        mapped.append(
            (
                "activation_post.dn_filter",
                mx.transpose(folded["decoder.activation_post.downsample.lowpass.filter"], (0, 2, 1)),
            )
        )
        # decoder.conv_post
        mapped.append(("conv_post.weight", mx.transpose(folded["decoder.conv_post.weight"], (0, 2, 1))))
        if self.use_bias_final:
            mapped.append(("conv_post.bias", folded["decoder.conv_post.bias"]))

        self.load_weights(mapped, strict=True)


# ---------------------------------------------------------------------------
# Talker Frame I/O Contracts
# ---------------------------------------------------------------------------


@dataclass(kw_only=True)
class TalkerFrameInput:
    frame_index: int
    # Live playback is running low. Only advance an already playing turn.
    catch_up_reply: int | None = None
    eos: bool = False
    reply_id: int | None = None
    reply_started: bool = False
    reply_forced: bool = False
    speech_delay_frames: int = DEFAULT_SPEECH_DELAY_FRAMES
    reply_token_id: int | None = None
    reply_text_delta: str = ""
    reply_text: str = ""
    reply_finished: bool = False
    reply_done_reason: str | None = None
    previous_reply_finished: bool = False
    previous_reply_id: int | None = None
    previous_reply_text: str = ""
    previous_reply_done_reason: str | None = None
    yield_fired: bool = False
    yield_prob: float = 0.0


@dataclass(kw_only=True)
class TalkerStepOutput:
    pcm_patches: list[bytes] = field(default_factory=list)
    reply_done_reason: str | None = None
    # A queued Talker can still be speaking an earlier reply than the Thinker.
    audio_reply_id: int | None = None
    spoken_text: str = ""  # Complete, normalized speech only at natural EOS.
    dots_llm_ms: float = 0.0
    dit_ode_ms: float = 0.0
    patch_encoder_ms: float = 0.0
    vocoder_ms: float = 0.0
    total_ms: float = 0.0


# ---------------------------------------------------------------------------
# Pure-MLX Native DotsTalkerBackend
# ---------------------------------------------------------------------------


@dataclass
class _DotsTurnState:
    reply_id: int
    llm_cache: list[Any]
    llm_offset: int
    dit_state: dict[str, Any]
    pe_state: dict[str, Any]
    voc_state: dict[str, Any]
    lead_trimmer: LeadSilenceTrimmer
    next_patch_frame: int
    speaker_cond: mx.array
    fm_sequence: list[mx.array] = field(default_factory=list)
    fm_cfg_sequence: list[mx.array] = field(default_factory=list)
    llm_hidden: mx.array | None = None
    is_started: bool = False
    tce_pushed: bool = False
    is_done: bool = False
    patch_count: int = 0
    text: str = ""
    text_finished: bool = False
    pushed_tokens: int = 0
    cached_token_ids: list[int] = field(default_factory=list)
    cached_token_ends: list[int] = field(default_factory=list)
    cached_spoken_text: str = ""
    cached_is_whole: bool = True
    is_token_cache_dirty: bool = True
    needs_reply_gap: bool = False


@dataclass
class _QueuedReply:
    reply_id: int
    next_patch_frame: int
    text: str = ""
    text_finished: bool = False


class DotsTalkerMLX:
    """Self-contained pure-MLX dots.tts streaming Talker (48 kHz, configurable ODE 10/6/4)."""

    def __init__(
        self,
        model_dir: str | Path,
        *,
        ode_steps: int = DEFAULT_ODE_STEPS,
        output_sample_rate_hz: int = DOTS_SAMPLE_RATE_HZ,
        default_voice: str = DEFAULT_VOICE,
        lead_trim_ms: int = DEFAULT_LEAD_TRIM_MS,
        eos_threshold: float = DEFAULT_EOS_THRESHOLD,
        guidance_scale: float = DEFAULT_GUIDANCE_SCALE,
        dtype: mx.Dtype = mx.float16,
        vocoder_dtype: mx.Dtype = mx.float16,
        quantize_llm_bits: int | None = None,
        quantize_dit_bits: int | None = 8,
    ) -> None:
        self.root = Path(model_dir).expanduser().resolve()
        self.ode_steps = int(ode_steps)
        self.output_sample_rate_hz = int(output_sample_rate_hz)
        self.default_voice = default_voice
        self.lead_trim_samples = max(0, int(DOTS_SAMPLE_RATE_HZ * int(lead_trim_ms) / 1000))
        self.eos_threshold = float(eos_threshold)
        self.guidance_scale = float(guidance_scale)
        self.reply_gap_samples = max(0, int(DOTS_SAMPLE_RATE_HZ * DEFAULT_REPLY_GAP_MS / 1000))
        self.dtype = dtype
        self.vocoder_dtype = vocoder_dtype

        talker_dir = self.root / "talker"
        dots_base = talker_dir / "dots_base" if (talker_dir / "dots_base").is_dir() else talker_dir
        self.dots_base = dots_base
        self.talker_dir = talker_dir
        self.voices_dir = self.root / "voices"

        self.cfg = json.loads((dots_base / "config.json").read_text(encoding="utf-8"))
        self.llm_cfg = json.loads((dots_base / "llm_config.json").read_text(encoding="utf-8"))
        self.patch_size = int(self.cfg.get("patch_size", 4))
        self.latent_dim = int(self.cfg.get("latent_dim", 128))
        self.use_number_words = True
        self.yield_token_text = DOTS_YIELD_TOKEN

        manifest_path = self.root / "amphionlive.json"
        if manifest_path.is_file():
            mf = json.loads(manifest_path.read_text(encoding="utf-8"))
            self.use_number_words = bool(mf.get("talker_number_words", True))
            self.yield_token_text = str(mf.get("dots_yield_token", DOTS_YIELD_TOKEN))

        self.tokenizer = AutoTokenizer.from_pretrained(str(dots_base), local_files_only=True)
        if self.yield_token_text not in self.tokenizer.get_vocab():
            self.tokenizer.add_tokens(
                [AddedToken(self.yield_token_text, special=True, normalized=False)],
                special_tokens=True,
            )
        self.prefix_token_ids = list(
            self.tokenizer.encode(TTS_INTERLEAVE_PREFIX, add_special_tokens=False)
        )
        self.text_cond_end_id = int(self.tokenizer.convert_tokens_to_ids(TEXT_COND_END_TOKEN))

        vocab_size = max(len(self.tokenizer), int(self.llm_cfg["vocab_size"]))
        self.llm = DotsQwen2MLX(self.llm_cfg, vocab_size=vocab_size)
        self.projections = DotsCoreProjectionsMLX(
            llm_hidden=int(self.llm_cfg["hidden_size"]),
            dit_hidden=int(self.cfg["DiT"]["hidden_size"]),
            latent_dim=self.latent_dim,
            spk_dim=int(self.cfg.get("campplus_embedding_size", 512)),
        )
        self.patch_encoder = PatchEncoderMLX(self.cfg, llm_hidden=int(self.llm_cfg["hidden_size"]))
        self.dit = DiTMLX(self.cfg)
        self.vocoder = AudioVaeDecoderMLX(self.cfg["vocoder"])

        self._load_weights(quantize_llm_bits=quantize_llm_bits, quantize_dit_bits=quantize_dit_bits)
        self.global_mean, self.global_std = self._load_latent_stats()
        self.initial_silence_patches = self._load_initial_silence_patches()
        self._voice_cache: dict[str, mx.array] = {}
        self.rng = np.random.default_rng()

    def _quantize_dit_in_place(self, bits: int, group_size: int = 64) -> None:
        """Quantize per-ODE-step DiT linear layers (q/k/v/o, fc1/fc2, input_layer), keeping adaLN & output_linear fp16."""
        def _pred(path: str, mod: nn.Module) -> bool:
            if not isinstance(mod, nn.Linear):
                return False
            if path in ("output_linear", "final_adaln") or path.startswith("time_embedder") or path.endswith(".adaln"):
                return False
            return mod.weight.shape[-1] % group_size == 0

        nn.quantize(self.dit, group_size=group_size, bits=bits, class_predicate=_pred)
        # Clear any stale compiled graphs when module weights change
        self.dit.reset_compile()

    def _load_weights(self, *, quantize_llm_bits: int | None, quantize_dit_bits: int | None = 8) -> None:
        # Prefer pre-converted MLX talker files if present under talker_mlx/
        mlx_dir = self.root / "talker_mlx"
        if (mlx_dir / "dots_core_meta.json").is_file():
            meta = json.loads((mlx_dir / "dots_core_meta.json").read_text(encoding="utf-8"))
            llm_bits = meta.get("llm_bits")
            llm_group = int(meta.get("llm_group_size", 64))
            if llm_bits in (4, 8):
                nn.quantize(self.llm, group_size=llm_group, bits=int(llm_bits))
            self.llm.load_weights(list(mx.load(str(mlx_dir / "llm.safetensors")).items()), strict=True)
            self.projections.load_weights(
                list(mx.load(str(mlx_dir / "projections.safetensors")).items()), strict=True
            )
            self.patch_encoder.load_weights(
                list(mx.load(str(mlx_dir / "patch_encoder.safetensors")).items()), strict=True
            )
            dit_bits_meta = meta.get("dit_bits")
            dit_group = int(meta.get("dit_group_size", 64))
            if dit_bits_meta in (4, 8):
                self._quantize_dit_in_place(int(dit_bits_meta), group_size=dit_group)
            self.dit.load_weights(list(mx.load(str(mlx_dir / "dit.safetensors")).items()), strict=True)
            if dit_bits_meta not in (4, 8) and quantize_dit_bits in (4, 8):
                self._quantize_dit_in_place(int(quantize_dit_bits), group_size=dit_group)
            self.vocoder.load_weights(
                [(k, v.astype(self.vocoder_dtype)) for k, v in mx.load(str(mlx_dir / "vocoder.safetensors")).items()],
                strict=True,
            )
            mx.eval(
                self.llm.parameters(),
                self.projections.parameters(),
                self.patch_encoder.parameters(),
                self.dit.parameters(),
                self.vocoder.parameters(),
            )
            return

        # Raw bundle loading
        trained_core = self.talker_dir / "dots_core.safetensors"
        core_path = trained_core if trained_core.is_file() else self.dots_base / "model.safetensors"
        raw = mx.load(str(core_path))
        self._load_raw_core_dict(raw)
        if quantize_llm_bits in (4, 8):
            nn.quantize(self.llm, group_size=64, bits=int(quantize_llm_bits))
        if quantize_dit_bits in (4, 8):
            self._quantize_dit_in_place(int(quantize_dit_bits), group_size=64)
        raw_voc = mx.load(str(self.dots_base / "vocoder.safetensors"))
        self.vocoder.load_from_vocoder_safetensors(raw_voc, dtype=self.vocoder_dtype)
        mx.eval(
            self.llm.parameters(),
            self.projections.parameters(),
            self.patch_encoder.parameters(),
            self.dit.parameters(),
            self.vocoder.parameters(),
        )

    def _load_raw_core_dict(self, raw: dict[str, mx.array]) -> None:
        llm_w: list[tuple[str, mx.array]] = []
        proj_w: list[tuple[str, mx.array]] = []
        pe_w: list[tuple[str, mx.array]] = []
        dit_w: list[tuple[str, mx.array]] = []

        for k, v in raw.items():
            vt = v.astype(self.dtype)
            if k.startswith("llm.model."):
                sk = k[len("llm.model.") :]
                if sk == "embed_tokens.weight":
                    target_v = self.llm.embed_tokens.weight.shape[0]
                    if vt.shape[0] < target_v:
                        pad = mx.zeros((target_v - vt.shape[0], vt.shape[1]), dtype=vt.dtype)
                        vt = mx.concatenate([vt, pad], axis=0)
                llm_w.append((sk, vt))
            elif k == "llm.lm_head.weight":
                continue
            elif k.startswith(("hidden_proj.", "latent_proj.", "coordinate_proj.", "xvec_proj.", "eos_proj.")):
                proj_w.append((k, vt))
            elif k.startswith("patch_encoder."):
                sk = k[len("patch_encoder.") :]
                if sk == "ds_proj.weight":
                    pe_w.append(("ds_weight", mx.transpose(vt, (0, 2, 1))))
                elif sk == "ds_proj.bias":
                    pe_w.append(("ds_bias", vt))
                elif sk.startswith("encoder.layers."):
                    # encoder.layers.{i}.attn.{q,k,v,o}_proj.* -> layers.{i}.{q,k,v,o}_proj.*
                    sk2 = sk[len("encoder.") :]
                    sk2 = sk2.replace(".attn.", ".").replace(".ffn.", ".")
                    pe_w.append((sk2, vt))
                else:
                    pe_w.append((sk, vt))
            elif k.startswith("velocity_field_predictor."):
                sk = k[len("velocity_field_predictor.") :]
                if sk.startswith("time_embedder.mlp.0."):
                    dit_w.append((sk.replace("time_embedder.mlp.0.", "time_embedder.fc1."), vt))
                elif sk.startswith("time_embedder.mlp.2."):
                    dit_w.append((sk.replace("time_embedder.mlp.2.", "time_embedder.fc2."), vt))
                elif sk.startswith("output_layer.adaLN_modulation.1."):
                    dit_w.append((sk.replace("output_layer.adaLN_modulation.1.", "final_adaln."), vt))
                elif sk.startswith("output_layer.linear."):
                    dit_w.append((sk.replace("output_layer.linear.", "output_linear."), vt))
                elif sk.startswith("blocks."):
                    sk2 = (
                        sk.replace(".attn.", ".")
                        .replace(".ffn.", ".")
                        .replace(".adaLN_modulation.1.", ".adaln.")
                    )
                    dit_w.append((sk2, vt))
                else:
                    dit_w.append((sk, vt))

        self.llm.load_weights(llm_w, strict=True)
        self.projections.load_weights(proj_w, strict=True)
        self.patch_encoder.load_weights(pe_w, strict=True)
        self.dit.load_weights(dit_w, strict=True)

    def _load_latent_stats(self) -> tuple[mx.array, mx.array]:
        mlx_npz = self.root / "talker_mlx" / "latent_stats.npz"
        if mlx_npz.is_file():
            d = np.load(mlx_npz)
            return mx.array(d["mean"].astype(np.float32)), mx.array(d["std"].astype(np.float32))
        import torch

        raw = torch.load(self.dots_base / "latent_stats.pt", map_location="cpu", weights_only=False)
        mean = np.asarray(raw["mean"], dtype=np.float32)
        std = np.sqrt(np.asarray(raw["var"], dtype=np.float32))
        return mx.array(mean), mx.array(std)

    def _load_initial_silence_patches(self) -> list[mx.array]:
        mlx_npy = self.root / "talker_mlx" / "initial_silence_patches.npy"
        if mlx_npy.is_file():
            arr = np.load(mlx_npy)[:DEFAULT_INITIAL_SILENCE_PATCHES].astype(np.float32)  # [N, 4, 128]
            return [mx.array(arr[i : i + 1]).astype(self.dtype) for i in range(arr.shape[0])]
        # Fallback: zero normalized patches if precomputed file absent
        return [
            mx.zeros((1, self.patch_size, self.latent_dim), dtype=self.dtype)
            for _ in range(DEFAULT_INITIAL_SILENCE_PATCHES)
        ]

    def get_voice_conditioning(self, voice: str) -> mx.array:
        key = voice.strip().lower() if voice else self.default_voice
        if key in self._voice_cache:
            return self._voice_cache[key]
        # 1) Precomputed projected conditioning [1, 1024] or raw xvec [1, 512]
        for base_dir in (self.root / "talker_mlx" / "voices", self.voices_dir):
            cond_npy = base_dir / f"{key}_cond.npy"
            if cond_npy.is_file():
                arr = mx.array(np.load(cond_npy).astype(np.float32)).reshape(1, -1).astype(self.dtype)
                self._voice_cache[key] = arr
                return arr
            xvec_npy = base_dir / f"{key}_xvec.npy"
            if xvec_npy.is_file():
                xv = mx.array(np.load(xvec_npy).astype(np.float32)).reshape(1, -1).astype(self.dtype)
                cond = self.projections.project_xvec(xv * DEFAULT_SPEAKER_SCALE)
                mx.eval(cond)
                self._voice_cache[key] = cond
                return cond
        logger.warning("Precomputed voice %r not found; using zero speaker conditioning.", key)
        z = mx.zeros((1, int(self.cfg["DiT"]["hidden_size"])), dtype=self.dtype)
        self._voice_cache[key] = z
        return z

    def new_session(self, voice: str | None = None) -> dict[str, Any]:
        return {
            "voice": voice or self.default_voice,
            "speaker_cond": self.get_voice_conditioning(voice or self.default_voice),
            "active_turn": None,
            "waiting_replies": [],
        }

    def _alloc_turn(
        self,
        reply_id: int,
        next_patch_frame: int,
        speaker_cond: mx.array,
        *,
        needs_reply_gap: bool = False,
    ) -> _DotsTurnState:
        llm_cache, llm_offset = self.llm.init_cache()
        return _DotsTurnState(
            reply_id=reply_id,
            llm_cache=llm_cache,
            llm_offset=llm_offset,
            dit_state=self.dit.init_state(speaker_cond, self.ode_steps),
            pe_state=self.patch_encoder.init_state(self.dtype),
            voc_state=self.vocoder.init_stream_state(self.vocoder_dtype),
            lead_trimmer=LeadSilenceTrimmer(
                budget_samples=self.lead_trim_samples, sample_rate_hz=DOTS_SAMPLE_RATE_HZ
            ),
            next_patch_frame=next_patch_frame,
            speaker_cond=speaker_cond,
            needs_reply_gap=needs_reply_gap,
        )

    def _refresh_tokens(self, turn: _DotsTurnState) -> None:
        if not turn.is_token_cache_dirty:
            return
        raw_text = turn.text
        if self.use_number_words:
            slen = stable_text_length(raw_text, finished=turn.text_finished)
            spoken = spoken_number_words(raw_text[:slen])
            is_whole = slen == len(raw_text)
        else:
            spoken = raw_text
            is_whole = True
        enc = self.tokenizer(spoken, add_special_tokens=False, return_offsets_mapping=True)
        turn.cached_token_ids = [int(x) for x in enc["input_ids"]]
        turn.cached_token_ends = [int(end) for _, end in enc["offset_mapping"]]
        turn.cached_spoken_text = spoken
        turn.cached_is_whole = is_whole
        turn.is_token_cache_dirty = False

    def _append_hidden_to_fm(self, turn: _DotsTurnState, hidden: mx.array) -> None:
        last_h = hidden[:, -1:, :].astype(self.dtype)
        turn.fm_sequence.append(self.projections.hidden_proj(last_h))
        turn.fm_cfg_sequence.append(self.projections.hidden_proj(mx.zeros_like(last_h)))

    def _append_latent_to_fm(self, turn: _DotsTurnState, norm_patch: mx.array) -> None:
        proj = self.projections.latent_proj(norm_patch.astype(self.dtype))
        turn.fm_sequence.append(proj)
        turn.fm_cfg_sequence.append(proj)

    def _run_one_patch(
        self,
        turn: _DotsTurnState,
        *,
        action: Literal["push", "repeat"],
        token_id: int | None,
        is_final_token: bool,
        is_preroll: bool,
        out: TalkerStepOutput,
    ) -> bool:
        """Execute one 160 ms patch (LLM -> DiT ODE -> PatchEncoder -> LLM consume -> Vocoder)."""
        t_llm = time.perf_counter()
        if action == "push":
            assert token_id is not None
            if not turn.is_started:
                tids = self.prefix_token_ids + [token_id]
                turn.is_started = True
            else:
                tids = [token_id]
            emb = self.llm.embed_tokens(mx.array([tids], dtype=mx.int32)).astype(self.dtype)
            turn.llm_hidden, turn.llm_offset = self.llm(emb, turn.llm_cache, turn.llm_offset)
            mx.eval(turn.llm_hidden)
        assert turn.llm_hidden is not None
        self._append_hidden_to_fm(turn, turn.llm_hidden)
        should_stop = False
        if turn.tce_pushed:
            eos_p = self.projections.eos_probability(turn.llm_hidden)
            should_stop = eos_p > self.eos_threshold
        out.dots_llm_ms += (time.perf_counter() - t_llm) * 1000.0

        t_dit = time.perf_counter()
        noise = mx.array(
            self.rng.standard_normal((1, self.patch_size, self.latent_dim)).astype(np.float32)
        ).astype(self.dtype)
        patch = self.dit.decode_patch(
            turn.fm_sequence,
            turn.fm_cfg_sequence,
            self.projections.coordinate_proj,
            noise,
            turn.dit_state,
            guidance_scale=self.guidance_scale,
        )
        mx.eval(patch)
        out.dit_ode_ms += (time.perf_counter() - t_dit) * 1000.0

        if turn.patch_count < len(self.initial_silence_patches) and not turn.tce_pushed:
            patch = self.initial_silence_patches[turn.patch_count]

        self._append_latent_to_fm(turn, patch)
        denorm = patch.astype(mx.float32) * self.global_std + self.global_mean

        t_pe = time.perf_counter()
        pe_emb = self.patch_encoder.encode_patch(denorm, turn.pe_state)
        mx.eval(pe_emb)
        out.patch_encoder_ms += (time.perf_counter() - t_pe) * 1000.0

        t_llm2 = time.perf_counter()
        turn.llm_hidden, turn.llm_offset = self.llm(pe_emb, turn.llm_cache, turn.llm_offset)
        mx.eval(turn.llm_hidden)
        turn.patch_count += 1
        out.dots_llm_ms += (time.perf_counter() - t_llm2) * 1000.0

        t_voc = time.perf_counter()
        wave_mx = self.vocoder.step_patch(denorm, turn.voc_state)
        mx.eval(wave_mx)
        wave = np.array(wave_mx, dtype=np.float32)
        out.vocoder_ms += (time.perf_counter() - t_voc) * 1000.0

        if not is_preroll and wave.size > 0:
            trimmed = turn.lead_trimmer.trim(wave)
            if trimmed is not None and trimmed.size > 0:
                if turn.needs_reply_gap:
                    trimmed = np.concatenate(
                        [np.zeros(self.reply_gap_samples, dtype=np.float32), trimmed]
                    )
                    turn.needs_reply_gap = False
                pcm = waveform_to_pcm16_bytes(
                    trimmed, source_sr=DOTS_SAMPLE_RATE_HZ, target_sr=self.output_sample_rate_hz
                )
                if pcm:
                    out.pcm_patches.append(pcm)

        if is_final_token:
            turn.pushed_tokens += 1

        return should_stop or turn.patch_count >= DEFAULT_MAX_PATCHES

    def step_frame(self, session: dict[str, Any], frame_in: TalkerFrameInput) -> TalkerStepOutput:
        """Advance Talker for one 80 ms frame (emits 160 ms audio patch every 2 frames)."""
        t0 = time.perf_counter()
        out = TalkerStepOutput()

        if frame_in.yield_fired:
            session["waiting_replies"].clear()
            session["active_turn"] = None
            out.reply_done_reason = "yield"
            out.total_ms = (time.perf_counter() - t0) * 1000.0
            return out

        active: _DotsTurnState | None = session["active_turn"]
        if frame_in.previous_reply_finished and active is not None:
            if frame_in.previous_reply_id is None or active.reply_id == frame_in.previous_reply_id:
                if frame_in.previous_reply_text:
                    active.text = frame_in.previous_reply_text
                active.text_finished = True
                active.is_token_cache_dirty = True

        if frame_in.reply_started and frame_in.reply_id is not None:
            delay = max(0, int(frame_in.speech_delay_frames))
            first_frame = frame_in.frame_index + 1 + delay
            is_speaking = (
                active is not None
                and not active.is_done
                and bool(active.text or active.patch_count > 0)
            )
            if is_speaking or session["waiting_replies"]:
                session["waiting_replies"].append(
                    _QueuedReply(reply_id=frame_in.reply_id, next_patch_frame=first_frame)
                )
            else:
                active = self._alloc_turn(
                    frame_in.reply_id, first_frame, session["speaker_cond"]
                )
                session["active_turn"] = active

        if frame_in.reply_id is not None:
            if active is not None and active.reply_id == frame_in.reply_id:
                if frame_in.reply_text and frame_in.reply_text != active.text:
                    active.text = frame_in.reply_text
                    active.is_token_cache_dirty = True
                elif frame_in.reply_text_delta:
                    active.text += frame_in.reply_text_delta
                    active.is_token_cache_dirty = True
                if frame_in.reply_finished:
                    active.text_finished = True
                    active.is_token_cache_dirty = True
            else:
                for q in session["waiting_replies"]:
                    if q.reply_id == frame_in.reply_id:
                        if frame_in.reply_text:
                            q.text = frame_in.reply_text
                        elif frame_in.reply_text_delta:
                            q.text += frame_in.reply_text_delta
                        if frame_in.reply_finished:
                            q.text_finished = True
                        break

        if frame_in.eos:
            session["waiting_replies"].clear()
            session["active_turn"] = None
            out.reply_done_reason = "session_end"
            out.total_ms = (time.perf_counter() - t0) * 1000.0
            return out

        while True:
            if session["active_turn"] is None and session["waiting_replies"]:
                q = session["waiting_replies"].pop(0)
                t_new = self._alloc_turn(
                    q.reply_id,
                    min(q.next_patch_frame, frame_in.frame_index + 1),
                    session["speaker_cond"],
                    needs_reply_gap=self.reply_gap_samples > 0,
                )
                t_new.text = q.text
                t_new.text_finished = q.text_finished
                t_new.is_token_cache_dirty = True
                session["active_turn"] = t_new

            turn: _DotsTurnState | None = session["active_turn"]
            if turn is None or turn.is_done or (
                frame_in.frame_index < turn.next_patch_frame and frame_in.catch_up_reply != turn.reply_id
            ):
                break

            self._refresh_tokens(turn)
            out.audio_reply_id = turn.reply_id
            idx = turn.pushed_tokens
            has_final = idx < len(turn.cached_token_ends) and (
                (turn.text_finished and turn.cached_is_whole)
                or is_word_boundary_after(turn.cached_spoken_text, turn.cached_token_ends[idx])
            )
            if has_final:
                tok_id = turn.cached_token_ids[idx]
                is_preroll = not turn.tce_pushed and turn.patch_count < len(self.initial_silence_patches)
                done = self._run_one_patch(
                    turn, action="push", token_id=tok_id, is_final_token=True, is_preroll=is_preroll, out=out
                )
                if done:
                    turn.is_done = True
                    session["active_turn"] = None
                    out.reply_done_reason = "eos"
                    break
                elif is_preroll:
                    turn.next_patch_frame = frame_in.frame_index
                    continue
                else:
                    turn.next_patch_frame = frame_in.frame_index + FRAMES_PER_PATCH
                    break
            elif turn.text_finished and idx >= len(turn.cached_token_ends):
                if not turn.tce_pushed:
                    turn.tce_pushed = True
                    done = self._run_one_patch(
                        turn,
                        action="push",
                        token_id=self.text_cond_end_id,
                        is_final_token=False,
                        is_preroll=False,
                        out=out,
                    )
                else:
                    done = self._run_one_patch(
                        turn, action="repeat", token_id=None, is_final_token=False, is_preroll=False, out=out
                    )
                if done:
                    turn.is_done = True
                    session["active_turn"] = None
                    out.reply_done_reason = "eos"
                    if turn.pushed_tokens and turn.cached_is_whole and turn.patch_count < DEFAULT_MAX_PATCHES:
                        out.spoken_text = turn.cached_spoken_text
                    break
                else:
                    turn.next_patch_frame = frame_in.frame_index + FRAMES_PER_PATCH
                    break
            else:
                turn.next_patch_frame = frame_in.frame_index + 1
                break

        out.total_ms = (time.perf_counter() - t0) * 1000.0
        return out


# ---------------------------------------------------------------------------
# Pluggable mlx-audio Flash TTS Backend (--talker-backend mlx-audio)
# Supports:
#   1. Qwen3-TTS (12Hz, e.g. Qwen3-TTS-12Hz-0.6B-CustomVoice-4bit/8bit):
#      Short-clause official prefill + 160 ms streaming_step decode +
#      zero-click stateful overlap-save 24k->48k resampling (native zh/en).
#   2. Kokoro-82M & generic mlx-audio models:
#      Clause-buffered synthesis with automatic zh/en language & voice routing.
# ---------------------------------------------------------------------------

_MARKDOWN_STRIP_RE = re.compile(r"[*`#_~]+")
_SENTENCE_END_RE = re.compile(r"[.!?\u3002\uff01\uff1f\n]")
_CLAUSE_PAUSE_RE = re.compile(r"[,;:\uff0c\uff1b\uff1a]")
_QWEN3_STEPS_PER_PATCH = 2  # 2 * 80 ms (12.5 Hz) = 160 ms
_QWEN3_MIN_COMMA_CJK = 10
_QWEN3_MIN_COMMA_EN_WORDS = 6
_QWEN3_SOFT_CJK_CHARS = 22
_QWEN3_SOFT_EN_WORDS = 14
_QWEN3_MAX_CLAUSE_STEPS = 160


class _StatefulPolyResampler:
    """Zero-click overlap-save polyphase resampler for streaming PCM chunks (e.g. 24 kHz -> 48 kHz)."""

    def __init__(self, source_sr: int, target_sr: int, *, pad: int = 16) -> None:
        self.source_sr = int(source_sr)
        self.target_sr = int(target_sr)
        g = math.gcd(self.source_sr, self.target_sr)
        self.up = self.target_sr // g
        self.down = self.source_sr // g
        # Keep pad a multiple of down so slice indices are exact integers
        self.pad = max(pad, self.down)
        if self.pad % self.down != 0:
            self.pad = ((self.pad + self.down - 1) // self.down) * self.down
        self.reset()

    def reset(self) -> None:
        self._left = np.zeros(self.pad, dtype=np.float32)
        self._pending = np.zeros(0, dtype=np.float32)
        self._started = False

    def push(self, chunk: np.ndarray, *, flush: bool = False) -> np.ndarray:
        c = np.asarray(chunk, dtype=np.float32).reshape(-1)
        if self.source_sr == self.target_sr:
            return c
        if not self._started and c.size == 0 and not flush:
            return np.zeros(0, dtype=np.float32)
        self._started = True
        data = np.concatenate([self._pending, c]) if self._pending.size else c
        if not flush:
            if data.size <= self.pad:
                self._pending = data
                return np.zeros(0, dtype=np.float32)
            emit_n = ((data.size - self.pad) // self.down) * self.down
            if emit_n <= 0:
                self._pending = data
                return np.zeros(0, dtype=np.float32)
            window = np.concatenate([self._left, data])
            res = resample_poly(window, self.up, self.down).astype(np.float32)
            start_out = (self.pad // self.down) * self.up
            emit_out = (emit_n // self.down) * self.up
            out = res[start_out : start_out + emit_out]
            tail_src = np.concatenate([self._left, data[:emit_n]])
            self._left = tail_src[-self.pad :]
            self._pending = data[emit_n:]
            return out
        if data.size == 0:
            self.reset()
            return np.zeros(0, dtype=np.float32)
        window = np.concatenate([self._left, data])
        res = resample_poly(window, self.up, self.down).astype(np.float32)
        start_out = (self.pad // self.down) * self.up
        out = res[start_out:]
        self.reset()
        return out


@dataclass
class _Qwen3TurnState:
    reply_id: int
    next_patch_frame: int
    voice: str
    text: str = ""
    text_finished: bool = False
    consumed_chars: int = 0
    clause_queue: list[str] = field(default_factory=list)
    spoken_clauses: list[str] | None = field(default_factory=list)
    clause_active: bool = False
    clause_done: bool = False
    is_done: bool = False
    cache: Any = None
    code_cache: Any = None
    next_input_embeds: mx.array | None = None
    tts_pad_embed: mx.array | None = None
    generated_token_ids: list[int] = field(default_factory=list)
    pending_codes: list[mx.array] = field(default_factory=list)
    clause_step_count: int = 0
    clause_max_steps: int = _QWEN3_MAX_CLAUSE_STEPS
    patch_count: int = 0
    needs_reply_gap: bool = False
    resampler: _StatefulPolyResampler | None = None


class MlxAudioTalkerBackend:
    """Ultra-low-latency pluggable Flash TTS backend via mlx-audio (Qwen3-TTS / Kokoro-82M)."""

    def __init__(
        self,
        model_id: str = "mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-4bit",
        *,
        output_sample_rate_hz: int = DOTS_SAMPLE_RATE_HZ,
        default_voice: str = DEFAULT_VOICE,
        lang_code: str = "a",
        use_number_words: bool = True,
        temperature: float = 0.7,
        top_k: int = 50,
        top_p: float = 0.9,
        repetition_penalty: float = 1.05,
    ) -> None:
        from mlx_audio.tts.utils import load_model as mlx_tts_load

        self.model_id = model_id
        resolved_ref = model_id
        if not Path(model_id).exists():
            try:
                from huggingface_hub import snapshot_download

                resolved_ref = snapshot_download(model_id, local_files_only=True)
            except Exception:
                resolved_ref = model_id
        self.model = mlx_tts_load(resolved_ref)
        self.source_sr = int(getattr(self.model, "sample_rate", 24000))
        self.output_sample_rate_hz = int(output_sample_rate_hz)
        self.default_voice = default_voice
        self.lang_code = lang_code
        self.use_number_words = use_number_words
        self.temperature = float(temperature)
        self.top_k = int(top_k)
        self.top_p = float(top_p)
        self.repetition_penalty = float(repetition_penalty)
        self.patch_bytes = self.output_sample_rate_hz * PATCH_DURATION_MS // 1000 * PCM16_SAMPLE_BYTES
        self.reply_gap_samples = max(0, int(self.source_sr * DEFAULT_REPLY_GAP_MS / 1000))

        self._is_qwen3_tts = (
            getattr(self.model, "talker", None) is not None
            and getattr(self.model, "speech_tokenizer", None) is not None
            and hasattr(self.model, "_prepare_generation_inputs")
            and hasattr(self.model, "_sample_token")
        )
        if self._is_qwen3_tts:
            self._init_qwen3_tts()

    def _init_qwen3_tts(self) -> None:
        tc = self.model.config.talker_config
        self._q3_tc = tc
        self._q3_eos_id = int(tc.codec_eos_token_id)
        self._q3_suppress = [
            i for i in range(int(tc.vocab_size) - 1024, int(tc.vocab_size)) if i != self._q3_eos_id
        ]
        self._q3_speakers: dict[str, int] = {
            k.lower(): int(v) for k, v in (getattr(tc, "spk_id", None) or {}).items()
        }
        # Warm up Metal kernels once at startup so first user turn has low TTFA
        try:
            self._q3_warmup()
        except Exception as exc:  # noqa: BLE001
            logger.warning("Qwen3-TTS warmup skipped: %s", exc)

    def _q3_resolve_voice(self, voice: str | None) -> str:
        v = (voice or self.default_voice or DEFAULT_VOICE).strip().lower()
        if v in self._q3_speakers:
            return v
        for fallback in (DEFAULT_VOICE, "serena", "vivian"):
            if fallback in self._q3_speakers:
                return fallback
        return next(iter(self._q3_speakers), v)

    def _q3_warmup(self) -> None:
        turn = _Qwen3TurnState(
            reply_id=-1,
            next_patch_frame=0,
            voice=self._q3_resolve_voice(None),
            resampler=_StatefulPolyResampler(self.source_sr, self.output_sample_rate_hz),
        )
        self._q3_start_clause(turn, "你好。")
        out = TalkerStepOutput()
        self._q3_run_patch(turn, out)
        self.model.speech_tokenizer.decoder.reset_streaming_state()

    @staticmethod
    def _q3_clean_clause(text: str) -> str:
        s = _MARKDOWN_STRIP_RE.sub("", text)
        if _CJK_RE.search(s):
            s = s.replace("℃", "摄氏度").replace("°C", "摄氏度").replace("℉", "华氏度")
        s = re.sub(r"\s+", " ", s)
        return s.strip()

    def _q3_extract_clauses(self, turn: _Qwen3TurnState) -> None:
        """Split ready spoken clauses strictly from turn.consumed_chars without creating tiny comma fragments."""
        while True:
            rem = turn.text[turn.consumed_chars :]
            if not rem:
                return
            # 1) Always split on strong sentence-ending punctuation (。！？.!?\n) once >= 2 chars
            m_end = _SENTENCE_END_RE.search(rem)
            if m_end is not None:
                cand = self._q3_clean_clause(rem[: m_end.end()])
                if len(cand) >= 2 or turn.text_finished:
                    turn.consumed_chars += m_end.end()
                    if cand:
                        turn.clause_queue.append(cand)
                    continue
            # 2) Split on comma/semicolon only once the clause is long enough to avoid short-clause EOS drift
            search_pos = 0
            split_comma = False
            while True:
                m_p = _CLAUSE_PAUSE_RE.search(rem, search_pos)
                if m_p is None:
                    break
                cand = self._q3_clean_clause(rem[: m_p.end()])
                is_zh = bool(_CJK_RE.search(cand))
                long_enough = (
                    len(cand) >= _QWEN3_MIN_COMMA_CJK
                    if is_zh
                    else len(cand.split()) >= _QWEN3_MIN_COMMA_EN_WORDS
                )
                if long_enough:
                    turn.consumed_chars += m_p.end()
                    if cand:
                        turn.clause_queue.append(cand)
                    split_comma = True
                    break
                search_pos = m_p.end()
            if split_comma:
                continue
            if turn.text_finished:
                turn.consumed_chars = len(turn.text)
                cand = self._q3_clean_clause(rem)
                if cand:
                    turn.clause_queue.append(cand)
                return
            # 3) Soft split when Thinker streams a long run-on clause without punctuation
            cleaned_rem = self._q3_clean_clause(rem)
            if _CJK_RE.search(cleaned_rem):
                if len(cleaned_rem) >= _QWEN3_SOFT_CJK_CHARS:
                    turn.consumed_chars += len(rem)
                    turn.clause_queue.append(cleaned_rem)
                    continue
            else:
                words = rem.split(" ")
                if len(words) > _QWEN3_SOFT_EN_WORDS:
                    last_sp = rem.rfind(" ")
                    if last_sp > 0:
                        cand = self._q3_clean_clause(rem[:last_sp])
                        turn.consumed_chars += last_sp + 1
                        if cand:
                            turn.clause_queue.append(cand)
                        continue
            return

    def _q3_start_clause(self, turn: _Qwen3TurnState, clause: str) -> None:
        is_zh = bool(_CJK_RE.search(clause))
        spoken = self._spoken_clause(clause)
        if turn.spoken_clauses is not None:
            turn.spoken_clauses.append(spoken)
        lang = "chinese" if is_zh else "english"
        input_embeds, _trailing, tts_pad_embed = self.model._prepare_generation_inputs(
            spoken,
            language=lang,
            speaker=turn.voice,
        )
        turn.cache = self.model.talker.make_cache()
        turn.code_cache = self.model.talker.code_predictor.make_cache()
        self.model.speech_tokenizer.decoder.reset_streaming_state()
        turn.next_input_embeds = input_embeds
        turn.tts_pad_embed = tts_pad_embed
        turn.generated_token_ids.clear()
        turn.pending_codes.clear()
        turn.clause_step_count = 0
        # Dynamic max-step cap prevents runaway trailing silence/babble if EOS is missed on short clauses.
        est_steps = int(len(spoken) * (4.0 if is_zh else 1.5)) + 16
        turn.clause_max_steps = min(_QWEN3_MAX_CLAUSE_STEPS, max(24, est_steps))
        turn.clause_active = True
        turn.clause_done = False

    def _q3_emit_wave(self, turn: _Qwen3TurnState, wave: np.ndarray, *, flush_resampler: bool, out: TalkerStepOutput) -> None:
        if turn.needs_reply_gap and self.reply_gap_samples > 0 and wave.size > 0:
            wave = np.concatenate([np.zeros(self.reply_gap_samples, dtype=np.float32), wave])
            turn.needs_reply_gap = False
        if turn.resampler is not None:
            wave_out = turn.resampler.push(wave, flush=flush_resampler)
        else:
            wave_out = wave
        if wave_out.size == 0:
            return
        clipped = np.clip(wave_out, -1.0, 1.0)
        pcm = np.rint(clipped * PCM16_OUTPUT_SCALE).astype("<i2").tobytes()
        if pcm:
            out.pcm_patches.append(pcm)

    def _q3_run_patch(self, turn: _Qwen3TurnState, out: TalkerStepOutput) -> bool:
        """Advance active Qwen3-TTS clause by up to 2 codec steps (160 ms) and emit one click-free PCM16 patch."""
        tc = self._q3_tc
        t_llm = time.perf_counter()

        for _ in range(_QWEN3_STEPS_PER_PATCH):
            if turn.clause_done or turn.clause_step_count >= turn.clause_max_steps:
                turn.clause_done = True
                break
            assert turn.next_input_embeds is not None and turn.tts_pad_embed is not None
            logits, hidden = self.model.talker(turn.next_input_embeds, cache=turn.cache)
            nxt = self.model._sample_token(
                logits,
                temperature=self.temperature,
                top_k=self.top_k,
                top_p=self.top_p,
                repetition_penalty=self.repetition_penalty,
                generated_tokens=turn.generated_token_ids or None,
                suppress_tokens=self._q3_suppress,
            )

            code_tokens = [nxt]
            code_hidden = hidden[:, -1:, :]
            for c in turn.code_cache:
                c.keys = None
                c.values = None
                c.offset = 0
                # This cache starts over every codec step, with at most one entry per group.
                c.step = int(tc.num_code_groups)

            codec_emb = self.model.talker.get_input_embeddings()(nxt)
            for ci in range(int(tc.num_code_groups) - 1):
                if ci == 0:
                    ci_in = mx.concatenate([code_hidden, codec_emb], axis=1)
                else:
                    ci_in = self.model.talker.code_predictor.codec_embedding[ci - 1](
                        code_tokens[-1]
                    )
                code_logits, turn.code_cache, _ = self.model.talker.code_predictor(
                    ci_in,
                    cache=turn.code_cache,
                    generation_step=ci,
                )
                code_tokens.append(
                    self.model._sample_token(
                        code_logits,
                        temperature=self.temperature,
                        top_k=self.top_k,
                        top_p=self.top_p,
                    )
                )

            all_codes = mx.concatenate(code_tokens, axis=1)
            for i, code in enumerate(code_tokens[1:]):
                codec_emb = codec_emb + self.model.talker.code_predictor.codec_embedding[i](code)

            turn.next_input_embeds = turn.tts_pad_embed + codec_emb
            mx.eval(turn.next_input_embeds, nxt, all_codes)
            token_id = int(nxt.item())
            if token_id == self._q3_eos_id:
                turn.clause_done = True
                break

            turn.generated_token_ids.append(token_id)
            turn.pending_codes.append(all_codes)
            turn.clause_step_count += 1

        out.dots_llm_ms += (time.perf_counter() - t_llm) * 1000.0

        reply_finished_now = (
            turn.clause_done and turn.text_finished and not turn.clause_queue
        )
        if len(turn.pending_codes) >= _QWEN3_STEPS_PER_PATCH or (
            turn.clause_done and turn.pending_codes
        ):
            t_voc = time.perf_counter()
            codes_chunk = mx.transpose(mx.stack(turn.pending_codes, axis=1), (0, 2, 1))
            wav = self.model.speech_tokenizer.decoder.streaming_step(codes_chunk).squeeze(1)[0]
            mx.eval(wav)
            wave = np.asarray(wav, dtype=np.float32).reshape(-1)
            turn.pending_codes.clear()
            turn.patch_count += 1
            self._q3_emit_wave(turn, wave, flush_resampler=reply_finished_now, out=out)
            out.vocoder_ms += (time.perf_counter() - t_voc) * 1000.0
        elif reply_finished_now:
            self._q3_emit_wave(turn, np.zeros(0, dtype=np.float32), flush_resampler=True, out=out)

        if turn.clause_done:
            turn.clause_active = False
            if not turn.clause_step_count or turn.clause_step_count >= turn.clause_max_steps:
                # A silent or capped clause invalidates the estimate for the entire reply.
                turn.spoken_clauses = None

        return reply_finished_now or turn.patch_count >= DEFAULT_MAX_PATCHES

    def _step_frame_qwen3(
        self, session: dict[str, Any], frame_in: TalkerFrameInput
    ) -> TalkerStepOutput:
        t0 = time.perf_counter()
        out = TalkerStepOutput()

        if frame_in.yield_fired:
            session["waiting_replies"].clear()
            session["active_turn"] = None
            out.reply_done_reason = "yield"
            out.total_ms = (time.perf_counter() - t0) * 1000.0
            return out

        active: _Qwen3TurnState | None = session["active_turn"]
        if frame_in.previous_reply_finished and active is not None:
            if frame_in.previous_reply_id is None or active.reply_id == frame_in.previous_reply_id:
                if frame_in.previous_reply_done_reason == "next_reply":
                    # A new reply superseded the previous one: drop stale unplayed clauses so we switch cleanly.
                    active.clause_queue.clear()
                    active.is_done = True
                    session["active_turn"] = None
                    active = None
                else:
                    if frame_in.previous_reply_text:
                        active.text = frame_in.previous_reply_text
                    active.text_finished = True

        if frame_in.reply_started and frame_in.reply_id is not None:
            delay = max(0, int(frame_in.speech_delay_frames))
            first_frame = frame_in.frame_index + 1 + delay
            is_speaking = (
                active is not None
                and not active.is_done
                and bool(active.text or active.patch_count > 0)
            )
            if is_speaking or session["waiting_replies"]:
                session["waiting_replies"].append(
                    _QueuedReply(reply_id=frame_in.reply_id, next_patch_frame=first_frame)
                )
            else:
                active = _Qwen3TurnState(
                    reply_id=frame_in.reply_id,
                    next_patch_frame=first_frame,
                    voice=session["voice"],
                    resampler=_StatefulPolyResampler(self.source_sr, self.output_sample_rate_hz),
                )
                session["active_turn"] = active

        if frame_in.reply_id is not None:
            if active is not None and active.reply_id == frame_in.reply_id:
                if frame_in.reply_text and frame_in.reply_text != active.text:
                    active.text = frame_in.reply_text
                elif frame_in.reply_text_delta:
                    active.text += frame_in.reply_text_delta
                if frame_in.reply_finished:
                    active.text_finished = True
            else:
                for q in session["waiting_replies"]:
                    if q.reply_id == frame_in.reply_id:
                        if frame_in.reply_text:
                            q.text = frame_in.reply_text
                        elif frame_in.reply_text_delta:
                            q.text += frame_in.reply_text_delta
                        if frame_in.reply_finished:
                            q.text_finished = True
                        break

        if frame_in.eos:
            session["waiting_replies"].clear()
            session["active_turn"] = None
            out.reply_done_reason = "session_end"
            out.total_ms = (time.perf_counter() - t0) * 1000.0
            return out

        if session["active_turn"] is None and session["waiting_replies"]:
            q = session["waiting_replies"].pop(0)
            t_new = _Qwen3TurnState(
                reply_id=q.reply_id,
                next_patch_frame=min(q.next_patch_frame, frame_in.frame_index + 1),
                voice=session["voice"],
                text=q.text,
                text_finished=q.text_finished,
                needs_reply_gap=self.reply_gap_samples > 0,
                resampler=_StatefulPolyResampler(self.source_sr, self.output_sample_rate_hz),
            )
            session["active_turn"] = t_new

        turn: _Qwen3TurnState | None = session["active_turn"]
        if turn is not None and not turn.is_done and (
            frame_in.frame_index >= turn.next_patch_frame or frame_in.catch_up_reply == turn.reply_id
        ):
            out.audio_reply_id = turn.reply_id
            self._q3_extract_clauses(turn)
            if not turn.clause_active:
                if turn.clause_queue:
                    self._q3_start_clause(turn, turn.clause_queue.pop(0))
                elif turn.text_finished:
                    self._q3_emit_wave(turn, np.zeros(0, dtype=np.float32), flush_resampler=True, out=out)
                    turn.is_done = True
                    session["active_turn"] = None
                    out.reply_done_reason = "eos"
                else:
                    turn.next_patch_frame = frame_in.frame_index + 1

            if turn.clause_active and not turn.is_done:
                prev_patches = turn.patch_count
                done = self._q3_run_patch(turn, out)
                # EOS can be the first codec token of this step. With no
                # samples to play, use this slot for the next ready clause.
                if (frame_in.catch_up_reply == turn.reply_id and not done and not out.pcm_patches
                        and not turn.clause_active and turn.clause_queue):
                    self._q3_start_clause(turn, turn.clause_queue.pop(0))
                    done = self._q3_run_patch(turn, out)
                if done:
                    turn.is_done = True
                    session["active_turn"] = None
                    out.reply_done_reason = "eos"
                elif turn.patch_count > prev_patches:
                    turn.next_patch_frame = frame_in.frame_index + FRAMES_PER_PATCH
                else:
                    turn.next_patch_frame = frame_in.frame_index + 1
            if turn.is_done and turn.text_finished and turn.spoken_clauses and turn.patch_count < DEFAULT_MAX_PATCHES:
                out.spoken_text = " ".join(turn.spoken_clauses)

        out.total_ms = (time.perf_counter() - t0) * 1000.0
        return out

    def new_session(self, voice: str | None = None) -> dict[str, Any]:
        if self._is_qwen3_tts:
            return {
                "voice": self._q3_resolve_voice(voice),
                "active_turn": None,
                "waiting_replies": [],
            }
        # Map AmphionLive voice names cleanly when using Kokoro
        v_raw = (voice or self.default_voice).strip()
        kokoro_en_map = {
            "serena": "af_heart",
            "vivian": "af_bella",
            "ryan": "am_michael",
            "sohee": "af_nicole",
            "ono_anna": "af_sky",
        }
        kokoro_zh_map = {
            "serena": "zf_xiaoxiao",
            "vivian": "zf_xiaobei",
            "ryan": "zm_yunxi",
            "sohee": "zf_xiaoni",
            "ono_anna": "zf_xiaoyi",
        }
        v_en = v_raw
        v_zh = v_raw
        if "kokoro" in self.model_id.lower():
            v_en = kokoro_en_map.get(v_raw.lower(), v_raw)
            v_zh = kokoro_zh_map.get(
                v_raw.lower(),
                "zm_yunxi" if v_en.startswith(("am_", "bm_")) else "zf_xiaoxiao",
            )
        return {
            "voice": v_en,
            "voice_zh": v_zh,
            "active_reply_id": None,
            "spoken_clauses": [],
            "buffered_text": "",
            "pending_pcm": bytearray(),
            "text_finished": False,
        }

    def _spoken_clause(self, text: str) -> str:
        if not self.use_number_words or _CJK_RE.search(text):
            return text
        return spoken_number_words(text)

    def _synthesize_clause(
        self, text: str, voice: str, *, voice_zh: str | None = None
    ) -> tuple[bytes, str]:
        cleaned = text.strip()
        if not cleaned:
            return b"", ""
        is_zh = bool(_CJK_RE.search(cleaned))
        spoken = self._spoken_clause(cleaned)
        chunks: list[np.ndarray] = []
        active_voice = (voice_zh or voice) if is_zh else voice
        kwargs: dict[str, Any] = {"text": spoken, "voice": active_voice}
        if "kokoro" in self.model_id.lower():
            kwargs["lang_code"] = "z" if is_zh else self.lang_code
        for res in self.model.generate(**kwargs):
            arr = np.asarray(res.audio, dtype=np.float32).reshape(-1)
            if arr.size > 0:
                chunks.append(arr)
        if not chunks:
            return b"", ""
        wave = np.concatenate(chunks)
        return waveform_to_pcm16_bytes(
            wave, source_sr=self.source_sr, target_sr=self.output_sample_rate_hz
        ), spoken

    def _pop_patches(self, session: dict[str, Any], *, flush_all: bool) -> list[bytes]:
        buf: bytearray = session["pending_pcm"]
        patches: list[bytes] = []
        if flush_all:
            while len(buf) >= self.patch_bytes:
                patches.append(bytes(buf[: self.patch_bytes]))
                del buf[: self.patch_bytes]
            if buf:
                patches.append(bytes(buf))
                buf.clear()
        elif len(buf) >= self.patch_bytes:
            patches.append(bytes(buf[: self.patch_bytes]))
            del buf[: self.patch_bytes]
        return patches

    def step_frame(self, session: dict[str, Any], frame_in: TalkerFrameInput) -> TalkerStepOutput:
        if self._is_qwen3_tts:
            return self._step_frame_qwen3(session, frame_in)

        t0 = time.perf_counter()
        out = TalkerStepOutput()

        if frame_in.yield_fired:
            session["active_reply_id"] = None
            session["spoken_clauses"] = []
            session["buffered_text"] = ""
            session["pending_pcm"].clear()
            session["text_finished"] = False
            out.reply_done_reason = "yield"
            out.total_ms = (time.perf_counter() - t0) * 1000.0
            return out

        if frame_in.reply_started and frame_in.reply_id is not None:
            session["active_reply_id"] = frame_in.reply_id
            session["spoken_clauses"] = []
            session["buffered_text"] = ""
            session["pending_pcm"].clear()
            session["text_finished"] = False
        if frame_in.reply_text_delta:
            session["buffered_text"] += frame_in.reply_text_delta
        if frame_in.reply_finished:
            session["text_finished"] = True

        t_syn = time.perf_counter()
        out.audio_reply_id = session["active_reply_id"]
        m = FLASH_CLAUSE_BOUNDARY.search(session["buffered_text"])
        if session["buffered_text"] and (session["text_finished"] or m is not None):
            end = len(session["buffered_text"]) if session["text_finished"] else m.end()
            seg = session["buffered_text"][:end]
            session["buffered_text"] = session["buffered_text"][end:]
            pcm, spoken = self._synthesize_clause(
                seg, session["voice"], voice_zh=session.get("voice_zh")
            )
            if not pcm and seg.strip():
                session["spoken_clauses"] = None
            elif spoken and session["spoken_clauses"] is not None:
                session["spoken_clauses"].append(spoken)
            session["pending_pcm"].extend(pcm)
            out.vocoder_ms = (time.perf_counter() - t_syn) * 1000.0

        if frame_in.eos:
            out.pcm_patches = self._pop_patches(session, flush_all=True)
            session["active_reply_id"] = None
            session["buffered_text"] = ""
            session["text_finished"] = False
            out.reply_done_reason = "session_end"
        elif session["text_finished"] and not session["buffered_text"]:
            out.pcm_patches = self._pop_patches(session, flush_all=True)
            if out.audio_reply_id is not None and session["spoken_clauses"]:
                out.spoken_text = " ".join(session["spoken_clauses"])
            session["active_reply_id"] = None
            session["text_finished"] = False
            out.reply_done_reason = "eos"
        else:
            out.pcm_patches = self._pop_patches(session, flush_all=False)

        out.total_ms = (time.perf_counter() - t0) * 1000.0
        return out

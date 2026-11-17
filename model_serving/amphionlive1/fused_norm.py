"""Optional Triton-fused RMSNorm for the Thinker, opt-in.

``transformers`` 5.14 writes ``Qwen3_5RMSNorm`` / ``Qwen3_5RMSNormGated`` as an explicit
upcast -> pow -> mean -> rsqrt -> weight -> downcast chain: 7-10 kernels per norm and
105 norms per decode step (32 layers x 2 + 16 q/k norms + 24 gated delta-rule norms).
At batch=1 on H20 that chain is ~1.75 ms of a 10.78 ms step, because every one of those
kernels is a ~2 us launch on a single token.

This module replaces the two class forwards with one Triton kernel each, keeping the
same fp32 accumulation: one program per row, no autotune (so CUDA graph capture never
benchmarks candidate configs), same dtype in and out.

Nothing here changes weights, dtype or decode parameters, and nothing is imported by the
serving path unless asked: ``install()`` must be called explicitly (the benchmark does),
or ``install_from_env()`` with ``AMPHION_FUSED_NORM=1``. ``uninstall()`` restores the
original forwards, so both variants can be measured in one process.
"""
from __future__ import annotations

import os

import torch

try:  # Triton ships with the serving runtime; the CPU fallback keeps tests importable.
    import triton
    import triton.language as tl

    _TRITON = True
except Exception:  # pragma: no cover - exercised on machines without triton
    triton = None
    tl = None
    _TRITON = False

MAX_DIM = 8192
_PLAIN = '_fused_gamma'
_GATED = '_fused_weight'


if _TRITON:

    @triton.jit
    def _rms_kernel(X, W, Y, eps, N, BLOCK: tl.constexpr):
        row = tl.program_id(0)
        cols = tl.arange(0, BLOCK)
        mask = cols < N
        x = tl.load(X + row * N + cols, mask=mask, other=0.0).to(tl.float32)
        var = tl.sum(x * x, 0) / N
        n = x * tl.rsqrt(var + eps)
        w = tl.load(W + cols, mask=mask, other=0.0).to(tl.float32)
        tl.store(Y + row * N + cols, (n * w).to(Y.dtype.element_ty), mask=mask)

    @triton.jit
    def _rms_gated_kernel(X, W, G, Y, eps, N, BLOCK: tl.constexpr):
        row = tl.program_id(0)
        cols = tl.arange(0, BLOCK)
        mask = cols < N
        x = tl.load(X + row * N + cols, mask=mask, other=0.0).to(tl.float32)
        var = tl.sum(x * x, 0) / N
        n = x * tl.rsqrt(var + eps)
        w = tl.load(W + cols, mask=mask, other=0.0).to(tl.float32)
        g = tl.load(G + row * N + cols, mask=mask, other=0.0).to(tl.float32)
        # transformers rounds twice here: norm -> input dtype, then weight * that in bf16, then
        # the gate multiply. Reproduce both roundings so the fused path is bit-identical, not
        # merely close: at batch=1 one ulp can flip a greedy argmax and change the reply wording.
        y = (n.to(Y.dtype.element_ty).to(tl.float32) * w).to(Y.dtype.element_ty).to(tl.float32)
        y = y * (g * tl.sigmoid(g))
        tl.store(Y + row * N + cols, y.to(Y.dtype.element_ty), mask=mask)


def _next_pow2(n: int) -> int:
    return 1 << (n - 1).bit_length()


def _usable(x: torch.Tensor, dim: int) -> bool:
    return bool(_TRITON and x.is_cuda and x.dtype in (torch.bfloat16, torch.float16)
                and 0 < dim <= MAX_DIM and x.shape[-1] == dim and x.numel())


def _reference(x: torch.Tensor, weight: torch.Tensor, eps: float, gate: torch.Tensor | None = None):
    """The transformers math, used for CPU, odd dtypes and tests."""
    out = x.float()
    out = out * torch.rsqrt(out.pow(2).mean(-1, keepdim=True) + eps)
    out = out * weight.float()
    if gate is not None:
        out = out * torch.nn.functional.silu(gate.float())
    return out.type_as(x)


def rms_norm(x: torch.Tensor, weight: torch.Tensor, eps: float):
    dim = x.shape[-1]
    if not _usable(x, dim):
        return _reference(x, weight, eps)
    xc = x if x.is_contiguous() else x.contiguous()
    out = torch.empty_like(xc)
    _rms_kernel[(xc.numel() // dim,)](xc, weight, out, eps, dim, BLOCK=_next_pow2(dim))
    return out.view(x.shape)


def rms_norm_gated(x: torch.Tensor, weight: torch.Tensor, gate: torch.Tensor, eps: float):
    dim = x.shape[-1]
    if not (_usable(x, dim) and gate.shape == x.shape and gate.dtype == x.dtype and gate.is_contiguous()):
        return _reference(x, weight, eps, gate if gate.shape == x.shape else None)
    xc = x if x.is_contiguous() else x.contiguous()
    out = torch.empty_like(xc)
    _rms_gated_kernel[(xc.numel() // dim,)](xc, weight, gate, out, eps, dim, BLOCK=_next_pow2(dim))
    return out.view(x.shape)


def _cached(module, key: str, build):
    """Cache a frozen derived weight on the module; invalidate when the parameter changes.

    Inference weights are frozen, so this is built once; a ``load_state_dict`` copy
    bumps ``_version`` and drops the cache.
    """
    version = (module.weight._version, module.weight.device, module.weight.dtype, module.weight.data_ptr())
    slot = module.__dict__.get(key)
    if slot is None or slot[0] != version:
        with torch.no_grad():
            slot = (version, build(module).contiguous())
        # Bypass nn.Module.__setattr__ so this never enters state_dict / .to() bookkeeping.
        module.__dict__[key] = slot
    return slot[1]


def _gamma(module):
    # Qwen3.5 stores a zero-centred gamma: effective scale is (1 + weight), applied in fp32.
    return _cached(module, _PLAIN, lambda m: 1.0 + m.weight.detach().float())


def _gated_weight(module):
    return _cached(module, _GATED, lambda m: m.weight.detach().float())


def _plain_forward(self, x):
    return rms_norm(x, _gamma(self), self.eps)


def _gated_forward(self, hidden_states, gate=None):
    if gate is None:
        return _reference(hidden_states, _gated_weight(self), self.variance_epsilon)
    return rms_norm_gated(hidden_states, _gated_weight(self), gate, self.variance_epsilon)


_ORIGINAL: dict = {}


def _classes():
    from transformers.models.qwen3_5 import modeling_qwen3_5 as module
    return module.Qwen3_5RMSNorm, module.Qwen3_5RMSNormGated


def installed() -> bool:
    return bool(_ORIGINAL)


def install(model=None) -> bool:
    """Swap both norm forwards for the fused kernel; returns False when triton/CUDA is absent."""
    if not _TRITON or not torch.cuda.is_available():
        return False
    plain, gated = _classes()
    if not _ORIGINAL:
        _ORIGINAL['plain'] = plain.forward
        _ORIGINAL['gated'] = gated.forward
        plain.forward = _plain_forward
        gated.forward = _gated_forward
        # Class-level patch: existing instances resolve forward() on the class.
    if model is not None:
        warm(model)
    return True


def uninstall() -> None:
    if not _ORIGINAL:
        return
    plain, gated = _classes()
    plain.forward = _ORIGINAL.pop('plain')
    gated.forward = _ORIGINAL.pop('gated')


def warm(model) -> int:
    """Build the cached gamma tensors before capture, so no build kernel lands in a graph."""
    plain, gated = _classes()
    n = 0
    for module in model.modules():
        if isinstance(module, plain):
            _gamma(module)
            n += 1
        elif isinstance(module, gated):
            _gated_weight(module)
            n += 1
    return n


def install_from_env(model=None) -> bool:
    if os.environ.get('AMPHION_FUSED_NORM', '').lower() not in ('1', 'true', 'on', 'yes'):
        return False
    return install(model)

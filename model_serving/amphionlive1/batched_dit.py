"""dots' DiT and patch encoder for several replies in one call (docs/BATCHED-ENGINE.md 8.1).

``BatchedDiT``: one patch (the 10-step Euler ODE with CFG) for each of several replies, as one CUDA graph per
(rows bucket, history bucket). Each reply owns a row of a KV pool ``[nfe, layers, R, 2 (cond / uncond), heads, T,
hd]``: the history K/V of every ODE step (they depend on the step's time modulation, so there is one set per step),
as dots' ``DiTKvCache`` keeps them for one reply. A row's slots: ``[0, 5)`` this call's current tokens, ``[5, 10)``
scratch, ``[16, 16 + 5 * cap)`` the history (unit by unit). Per row per call:

- the input is dots' ``NextPatchStep`` input: the previous unit (5 tokens: hidden + 4 latents) and the current hidden,
  cond and uncond, then the 4 noise tokens; the previous unit's K/V are written into the history at its position
  (dots writes them after the step: same values, the mask makes them visible exactly as dots' tail is);
- a reply's first patch (dots' ``FirstPatchStep``: no history) runs in the same call: its "previous unit" is a dummy
  that only sees itself (scratch), and its current tokens see only each other, at rotary positions 0..4;
- rows of the bucket that are not in this call (free, or their reply is waiting for text) run as dummies: they only
  write scratch slots.

Rows are allocated lowest first, so a call computes rows ``[0, b)`` of the pool without gathering: attention reads
the pool in place (K/V never copied, unlike dots' per-reply path, which concatenates the whole cache every layer).
A reply longer than ``cap`` patches moves to dots' own per-reply path (``export``: its history is copied into a
``DiTKvCache`` of dots' next bucket, then dots continues as if it had decoded every patch itself).

``BatchedPatchEncoder``: dots' patch encoder (``SemanticEncoderDecodeStep``: causal downsampling conv, then 24 layers
over the 2 new tokens of each patch) for several replies: one KV row and one conv tail per reply, per-row positions
and masks, one CUDA graph per (rows bucket, length bucket). Same layout idea (rows ``[0, b)``, writes of rows not in
the call go to scratch slots past the end).

Everything except the cache writes and the attention is ``torch.compile``d into three pieces per layer boundary
(enter / layer-to-layer / exit), with every weight passed as an argument so the 18 (24) layers share one compiled
graph per batch shape. Numerics follow dots' compiled path (bf16 weights under autocast); the equivalence test is
``tools/bench_dots.py dit_equiv`` and ``tests/test_batched_dit.py``.
"""
from __future__ import annotations

from typing import Optional

import torch
import torch.nn as nn
import torch.nn.functional as F

ROW_BUCKETS = (1, 2, 3, 4, 6, 8, 12, 16, 24, 32)
HEAD = 16          # DiT row slots before the history: [0, 5) current tokens, [5, 10) scratch, [10, 16) unused


def _bucket(n, buckets):
    for b in buckets:
        if n <= b:
            return b
    raise ValueError(f'{n} exceeds {buckets[-1]}')


def _row_buckets(max_rows):
    return tuple(b for b in ROW_BUCKETS if b < max_rows) + (int(max_rows),)


class _Rows:
    """Lowest free row first, so the rows in use stay packed at the front of the pool."""

    def __init__(self, n: int):
        self.n, self.used = int(n), set()

    def alloc(self) -> Optional[int]:
        for r in range(self.n):
            if r not in self.used:
                self.used.add(r)
                return r
        return None

    def release(self, r: Optional[int]) -> None:
        self.used.discard(r)

    @property
    def free(self) -> int:
        return self.n - len(self.used)


# ---------------------------------------------------------------------------- functional pieces (compiled)

def _norm_spec(mod):
    if isinstance(mod, nn.LayerNorm):
        return ('layer', tuple(mod.normalized_shape), mod.eps)
    if isinstance(mod, nn.RMSNorm):
        return ('rms', tuple(mod.normalized_shape), mod.eps)
    if isinstance(mod, nn.Identity):
        return ('none', None, None)
    raise TypeError(f'unsupported norm {type(mod).__name__}')


def _t(x):
    """A weight as a plain tensor (same storage): the compiled pieces take weights as inputs, one graph for all layers."""
    return None if x is None else x.detach()


def _norm_args(mod):
    return (_t(getattr(mod, 'weight', None)), _t(getattr(mod, 'bias', None)))


def _norm(spec, x, w, b):
    kind, shape, eps = spec
    if kind == 'layer':
        return F.layer_norm(x, shape, w, b, eps)
    if kind == 'rms':
        return F.rms_norm(x, shape, w, eps)
    return x


def _rotate_half(x):
    x1, x2 = x.chunk(2, dim=-1)
    return torch.cat((-x2, x1), dim=-1)


def _modulate(x, shift, scale):
    return x * (1 + scale.unsqueeze(1)) + shift.unsqueeze(1)


def _qkv(h, qkv_w, qkv_b, qn, kn, cos, sin, heads, hd):
    """dots' ``project_attention`` up to the attention: fused QKV, q/k norm, rotary (``cos`` [B, T, hd])."""
    B, T, _ = h.shape
    q, k, v = F.linear(h, qkv_w, qkv_b).view(B, T, 3, heads, hd).permute(2, 0, 3, 1, 4)
    q = _norm(qn[0], q, *qn[1])
    k = _norm(kn[0], k, *kn[1])
    cos, sin = cos.unsqueeze(1), sin.unsqueeze(1)
    q = (q * cos + _rotate_half(q) * sin).to(dtype=q.dtype)
    k = (k * cos + _rotate_half(k) * sin).to(dtype=k.dtype)
    return q, k, v


def _linear_padded(x, w, b, rows):
    """``F.linear`` over ``x``'s rows computed as ``rows`` rows (zero padding): see ``invariant_rows``."""
    shape = x.shape
    x2 = x.reshape(-1, shape[-1])
    if rows > x2.shape[0]:
        x2 = torch.cat([x2, x2.new_zeros(rows - x2.shape[0], shape[-1])])
    return F.linear(x2, w, b)[:shape[:-1].numel()].view(*shape[:-1], w.shape[0])


def invariant_rows(w, b, unit: int, n: int, *, limit: int = 64) -> int:
    """The row count to compute ``F.linear(x, w, b)`` on, for ``n`` blocks of ``unit`` rows (one reply each), so
    that every block's result is bit-identical to computing that block alone. cuBLAS chooses its kernel (split-K)
    by the row count, and in bf16 the results then depend on the batch: on an H20 the 4096 -> 1024 projection
    differs at 60 and 320 rows, but not at 20, 40, 80 or 460. The ODE amplifies such last-bit differences into a
    different patch. Smallest multiple of ``unit`` >= ``unit * n`` that passes (checked on this GPU); ``unit * n``
    when none does (or off CUDA)."""
    if w.device.type != 'cuda':
        return unit * n
    g = torch.Generator(device=w.device).manual_seed(0)
    x = torch.randn(unit * (n + limit), w.shape[1], generator=g, device=w.device, dtype=w.dtype)
    alone = [F.linear(x[i * unit:(i + 1) * unit], w, b) for i in range(n)]
    for c in range(n, n + limit):
        y = F.linear(x[:unit * c], w, b)
        if all(torch.equal(y[i * unit:(i + 1) * unit], alone[i]) for i in range(n)):
            return unit * c
    return unit * n


def _attn_out(out, o_w, o_b):
    B, heads, T, hd = out.shape
    return F.linear(out.permute(0, 2, 1, 3).reshape(B, T, heads * hd), o_w, o_b)


# DiT: modulated blocks (dots ``FusedAdaLNDiT.run_modulated_blocks`` + ``project_attention``).
# ``lw`` per layer: (qkv_w, qkv_b, (q_norm spec, args), (k_norm spec, args), o_w, o_b, fc1_w, fc1_b, fc2_w, fc2_b).

def _dit_pre(x, mods, lw, cos, sin, n1, heads, hd):
    shift, scale = mods[0], mods[1]
    h = _modulate(_norm(n1, x, None, None), shift, scale)
    return _qkv(h, lw[0], lw[1], lw[2], lw[3], cos, sin, heads, hd)


def _dit_post(x, out, mods, lw, n2, approx, rows):
    gate_a, shift_f, scale_f, gate_f = mods[2], mods[3], mods[4], mods[5]
    x = x + gate_a.unsqueeze(1) * _attn_out(out, lw[4], lw[5])
    h = _modulate(_norm(n2, x, None, None), shift_f, scale_f)
    h = _linear_padded(F.gelu(F.linear(h, lw[6], lw[7]), approximate=approx), lw[8], lw[9], rows)
    return x + gate_f.unsqueeze(1) * h


def dit_enter(z, x6, mods, lw, cos, sin, coord_w, coord_b, in_w, in_b, n1, heads, hd):
    """The step's input (prev unit + current hidden, cond / uncond, then the projected noise) through
    ``input_layer`` and layer 0 up to its attention."""
    b, two, _, H = x6.shape
    zp = F.linear(z, coord_w, coord_b)
    x = torch.cat([x6, zp[:, None].expand(b, two, zp.shape[1], zp.shape[2]).to(x6.dtype)], dim=2)
    x = F.linear(x.reshape(b * two, -1, H), in_w, in_b)
    return (x,) + _dit_pre(x, mods, lw, cos, sin, n1, heads, hd)


def dit_mid(x, out, mods, lw, mods_next, lw_next, cos, sin, n1, n2, heads, hd, approx, rows):
    """Layer ``l`` after its attention, then layer ``l + 1`` up to its attention."""
    x = _dit_post(x, out, mods, lw, n2, approx, rows)
    return (x,) + _dit_pre(x, mods_next, lw_next, cos, sin, n1, heads, hd)


def dit_exit(x, out, mods, lw, final_shift, final_scale, lin_w, lin_b, z, guidance, dt, nf, n2, approx, start, lp,
             rows):
    """The last layer after its attention, the final layer on the current latents, CFG, one Euler step."""
    x = _dit_post(x, out, mods, lw, n2, approx, rows)
    v = F.linear(_modulate(_norm(nf, x[:, start:start + lp], None, None), final_shift, final_scale), lin_w, lin_b)
    b = z.shape[0]
    v = v.view(b, 2, lp, v.shape[-1])
    cond, uncond = v[:, 0], v[:, 1]
    vt = cond + guidance.to(device=cond.device, dtype=cond.dtype) * (cond - uncond)
    return z + dt * vt


# Patch encoder layers (dots ``SemanticEncoderDecodeStep``).
# ``lw`` per layer: (attn_norm args, qkv_w, qkv_b, (q_norm), (k_norm), o_w, o_b, ffn_norm args, fc1_w, fc1_b, fc2_w, fc2_b).

def _enc_pre(x, lw, cos, sin, na, heads, hd):
    return _qkv(_norm(na, x, *lw[0]), lw[1], lw[2], lw[3], lw[4], cos, sin, heads, hd)


def _enc_post(x, out, lw, nf, rows):
    x = x + _attn_out(out, lw[5], lw[6])
    h = _linear_padded(F.silu(F.linear(_norm(nf, x, *lw[7]), lw[8], lw[9])), lw[10], lw[11], rows)
    return x + h


def enc_enter(lat, tail, part, ds_w, ds_b, stride, dilation, groups, keep, in_w, in_b, lw, cos, sin, na, heads, hd):
    """Causal downsampling conv over (conv tail, the patch), ``in_proj``, and layer 0 up to its attention. The
    returned tail is the new one for rows in the call and the old one for the others."""
    raw = lat.transpose(1, 2)
    y = F.conv1d(torch.cat([tail, raw], dim=-1), ds_w, ds_b, stride=stride, padding=0, dilation=dilation,
                 groups=groups).transpose(1, 2)
    new_tail = torch.where(part[:, None, None], raw[..., -keep:].to(tail.dtype), tail)
    x = F.linear(y, in_w, in_b)
    return (x, new_tail) + _enc_pre(x, lw, cos, sin, na, heads, hd)


def enc_mid(x, out, lw, lw_next, cos, sin, na, nf, heads, hd, rows):
    x = _enc_post(x, out, lw, nf, rows)
    return (x,) + _enc_pre(x, lw_next, cos, sin, na, heads, hd)


def enc_exit(x, out, lw, out_w, out_b, nf, rows):
    x = _enc_post(x, out, lw, nf, rows)
    b, t, h = x.shape
    return F.linear(x.reshape(b, 1, t * h), out_w, out_b)


def _compiled(fn, enabled):
    if not enabled:
        return fn
    import torch._dynamo as dynamo
    # One compiled graph per rows bucket and piece; dynamo's default of 8 per code object would fall back to eager.
    dynamo.config.cache_size_limit = max(dynamo.config.cache_size_limit, 64)
    dynamo.config.accumulated_cache_size_limit = max(dynamo.config.accumulated_cache_size_limit, 1024)
    return torch.compile(fn, dynamic=False, fullgraph=True)


class _Graphs:
    """CUDA graphs of a body per key (rows bucket, length bucket), in one memory pool, captured as
    ``BatchedDotsLLM`` does (two warm-up runs on a side stream, which also compile)."""

    def __init__(self):
        self.graphs: dict = {}
        self.pool = None

    def get(self, key, body, prepare, restore):
        got = self.graphs.get(key)
        if got is not None:
            return got
        saved = prepare()
        side = torch.cuda.Stream()
        side.wait_stream(torch.cuda.current_stream())
        with torch.cuda.stream(side):
            for _ in range(2):
                body()
        torch.cuda.current_stream().wait_stream(side)
        graph = torch.cuda.CUDAGraph()
        if self.pool is None:
            self.pool = torch.cuda.graph_pool_handle()
        with torch.cuda.graph(graph, pool=self.pool, capture_error_mode='thread_local'):
            out = body()
        restore(saved)
        self.graphs[key] = (graph, out)
        return self.graphs[key]


# ---------------------------------------------------------------------------- DiT

class BatchedDiT:
    def __init__(self, solver, *, max_rows: int = 8, max_patches: int = 128, len_buckets=(64, 128), nfe: int = 10,
                 guidance: float = 1.2, cuda_graph: bool = True, compile: bool = True):
        """``solver``: dots' flow-matching ``DiTSolver`` (``dots._get_dit_solver``), for its fused DiT, the
        per-voice modulations and, for replies longer than ``max_patches``, dots' own per-reply caches."""
        if getattr(solver, 'meanflow', False):
            raise ValueError('BatchedDiT supports flow matching (CFG) only')
        ctx = solver.context
        dit = ctx.dit
        self.solver, self.ctx, self.dit = solver, ctx, dit
        self.u = int(ctx.unit_len)
        self.hp, self.lp = int(ctx.hidden_patch_size), int(ctx.latent_patch_size)
        if self.hp != 1:
            raise ValueError('hidden_patch_size 1 only')
        self.ql = 2 * self.u
        self.H, self.D = int(ctx.hidden_size), int(ctx.latent_dim)
        a0 = dit.blocks[0].attn
        self.heads, self.hd = int(a0.num_heads), int(a0.head_dim)
        self.nl = len(dit.blocks)
        w = dit.input_layer.weight
        self.device, self.dtype = w.device, w.dtype
        self.nfe = int(nfe)
        self.cap = int(max_patches)
        self.len_buckets = tuple(sorted(b for b in len_buckets if b < self.cap)) + (self.cap,)
        self.R = int(max_rows)
        self.row_buckets = _row_buckets(self.R)
        self.T = HEAD + self.cap * self.u
        self.rows = _Rows(self.R)
        self.K = torch.zeros(self.nfe, self.nl, self.R, 2, self.heads, self.T, self.hd, dtype=self.dtype,
                             device=self.device)
        self.V = torch.zeros_like(self.K)
        self.Dm = int(dit.fused_adaln[-1].out_features)
        self.mods = torch.zeros(self.nfe, self.R, 2, self.Dm, dtype=self.dtype, device=self.device)
        self._mods_cache: dict = {}
        # Rotary tables for positions -u .. history end + one step (dots computes the same values per call).
        pos = torch.arange(-self.u, self.cap * self.u + self.ql, dtype=torch.float32, device=self.device)
        rot = a0.rotary(pos[None])[0]
        self.cos, self.sin = rot.cos(), rot.sin()
        self.in_z = torch.zeros(self.R, self.lp, self.D, dtype=self.dtype, device=self.device)
        self.in_x = torch.zeros(self.R, 2, 1 + self.u, self.H, dtype=self.dtype, device=self.device)
        self.in_p = torch.zeros(self.R, dtype=torch.long, device=self.device)
        self.in_prev = torch.zeros(self.R, dtype=torch.bool, device=self.device)
        self.guidance = torch.tensor(float(guidance), dtype=self.dtype, device=self.device)
        self.dt = torch.tensor(1.0 / self.nfe, dtype=self.dtype, device=self.device)
        # Weights and static specs.
        self.n1 = _norm_spec(dit.blocks[0].norm1)
        self.n2 = _norm_spec(dit.blocks[0].norm2)
        self.nf = _norm_spec(dit.output_layer.norm)
        act = dit.blocks[0].ffn.act
        if not isinstance(act, nn.GELU):
            raise TypeError(f'DiT ffn activation {type(act).__name__}')
        self.approx = act.approximate
        self.lw = []
        for blk in dit.blocks:
            a = blk.attn
            for n, ref in ((blk.norm1, self.n1), (blk.norm2, self.n2)):
                if _norm_spec(n) != ref or getattr(n, 'weight', None) is not None:
                    raise TypeError('DiT block norms differ between layers or are affine')
            self.lw.append((_t(a.qkv_proj.weight), _t(a.qkv_proj.bias), (_norm_spec(a.q_norm), _norm_args(a.q_norm)),
                            (_norm_spec(a.k_norm), _norm_args(a.k_norm)), _t(a.o_proj.weight), _t(a.o_proj.bias),
                            _t(blk.ffn.fc1.weight), _t(blk.ffn.fc1.bias), _t(blk.ffn.fc2.weight),
                            _t(blk.ffn.fc2.bias)))
        cp, il, ol = ctx.coordinate_proj, dit.input_layer, dit.output_layer.linear
        self.w_in = (_t(cp.weight), _t(cp.bias), _t(il.weight), _t(il.bias))
        self.w_out = (_t(ol.weight), _t(ol.bias))
        self.cuda_graph = cuda_graph and self.device.type == 'cuda'
        comp = compile and self.device.type == 'cuda'
        self._enter, self._mid, self._exit = (_compiled(f, comp) for f in (dit_enter, dit_mid, dit_exit))
        self.graphs = _Graphs()
        self.stats = {'calls': 0, 'rows': 0, 'exported': 0, 'refused': 0}
        self._fc2_rows: dict = {}

    def fc2_rows(self, b: int) -> int:
        """Rows the FFN down-projection runs on for a call of ``b`` rows: a reply's patch then does not depend on
        the other rows of its call (``invariant_rows``)."""
        if b not in self._fc2_rows:
            w, bias = self.lw[0][8], self.lw[0][9]
            self._fc2_rows[b] = invariant_rows(w, bias, 2 * self.ql, b)
        return self._fc2_rows[b]

    # ---------------------------------------------------------------- rows

    def modulations(self, g_cond: Optional[torch.Tensor]) -> torch.Tensor:
        """dots' per-ODE-step AdaLN modulations for a voice: [nfe, 2 (cond, uncond), Dm]."""
        from dots_tts.modules.backbone.dit_inference import DiTSolverState
        key = None if g_cond is None else (g_cond.data_ptr(), tuple(g_cond.shape))
        got = self._mods_cache.get(key)
        if got is None:
            g = (torch.zeros(1, self.H, dtype=self.dtype, device=self.device) if g_cond is None
                 else g_cond.to(device=self.device, dtype=self.dtype))
            got, _ = self.solver._prepare_schedule(DiTSolverState(), g_cond=g, nfe=self.nfe)
            if got.dtype != self.dtype:
                raise TypeError(f'modulations are {got.dtype}, pool is {self.dtype} (run under the same autocast)')
            self._mods_cache[key] = got
        return got

    def alloc(self, g_cond) -> Optional[int]:
        r = self.rows.alloc()
        if r is None:
            self.stats['refused'] += 1
            return None
        self.mods[:, r].copy_(self.modulations(g_cond))
        return r

    def release(self, r: Optional[int]) -> None:
        self.rows.release(r)

    def export(self, r: int, dstate, sequence: torch.Tensor, fm_seq_len: int, valid: int) -> None:
        """Row ``r``'s history (``valid`` tokens) into dots' own ``DiTSolverState`` (``state.fm_dit_state``) for a
        reply at ``fm_seq_len``: dots' next decode finds its cache warm and goes on per reply."""
        _, cache = self.solver._ensure_cache(dstate, sequence=sequence[:, :fm_seq_len], nfe=self.nfe)
        cache.cache_k[..., :valid, :].copy_(self.K[:, :, r, :, :, HEAD:HEAD + valid])
        cache.cache_v[..., :valid, :].copy_(self.V[:, :, r, :, :, HEAD:HEAD + valid])
        cache.valid_tokens = valid
        self.stats['exported'] += 1

    # ---------------------------------------------------------------- one patch for several rows

    def _body(self, b: int, Lb: int) -> torch.Tensor:
        u, ql, dev = self.u, self.ql, self.device
        Tb = HEAD + Lb * u
        p, prev = self.in_p[:b], self.in_prev[:b]
        qi = torch.arange(ql, device=dev)
        j = torch.arange(Tb, device=dev)[None, None, :]
        q3, cur = qi[None, :, None], (qi >= u)[None, :, None]
        P, PV = p[:, None, None], prev[:, None, None]
        h = j - HEAD
        vis = (((j < u) & cur)
               | ((j >= u) & (j < 2 * u) & ~PV & ~cur & (j - u <= q3))
               | ((j >= HEAD) & PV & ((h < P) | ((h < P + u) & (cur | (h - P <= q3))))))
        mask = vis.repeat_interleave(2, dim=0)[:, None]                                    # [2b, 1, ql, Tb]
        k5 = torch.arange(u, device=dev)
        wr = torch.where(prev[:, None], HEAD + p[:, None] + k5, u + k5).repeat_interleave(2, dim=0)   # [2b, u]
        ar = torch.arange(2 * b, device=dev)[:, None]
        tab = torch.where(prev[:, None], p[:, None] + qi, qi - u) + u
        cos = self.cos[tab].repeat_interleave(2, dim=0)
        sin = self.sin[tab].repeat_interleave(2, dim=0)
        z, x6 = self.in_z[:b], self.in_x[:b]
        heads, hd = self.heads, self.hd
        rows = self.fc2_rows(b)
        for ode in range(self.nfe):
            all_mods = self.mods[ode, :b].reshape(2 * b, self.Dm)
            block_mods, (fshift, fscale) = self.dit.split_mods(all_mods)
            mods = [m.chunk(6, dim=1) for m in block_mods]
            x, q, k, v = self._enter(z, x6, mods[0], self.lw[0], cos, sin, *self.w_in, self.n1, heads, hd)
            for li in range(self.nl):
                Kl = self.K[ode, li, :b].view(2 * b, heads, self.T, hd)
                Vl = self.V[ode, li, :b].view(2 * b, heads, self.T, hd)
                Kl[:, :, :u] = k[:, :, u:]
                Vl[:, :, :u] = v[:, :, u:]
                Kl[ar, :, wr] = k[:, :, :u].transpose(1, 2)
                Vl[ar, :, wr] = v[:, :, :u].transpose(1, 2)
                out = F.scaled_dot_product_attention(q, Kl[:, :, :Tb], Vl[:, :, :Tb], attn_mask=mask)
                if li + 1 < self.nl:
                    x, q, k, v = self._mid(x, out, mods[li], self.lw[li], mods[li + 1], self.lw[li + 1], cos, sin,
                                           self.n1, self.n2, heads, hd, self.approx, rows)
                else:
                    z = self._exit(x, out, mods[li], self.lw[li], fshift, fscale, *self.w_out, z, self.guidance,
                                   self.dt, self.nf, self.n2, self.approx, self.u + self.hp, self.lp, rows)
        return z

    def _prepare(self, b):
        saved = (self.in_p[:b].clone(), self.in_prev[:b].clone())
        self.in_prev[:b].fill_(False)
        self.in_p[:b].zero_()
        return saved

    def _restore(self, b, saved):
        self.in_p[:b].copy_(saved[0])
        self.in_prev[:b].copy_(saved[1])

    def _graph(self, b, Lb):
        return self.graphs.get((b, Lb), lambda: self._body(b, Lb), lambda: self._prepare(b),
                               lambda s: self._restore(b, s))

    def capture_all(self) -> int:
        n = 0
        if not self.cuda_graph:
            return n
        for b in self.row_buckets:
            for Lb in self.len_buckets:
                if (b, Lb) not in self.graphs.graphs:
                    self._graph(b, Lb)
                    n += 1
        return n

    @torch.no_grad()
    def decode(self, reqs: list) -> torch.Tensor:
        """``reqs``: (row, fm_sequence [1, C, H], fm_cfg_sequence, fm_seq_len, noise [1, lp, D]) per reply, the
        arguments of dots' ``_decode_next_audio``. Returns each reply's patch [n, lp, D] (a new tensor)."""
        u = self.u
        rows = [r for r, *_ in reqs]
        if len(set(rows)) != len(rows):
            raise ValueError('a row twice in one call')
        b = _bucket(max(rows) + 1, self.row_buckets)
        p, prev, xs, zs, need = [0] * b, [False] * b, [], [], 1
        zero = None
        for r, seq, cfg, m, z in reqs:
            prefix = int(m) - self.hp
            k, rem = divmod(prefix, u)
            if rem or k > self.cap:
                raise RuntimeError(f'DiT row {r}: prefix {prefix} (unit {u}, cap {self.cap} patches)')
            if k == 0:
                if zero is None:
                    zero = torch.zeros(2, u, self.H, dtype=self.dtype, device=self.device)
                xs.append(torch.cat([zero, torch.stack([seq[0, :1], cfg[0, :1]]).to(self.dtype)], dim=1))
            else:
                xs.append(torch.stack([seq[0, prefix - u:prefix + 1], cfg[0, prefix - u:prefix + 1]]).to(self.dtype))
                p[r], prev[r] = prefix - u, True
                need = max(need, k)
            zs.append(z.reshape(1, self.lp, self.D).to(self.dtype))
        Lb = _bucket(need, self.len_buckets)
        rows_t = torch.tensor(rows, device=self.device)
        self.in_x.index_copy_(0, rows_t, torch.stack(xs))
        self.in_z.index_copy_(0, rows_t, torch.cat(zs))
        self.in_p[:b].copy_(torch.tensor(p), non_blocking=True)
        self.in_prev[:b].copy_(torch.tensor(prev), non_blocking=True)
        if self.cuda_graph:
            graph, out = self._graph(b, Lb)
            graph.replay()
        else:
            out = self._body(b, Lb)
        self.stats['calls'] += 1
        self.stats['rows'] += len(rows)
        return out.index_select(0, rows_t)


# ---------------------------------------------------------------------------- patch encoder

class BatchedPatchEncoder:
    def __init__(self, inference, *, max_rows: int = 8, max_patches: int = 512, len_buckets=(64, 128, 256, 512),
                 cuda_graph: bool = True, compile: bool = True):
        """``inference``: dots' ``SemanticEncoderInference`` (``dots._get_patch_encoder_inference()``; it fuses the
        QKV projections)."""
        enc = inference.encoder
        self.enc = enc
        layers = enc.encoder.layers
        a0 = layers[0].attn
        if not all(hasattr(l.attn, 'qkv_proj') for l in layers):
            raise RuntimeError('patch encoder QKV not fused (build SemanticEncoderInference first)')
        self.heads, self.hd = int(a0.num_heads), int(a0.head_dim)
        self.nl = len(layers)
        self.ds = int(enc.out_ds_rate)
        self.ps = int(enc.patch_size)
        self.cin = int(enc.ds_proj.in_channels)
        self.keep = int(enc.ds_proj.left_padding)
        if self.keep < 1:
            raise ValueError('patch encoder conv without left context')
        w = enc.in_proj.weight
        self.device, self.dtype = w.device, w.dtype
        self.cap = int(max_patches)
        self.len_buckets = tuple(sorted(b for b in len_buckets if b < self.cap)) + (self.cap,)
        self.Tcap = self.cap * self.ds
        self.R = int(max_rows)
        self.row_buckets = _row_buckets(self.R)
        self.rows = _Rows(self.R)
        self.pos = [0] * self.R
        self.K = torch.zeros(self.nl, self.R, self.heads, self.Tcap + self.ds, self.hd, dtype=self.dtype,
                             device=self.device)
        self.V = torch.zeros_like(self.K)
        self.tail = torch.zeros(self.R, self.cin, self.keep, dtype=self.dtype, device=self.device)
        if a0.rotary_bias:
            rot = a0.rotary(torch.arange(self.Tcap + self.ds, dtype=torch.float32, device=self.device))
            self.cos, self.sin = rot.cos(), rot.sin()
        else:
            self.cos = torch.ones(self.Tcap + self.ds, self.hd, device=self.device)
            self.sin = torch.zeros_like(self.cos)
        self.in_lat = torch.zeros(self.R, self.ps, self.cin, dtype=self.dtype, device=self.device)
        self.in_pos = torch.zeros(self.R, dtype=torch.long, device=self.device)
        self.in_part = torch.zeros(self.R, dtype=torch.bool, device=self.device)
        self.na = _norm_spec(layers[0].attn_norm)
        self.nf = _norm_spec(layers[0].ffn_norm)
        for l in layers:
            if not isinstance(l.ffn.act, nn.SiLU):
                raise TypeError(f'patch encoder ffn activation {type(l.ffn.act).__name__}')
        self.lw = [(_norm_args(l.attn_norm), _t(l.attn.qkv_proj.weight), _t(l.attn.qkv_proj.bias),
                    (_norm_spec(l.attn.q_norm), _norm_args(l.attn.q_norm)),
                    (_norm_spec(l.attn.k_norm), _norm_args(l.attn.k_norm)), _t(l.attn.o_proj.weight),
                    _t(l.attn.o_proj.bias), _norm_args(l.ffn_norm), _t(l.ffn.fc1.weight), _t(l.ffn.fc1.bias),
                    _t(l.ffn.fc2.weight), _t(l.ffn.fc2.bias)) for l in layers]
        self.w_in = (_t(enc.in_proj.weight), _t(enc.in_proj.bias))
        self.w_out = (_t(enc.out_proj.weight), _t(enc.out_proj.bias))
        self.cuda_graph = cuda_graph and self.device.type == 'cuda'
        comp = compile and self.device.type == 'cuda'
        self._enter, self._mid, self._exit = (_compiled(f, comp) for f in (enc_enter, enc_mid, enc_exit))
        self.graphs = _Graphs()
        self._fc2_rows: dict = {}

    def fc2_rows(self, b: int) -> int:
        if b not in self._fc2_rows:
            self._fc2_rows[b] = invariant_rows(self.lw[0][10], self.lw[0][11], self.ds, b)
        return self._fc2_rows[b]

    def alloc(self) -> Optional[int]:
        r = self.rows.alloc()
        if r is not None:
            self.pos[r] = 0
            self.tail[r].zero_()
        return r

    def release(self, r: Optional[int]) -> None:
        self.rows.release(r)

    def _body(self, b: int, Lb: int) -> torch.Tensor:
        dev, ds = self.device, self.ds
        pos, part = self.in_pos[:b], self.in_part[:b]
        qi = torch.arange(ds, device=dev)
        at = pos[:, None] + qi                                                       # [b, ds]
        wr = torch.where(part[:, None], at, self.Tcap + qi)
        mask = (torch.arange(Lb * ds, device=dev)[None, None, :] <= at[:, :, None])[:, None]   # [b, 1, ds, Lb]
        tab = torch.where(part[:, None], at, qi)
        cos, sin = self.cos[tab], self.sin[tab]
        ar = torch.arange(b, device=dev)[:, None]
        rows = self.fc2_rows(b)
        ds_proj = self.enc.ds_proj
        x, new_tail, q, k, v = self._enter(self.in_lat[:b], self.tail[:b], part, _t(ds_proj.weight), _t(ds_proj.bias),
                                           ds_proj.stride[0], ds_proj.dilation[0], ds_proj.groups, self.keep,
                                           *self.w_in, self.lw[0], cos, sin, self.na, self.heads, self.hd)
        self.tail[:b].copy_(new_tail)
        for li in range(self.nl):
            Kl, Vl = self.K[li, :b], self.V[li, :b]
            Kl[ar, :, wr] = k.transpose(1, 2)
            Vl[ar, :, wr] = v.transpose(1, 2)
            out = F.scaled_dot_product_attention(q, Kl[:, :, :Lb * ds], Vl[:, :, :Lb * ds], attn_mask=mask)
            if li + 1 < self.nl:
                x, q, k, v = self._mid(x, out, self.lw[li], self.lw[li + 1], cos, sin, self.na, self.nf, self.heads,
                                       self.hd, rows)
            else:
                return self._exit(x, out, self.lw[li], *self.w_out, self.nf, rows)

    def _prepare(self, b):
        saved = (self.in_pos[:b].clone(), self.in_part[:b].clone())
        self.in_part[:b].fill_(False)
        self.in_pos[:b].zero_()
        return saved

    def _restore(self, b, saved):
        self.in_pos[:b].copy_(saved[0])
        self.in_part[:b].copy_(saved[1])

    def _graph(self, b, Lb):
        return self.graphs.get((b, Lb), lambda: self._body(b, Lb), lambda: self._prepare(b),
                               lambda s: self._restore(b, s))

    def capture_all(self) -> int:
        n = 0
        if not self.cuda_graph:
            return n
        for b in self.row_buckets:
            for Lb in self.len_buckets:
                if (b, Lb) not in self.graphs.graphs:
                    self._graph(b, Lb)
                    n += 1
        return n

    @torch.no_grad()
    def decode(self, reqs: list) -> torch.Tensor:
        """``reqs``: (row, patch [1, patch_size, latent_dim]) per reply, the patch encoder input dots'
        ``decode_patch_with_state`` takes. Returns the LLM embeddings [n, 1, H_llm] (a new tensor)."""
        rows = [r for r, _ in reqs]
        if len(set(rows)) != len(rows):
            raise ValueError('a row twice in one call')
        b = _bucket(max(rows) + 1, self.row_buckets)
        pos, part = [0] * b, [False] * b
        for r in rows:
            if self.pos[r] + self.ds > self.Tcap:
                raise RuntimeError(f'patch encoder row {r} reached {self.cap} patches')
            pos[r], part[r] = self.pos[r], True
        Lb = _bucket(max(-(-(pos[r] + self.ds) // self.ds) for r in rows), self.len_buckets)
        rows_t = torch.tensor(rows, device=self.device)
        self.in_lat.index_copy_(0, rows_t, torch.cat([x.reshape(1, self.ps, self.cin) for _, x in reqs]).to(self.dtype))
        self.in_pos[:b].copy_(torch.tensor(pos), non_blocking=True)
        self.in_part[:b].copy_(torch.tensor(part), non_blocking=True)
        if self.cuda_graph:
            graph, out = self._graph(b, Lb)
            graph.replay()
        else:
            out = self._body(b, Lb)
        for r in rows:
            self.pos[r] += self.ds
        return out.index_select(0, rows_t)

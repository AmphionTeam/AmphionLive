"""The Thinker for many sessions at once: one row per session in a multi-row static cache, one slot per row a step.

Each session owns a row ``r`` of every per-session buffer:

- full-attention layers (8 of 32): ``K``/``V`` ``[R, 4, L, 256]`` bf16, slot ``p`` of row ``r`` holding the row's
  position ``p``; the last slot ``L - 1`` is a trash slot inactive rows write to and nothing attends.
- linear-attention layers (24): the causal-conv tail ``[R, C, 3]`` (bf16) and the gated-delta state
  ``[R, 32, 128, 128]`` (fp32, as transformers keeps it).
- the fusion window: the last 37 ``z`` of the row ``[R, 37, 1024]``.
- ``pos``: slots the row holds.

Active rows are ``0 .. n-1`` (``compact`` moves the last row into a freed one). A step runs a bucket of ``b >= n`` rows
(``ROW_BUCKETS``) over the first ``Lb`` slots (``len_buckets``, ``Lb > max pos``); rows whose ``active`` flag is off
(no frame ready this step, or padding up to the bucket) compute and discard: their cache writes go to the trash slot
and their recurrent, conv and fusion state is kept with ``torch.where``. So every ``(b, Lb)`` is one fixed-shape step,
replayed from a CUDA graph, whatever subset of sessions is ready.

The step is the whole per-frame model: text / yield embedding, user projection, fusion, 32 layers, final norm,
``lm_head`` with a per-row pad bias, argmax and runner-up, the yield head. The layer code reuses the checkpoint's
modules (projections, norms, the gated-delta rule transformers ships) with attention written out as two bmm over the
row's own slots (GQA without ``repeat_kv``; no padding mask over other rows' lengths).

Multi-slot inputs (the system prompt, inserts, a session's first chunked prefill) run eagerly on one row
(``prefill``). The system prompt is shared by every session of a mode, so its row state is computed once and copied
(``snapshot`` / ``restore``): admitting a session is a copy of ~100-200 MiB, not a prefill.
"""
from __future__ import annotations

from collections import defaultdict
from typing import Optional

import torch
import torch.nn.functional as F

from amphionlive1.precision import CUDA_DTYPE
from amphionlive1 import model as dx
from amphionlive1.yield_head import default_yield_readout, readout_yield_logits

ROW_BUCKETS = (1, 2, 4, 8, 12, 16, 24, 32, 40, 48, 56, 64)


def bucket_for(n: int, buckets) -> int:
    for b in buckets:
        if n <= b:
            return b
    raise ValueError(f'{n} exceeds the largest bucket {buckets[-1]}')


class _Graph:
    """One captured step for (rows, slots)."""

    def __init__(self, graph, out):
        self.graph, self.out = graph, out


class BatchedThinker:
    def __init__(self, model, *, max_rows: int = 64, max_len: int = 16384, len_buckets=None,
                 row_buckets=ROW_BUCKETS, cuda_graph: bool = True, fused: Optional[bool] = None,
                 cache_view=None):
        self.model = model
        self.causal = model._causal()
        self.lm = self.causal.model
        cfg = self.causal.config
        self.device = self.causal.get_input_embeddings().weight.device
        self.max_rows, self.max_len = int(max_rows), int(max_len)
        self.row_buckets = tuple(b for b in row_buckets if b < self.max_rows) + (self.max_rows,)
        if len_buckets is None:
            len_buckets, b = [], 2048
            while b < self.max_len:
                len_buckets.append(b)
                b *= 2
        self.len_buckets = tuple(b for b in len_buckets if b < self.max_len) + (self.max_len,)
        self.cuda_graph = cuda_graph and self.device.type == 'cuda'
        # The fused (compiled) delta step on CUDA; transformers' own recurrence on CPU (the tests compare to it).
        self.fused = self.device.type == 'cuda' if fused is None else bool(fused)
        self.types = _layer_types(cfg)
        self.n_kv, self.head_dim = cfg.num_key_value_heads, cfg.head_dim
        self.n_heads = cfg.num_attention_heads
        dtype = self.causal.get_input_embeddings().weight.dtype     # bf16 served; fp32 in the CPU tests
        R, L = self.max_rows, self.max_len
        self.K, self.V, self.conv, self.rec = {}, {}, {}, {}
        if cache_view is not None:
            source, rows = cache_view
        for i, kind in enumerate(self.types):
            if cache_view is not None:
                # A view of interleaved controller/writer rows. Allocate the backing cache only once.
                for name in (('K', 'V') if kind == 'full_attention' else ('conv', 'rec')):
                    getattr(self, name)[i] = getattr(source, name)[i][rows]
            elif kind == 'full_attention':
                self.K[i] = torch.zeros(R, self.n_kv, L, self.head_dim, dtype=dtype, device=self.device)
                self.V[i] = torch.zeros_like(self.K[i])
            else:
                la = self.lm.layers[i].linear_attn
                self.conv[i] = torch.zeros(R, la.conv_dim, la.conv_kernel_size - 1, dtype=dtype, device=self.device)
                self.rec[i] = torch.zeros(R, la.num_v_heads, la.head_k_dim, la.head_v_dim, dtype=torch.float32,
                                          device=self.device)
        fusion = model.fusion
        self.hist_len = fusion.window_frames - 1
        self.zhist = torch.zeros(R, self.hist_len, fusion.dim, dtype=dtype, device=self.device)
        self.audio_yield_history = [None] * R if getattr(model, 'audio_yield_head', None) is not None else None
        # What the yield head reads on text-writing rows (``yield_head.readout_yield_logits``); the server may set it.
        self.yield_null_logit_penalty = 0.0
        self.yield_readout = default_yield_readout(model)
        self.pos = [0] * R                      # host copy of each row's slot count
        # RoPE position = slot + rope_off[row]: 0 unless the row's middle was evicted (``evict``, an experiment).
        self.rope_off = torch.zeros(R, dtype=torch.long, device=self.device)
        if cache_view is not None:
            self.zhist = source.zhist[rows]
            self.rope_off = source.rope_off[rows]
        self.yield_emb = model.control_embedding.weight[dx.YIELD_SLOT]
        self.pad_id = model.pad_id
        enc_dim = model.thinker.audio_proj.norm.normalized_shape[0]
        hidden = cfg.hidden_size
        # Step inputs, one buffer per row (a graph for b rows reads the first b).
        self.in_token = torch.zeros(R, dtype=torch.long, device=self.device)
        self.in_yield = torch.zeros(R, dtype=torch.bool, device=self.device)      # input is the yield embedding
        self.in_user = torch.zeros(R, enc_dim, dtype=torch.float32, device=self.device)
        self.in_has_user = torch.zeros(R, dtype=torch.bool, device=self.device)   # tool-call rows read no user
        self.in_closed = torch.zeros(R, dtype=torch.bool, device=self.device)
        self.in_active = torch.zeros(R, dtype=torch.bool, device=self.device)
        self.in_bias = torch.zeros(R, dtype=torch.float32, device=self.device)    # added to the pad logit
        self.in_pos = torch.zeros(R, dtype=torch.long, device=self.device)        # write slot (trash if inactive)
        self.in_mpos = torch.zeros(R, dtype=torch.long, device=self.device)       # last attended slot
        self.graphs: dict[tuple[int, int], _Graph] = {}
        self.pool = None
        self.hidden_size = hidden
        self.pad_index = torch.tensor([self.pad_id], device=self.device)

    # ---------------------------------------------------------------- rows

    def reset_row(self, r: int, *, preserve_audio_history: bool = False) -> None:
        for i in self.conv:
            self.conv[i][r].zero_()
            self.rec[i][r].zero_()
        self.zhist[r].zero_()
        if self.audio_yield_history is not None and not preserve_audio_history:
            self.audio_yield_history[r] = None
        self.pos[r] = 0
        self.rope_off[r] = 0

    def move_row(self, src: int, dst: int) -> None:
        """Row ``src``'s state into row ``dst`` (compaction after a session leaves)."""
        n = self.pos[src]
        for i in self.K:
            self.K[i][dst, :, :n].copy_(self.K[i][src, :, :n])
            self.V[i][dst, :, :n].copy_(self.V[i][src, :, :n])
        for i in self.conv:
            self.conv[i][dst].copy_(self.conv[i][src])
            self.rec[i][dst].copy_(self.rec[i][src])
        self.zhist[dst].copy_(self.zhist[src])
        if self.audio_yield_history is not None:
            self.audio_yield_history[dst] = self.audio_yield_history[src]
        self.pos[dst] = n
        self.rope_off[dst] = self.rope_off[src]

    def snapshot(self, r: int) -> dict:
        """Row ``r``'s state, to start other rows from (the shared system prompt)."""
        n = self.pos[r]
        snap = {'pos': n, 'K': {i: self.K[i][r, :, :n].clone() for i in self.K},
                'V': {i: self.V[i][r, :, :n].clone() for i in self.V},
                'conv': {i: self.conv[i][r].clone() for i in self.conv},
                'rec': {i: self.rec[i][r].clone() for i in self.rec}, 'z': self.zhist[r].clone(),
                'rope_off': int(self.rope_off[r])}
        if self.audio_yield_history is not None:
            snap['audio_yield_history'] = self.audio_yield_history[r]
        return snap

    def restore(self, r: int, snap: dict, *, preserve_audio_history: bool = False) -> None:
        n = snap['pos']
        for i in self.K:
            self.K[i][r, :, :n].copy_(snap['K'][i])
            self.V[i][r, :, :n].copy_(snap['V'][i])
        for i in self.conv:
            self.conv[i][r].copy_(snap['conv'][i])
            self.rec[i][r].copy_(snap['rec'][i])
        self.zhist[r].copy_(snap['z'])
        if self.audio_yield_history is not None and not preserve_audio_history:
            self.audio_yield_history[r] = snap['audio_yield_history']
        self.rope_off[r] = snap.get('rope_off', 0)
        self.pos[r] = n

    def evict(self, r: int, keep: int, window: int) -> int:
        """Experiment (``long_session`` mode ``evict``): drop row ``r``'s full-attention slots between the first
        ``keep`` (the system prompt) and the last ``window``, moving the window down. Keys keep the rotation of their
        true positions and the row's RoPE offset grows by the slots dropped, so relative positions are unchanged;
        the linear-attention and fusion state carry on untouched. Returns the slots dropped."""
        n = self.pos[r]
        drop = n - keep - window
        if drop <= 0:
            return 0
        for i in self.K:
            self.K[i][r, :, keep:keep + window].copy_(self.K[i][r, :, n - window:n].clone())
            self.V[i][r, :, keep:keep + window].copy_(self.V[i][r, :, n - window:n].clone())
        self.rope_off[r] += drop
        self.pos[r] = keep + window
        return drop

    # ---------------------------------------------------------------- multi-slot (one row, eager)

    @torch.no_grad()
    def replay_user_frames(self, r: int, pad_id: int, frames: list) -> None:
        """Reinsert one interrupted row's encoder frames as listening slots, without advancing its frame clock."""
        with self._autocast():
            ids = torch.full((1, len(frames)), pad_id, dtype=torch.long, device=self.device)
            embeds = self.model._causal().get_input_embeddings()(ids)
            features = torch.stack([frame.reshape(-1) for frame in frames]).to(self.device, torch.float32)[None]
            user = self.model.project_user(features).to(embeds.dtype)
            self.prefill(r, embeds, user=user)

    def prefill(self, r: int, embeds: torch.Tensor, *, first: bool = False, user: torch.Tensor = None) -> torch.Tensor:
        """Slots ``embeds`` [1, T, H] (text, no user audio, open) into row ``r``; returns the last hidden state.
        ``first``: the row's first slots (the fusion window starts empty, as ``fusion(history=None)``)."""
        T = embeds.shape[1]
        p = self.pos[r]
        if p + T > self.max_len - 1:
            raise RuntimeError(f'session reached the {self.max_len - 1}-slot Thinker cache')
        with self._autocast():
            closed = torch.full((1, T), user is not None, dtype=torch.bool, device=self.device)
            fused, z = self.model.fusion(embeds, torch.zeros_like(embeds) if user is None else user, closed,
                                         history=None if first else self.zhist[r:r + 1])
            hist = z if first else torch.cat([self.zhist[r:r + 1], z], dim=1)
            hist = hist[:, -self.hist_len:]
            self.zhist[r, self.hist_len - hist.shape[1]:].copy_(hist[0])
            x = fused.to(embeds.dtype)
            positions = torch.arange(p, p + T, device=self.device)
            cos, sin = self.lm.rotary_emb(x, (positions + self.rope_off[r])[None])
            for i, layer in enumerate(self.lm.layers):
                residual = x
                h = layer.input_layernorm(x)
                if self.types[i] == 'full_attention':
                    h = self._attn_prefill(layer.self_attn, i, r, h, p, cos, sin)
                else:
                    h = self._linear_prefill(layer.linear_attn, i, r, h)
                x = residual + h
                x = x + layer.mlp(layer.post_attention_layernorm(x))
            out = self.lm.norm(x)[0, -1]
        self.pos[r] = p + T
        return out

    def _attn_prefill(self, attn, i, r, x, p, cos, sin):
        T = x.shape[1]
        q, k, v, gate = self._project_attention(attn, x)
        q, k = _rope(q, k, cos, sin)
        self.K[i][r, :, p:p + T].copy_(k[0])
        self.V[i][r, :, p:p + T].copy_(v[0])
        keys, values = self.K[i][r:r + 1, :, :p + T], self.V[i][r:r + 1, :, :p + T]
        mask = torch.arange(p + T, device=x.device)[None, :] <= torch.arange(p, p + T, device=x.device)[:, None]
        out = F.scaled_dot_product_attention(q, keys, values, attn_mask=mask, scale=attn.scaling, enable_gqa=True)
        out = out.transpose(1, 2).reshape(1, T, -1)
        return attn.o_proj(out if gate is None else out * gate.sigmoid())

    def _project_attention(self, attn, x):
        shape = (*x.shape[:2], -1, self.head_dim)
        q = attn.q_proj(x)
        gate = None
        if q.shape[-1] == 2 * self.n_heads * self.head_dim:
            # Qwen3.5 packs an output gate alongside each query head. Dense Qwen3 has no gate.
            q, gate = q.view(*x.shape[:2], self.n_heads, self.head_dim * 2).chunk(2, dim=-1)
            gate = gate.reshape(*x.shape[:2], -1)
        q = attn.q_norm(q.reshape(shape)).transpose(1, 2)
        k = attn.k_norm(attn.k_proj(x).view(shape)).transpose(1, 2)
        v = attn.v_proj(x).view(shape).transpose(1, 2)
        return q, k, v, gate

    def _linear_prefill(self, la, i, r, x):
        T = x.shape[1]
        mixed = la.in_proj_qkv(x).transpose(1, 2)
        z = la.in_proj_z(x).reshape(1, T, -1, la.head_v_dim)
        b, a = la.in_proj_b(x), la.in_proj_a(x)
        window = torch.cat([self.conv[i][r:r + 1], mixed.to(self.conv[i].dtype)], dim=-1)
        self.conv[i][r].copy_(window[0, :, -(la.conv_kernel_size - 1):])
        mixed = F.silu(F.conv1d(window.to(la.conv1d.weight.dtype), la.conv1d.weight, None, groups=la.conv_dim))
        q, k, v, g, beta = self._qkvgb(la, mixed.transpose(1, 2), b, a, 1, T)
        out, state = la.chunk_gated_delta_rule(q, k, v, g=g, beta=beta, initial_state=self.rec[i][r:r + 1],
                                               output_final_state=True, use_qk_l2norm_in_kernel=True)
        self.rec[i][r].copy_(state[0])
        return self._linear_out(la, out, z, 1, T)

    @staticmethod
    def _qkvgb(la, mixed, b, a, B, T):
        q, k, v = torch.split(mixed, [la.key_dim, la.key_dim, la.value_dim], dim=-1)
        q = q.reshape(B, T, -1, la.head_k_dim)
        k = k.reshape(B, T, -1, la.head_k_dim)
        v = v.reshape(B, T, -1, la.head_v_dim)
        beta = b.sigmoid()
        g = -la.A_log.float().exp() * F.softplus(a.float() + la.dt_bias)
        rep = la.num_v_heads // la.num_k_heads
        if rep > 1:
            q = q.repeat_interleave(rep, dim=2)
            k = k.repeat_interleave(rep, dim=2)
        return q, k, v, g, beta

    @staticmethod
    def _linear_out(la, out, z, B, T):
        out = la.norm(out.reshape(-1, la.head_v_dim), z.reshape(-1, la.head_v_dim))
        return la.out_proj(out.reshape(B, T, -1))

    # ---------------------------------------------------------------- one slot per row (batched)

    def _autocast(self):
        return torch.autocast(self.device.type, dtype=CUDA_DTYPE, enabled=self.device.type == 'cuda')

    def _step_body(self, b: int, Lb: int, *, return_logits: bool = False):
        """One slot for rows 0..b-1 over slots [0, Lb); reads the ``in_*`` buffers. Returns (token, alt, margin,
        yield prob, hidden)."""
        model, embed = self.model, self.causal.get_input_embeddings()
        active = self.in_active[:b]
        with self._autocast():
            e = embed(self.in_token[:b])[:, None]
            e = torch.where(self.in_yield[:b, None, None], self.yield_emb.to(e.dtype)[None, None], e)
            u = model.project_user(self.in_user[:b, None]).to(e.dtype)
            u = torch.where(self.in_has_user[:b, None, None], u, torch.zeros_like(u))
            fused, z = model.fusion(e, u, self.in_closed[:b, None], history=self.zhist[:b])
            new_hist = torch.cat([self.zhist[:b, 1:], z.to(self.zhist.dtype)], dim=1)
            self.zhist[:b].copy_(torch.where(active[:, None, None], new_hist, self.zhist[:b]))
            x = fused.to(e.dtype)
            pos = self.in_mpos[:b]
            cos, sin = self.lm.rotary_emb(x, (pos + self.rope_off[:b])[:, None])
            # Mask over [0, Lb): a row attends its slots 0..pos.
            mask = torch.where(torch.arange(Lb, device=self.device)[None, :] <= pos[:, None], 0.0, float('-inf'))
            for i, layer in enumerate(self.lm.layers):
                residual = x
                h = layer.input_layernorm(x)
                if self.types[i] == 'full_attention':
                    h = self._attn_step(layer.self_attn, i, b, Lb, h, cos, sin, mask)
                else:
                    h = self._linear_step(layer.linear_attn, i, b, h, active)
                x = residual + h
                x = x + layer.mlp(layer.post_attention_layernorm(x))
            hidden = self.lm.norm(x)[:, 0]
            logits = self.causal.lm_head(hidden)
            pad = logits[:, self.pad_id] + self.in_bias[:b].to(logits.dtype)
            logits = logits.index_copy(1, self.pad_index, pad[:, None])
            token = logits.argmax(-1)
            others = logits.float().index_fill(1, self.pad_index, float('-inf'))
            alt = others.argmax(-1)
            margin = pad.float() - others.gather(1, alt[:, None])[:, 0]
            yprob = model.control_head(hidden.to(model.control_head.weight.dtype))[:, dx.YIELD_SLOT].sigmoid().float()
        if return_logits:
            return token, alt, margin, yprob, hidden, logits
        return token, alt, margin, yprob, hidden

    def _attn_step(self, attn, i, b, Lb, x, cos, sin, mask):
        hd, nkv = self.head_dim, self.n_kv
        q, k, v, gate = self._project_attention(attn, x)
        q, k = _rope(q, k, cos, sin)
        rows = torch.arange(b, device=self.device)
        wpos = self.in_pos[:b]
        self.K[i][rows, :, wpos] = k[:, :, 0].to(self.K[i].dtype)
        self.V[i][rows, :, wpos] = v[:, :, 0].to(self.V[i].dtype)
        keys = self.K[i][:b, :, :Lb].reshape(b * nkv, Lb, hd)
        values = self.V[i][:b, :, :Lb].reshape(b * nkv, Lb, hd)
        group = self.n_heads // nkv
        qg = q.reshape(b * nkv, group, hd).to(keys.dtype)
        scores = torch.bmm(qg, keys.transpose(1, 2)).float() * attn.scaling          # [b*4, 4, Lb]
        scores = scores.view(b, nkv * group, Lb) + mask[:, None, :]
        probs = scores.softmax(-1).to(values.dtype).view(b * nkv, group, Lb)
        out = torch.bmm(probs, values).reshape(b, 1, -1)
        return attn.o_proj(out if gate is None else out * gate.sigmoid())

    def _linear_step(self, la, i, b, x, active):
        mixed = la.in_proj_qkv(x).transpose(1, 2)                             # [b, C, 1]
        z = la.in_proj_z(x).reshape(b, 1, -1, la.head_v_dim)
        bb, a = la.in_proj_b(x), la.in_proj_a(x)
        conv = self.conv[i][:b]
        window = torch.cat([conv, mixed.to(conv.dtype)], dim=-1)               # [b, C, k]
        conv.copy_(torch.where(active[:, None, None], window[:, :, 1:], conv))
        mixed = F.silu(F.conv1d(window.to(la.conv1d.weight.dtype), la.conv1d.weight, None, groups=la.conv_dim))
        q, k, v, g, beta = self._qkvgb(la, mixed.transpose(1, 2), bb, a, b, 1)
        rec = self.rec[i][:b]
        if self.fused:
            out = _fused_delta_step()(rec, q, k, v, g, beta, active)
        else:
            out, state = la.recurrent_gated_delta_rule(q, k, v, g=g, beta=beta, initial_state=rec,
                                                       output_final_state=True, use_qk_l2norm_in_kernel=True)
            rec.copy_(torch.where(active[:, None, None, None], state.to(rec.dtype), rec))
        return self._linear_out(la, out, z, b, 1)

    def buckets(self, n: int, max_pos: int) -> tuple[int, int]:
        return bucket_for(n, self.row_buckets), bucket_for(max_pos + 1, self.len_buckets)

    @torch.no_grad()
    def step(self, rows: list[dict], n_rows: int, *, graph: Optional[bool] = None):
        """One slot for each of ``rows`` (dicts: ``row``, ``token``, ``yield_in``, ``user`` (encoder frame or
        None), ``closed``, ``bias``); rows ``0..n_rows-1`` are occupied, the others in the bucket idle.
        Returns host lists (token, alt, margin, yield prob) and the device hidden states [b, H], indexed by row."""
        R = len(rows)
        if R == 0:
            raise ValueError('empty step')
        max_pos = 0
        token = [0] * n_rows
        yld = [False] * n_rows
        has_user = [False] * n_rows
        closed = [False] * n_rows
        active = [False] * n_rows
        bias = [0.0] * n_rows
        users = []
        for row in rows:
            r = row['row']
            if self.pos[r] >= self.max_len - 1:
                raise RuntimeError(f'row {r} reached the {self.max_len - 1}-slot Thinker cache')
            token[r], yld[r], closed[r], active[r], bias[r] = (int(row['token']), bool(row['yield_in']),
                                                               bool(row['closed']), True, float(row['bias']))
            if row['user'] is not None:
                has_user[r] = True
                users.append((r, row['user']))
            max_pos = max(max_pos, self.pos[r])
        b, Lb = self.buckets(n_rows, max_pos)
        pad = b - n_rows
        trash = self.max_len - 1
        wpos = [self.pos[r] if active[r] else trash for r in range(n_rows)] + [trash] * pad
        mpos = [self.pos[r] if active[r] else 0 for r in range(n_rows)] + [0] * pad
        dev = self.device
        # One host-to-device copy per input (pinned staging would save little at these sizes).
        self.in_token[:b].copy_(torch.tensor(token + [0] * pad), non_blocking=True)
        self.in_yield[:b].copy_(torch.tensor(yld + [False] * pad), non_blocking=True)
        self.in_has_user[:b].copy_(torch.tensor(has_user + [False] * pad), non_blocking=True)
        self.in_closed[:b].copy_(torch.tensor(closed + [False] * pad), non_blocking=True)
        self.in_active[:b].copy_(torch.tensor(active + [False] * pad), non_blocking=True)
        self.in_bias[:b].copy_(torch.tensor(bias + [0.0] * pad), non_blocking=True)
        self.in_pos[:b].copy_(torch.tensor(wpos), non_blocking=True)
        self.in_mpos[:b].copy_(torch.tensor(mpos), non_blocking=True)
        if users:
            idx = torch.tensor([r for r, _ in users], device=dev)
            self.in_user.index_copy_(0, idx, torch.stack([u.to(dev, torch.float32).reshape(-1) for _, u in users]))
        use_graph = self.cuda_graph if graph is None else graph
        if use_graph:
            g = self.graphs.get((b, Lb)) or self._capture(b, Lb)
            g.graph.replay()
            out = g.out
        else:
            out = self._step_body(b, Lb)
        for row in rows:
            self.pos[row['row']] += 1
        token, alt, margin, yprob, hidden = out
        if self.audio_yield_history is not None and users:
            yprob = self._audio_yield_probs(users, hidden, yprob, closed)
        host = torch.stack([token.float(), alt.float(), margin.float(), yprob.float()]).cpu()
        return host[0].long().tolist(), host[1].long().tolist(), host[2].tolist(), host[3].tolist(), hidden

    def _audio_yield_probs(self, users, hidden, legacy_probs, closed):
        # Group only physical frames by available history. Keeping this outside the Thinker
        # graph avoids padding the causal window or updating idle, prompt and tool slots.
        histories = self.audio_yield_history
        groups = defaultdict(list)
        for r, _ in users:
            history = histories[r]
            groups[0 if history is None else history.shape[1]].append(r)
        probs = legacy_probs.clone()
        with self._autocast():
            for length, rows in groups.items():
                index = torch.tensor(rows, device=self.device)
                past = torch.cat([histories[r] for r in rows]) if length else None
                text = torch.tensor([not closed[r] for r in rows], device=self.device)[:, None]
                logits, new_history, _, _ = readout_yield_logits(
                    self.model, hidden.index_select(0, index)[:, None], self.in_user.index_select(0, index)[:, None],
                    audio_history=past, text=text, readout=self.yield_readout,
                    null_penalty=self.yield_null_logit_penalty)
                probs.index_copy_(0, index, logits[:, 0].sigmoid())
                for r, history in zip(rows, new_history.split(1)):
                    histories[r] = history
        return probs

    def _capture(self, b: int, Lb: int) -> _Graph:
        """Capture the (b, Lb) step. The warm-up runs use all-inactive rows, so no state changes."""
        saved = (self.in_active[:b].clone(), self.in_pos[:b].clone())
        self.in_active[:b].zero_()
        self.in_pos[:b].fill_(self.max_len - 1)
        side = torch.cuda.Stream(self.device)
        side.wait_stream(torch.cuda.current_stream(self.device))
        with torch.cuda.stream(side):
            for _ in range(2):
                self._step_body(b, Lb)
        torch.cuda.current_stream(self.device).wait_stream(side)
        graph = torch.cuda.CUDAGraph()
        if self.pool is None:
            self.pool = torch.cuda.graph_pool_handle()
        with torch.cuda.graph(graph, pool=self.pool, stream=side, capture_error_mode='thread_local'):
            out = self._step_body(b, Lb)
        self.in_active[:b].copy_(saved[0])
        self.in_pos[:b].copy_(saved[1])
        g = self.graphs[(b, Lb)] = _Graph(graph, out)
        return g

    def capture_all(self, max_rows: Optional[int] = None, max_len: Optional[int] = None) -> int:
        """Capture every (rows, slots) bucket up front (a first capture mid-session stalls every session)."""
        n = 0
        for b in self.row_buckets:
            if max_rows is not None and b > max_rows:
                break
            for Lb in self.len_buckets:
                if max_len is not None and Lb > max_len:
                    break
                if (b, Lb) not in self.graphs:
                    self._capture(b, Lb)
                    n += 1
        return n


def delta_step(state, q, k, v, g, beta, active):
    """One slot of the gated delta rule for every row, the state updated in place on active rows: transformers'
    ``torch_recurrent_gated_delta_rule`` (fp32, qk l2-normed) for one token, written so inductor fuses it into a few
    kernels (unfused it makes ~15 passes over the 48 MiB/row state, most of a step's per-row cost).
    q, k [b, 1, h, dk], v [b, 1, h, dv], g, beta [b, 1, h]; state [b, h, dk, dv] fp32. Returns [b, 1, h, dv]."""
    dtype = q.dtype
    q = q * torch.rsqrt((q * q).sum(-1, keepdim=True) + 1e-6)      # l2-normed in the input dtype, as there
    k = k * torch.rsqrt((k * k).sum(-1, keepdim=True) + 1e-6)
    q, k, v = (x[:, 0].float() for x in (q, k, v))
    q = q * (1 / q.shape[-1] ** 0.5)
    g, beta = g[:, 0].float(), beta[:, 0].float()
    s = state * g.exp()[..., None, None]
    kv_mem = (s * k[..., :, None]).sum(-2)
    delta = (v - kv_mem) * beta[..., None]
    s = s + k[..., :, None] * delta[..., None, :]
    out = (s * q[..., :, None]).sum(-2)
    state.copy_(torch.where(active[:, None, None, None], s, state))
    return out[:, None].to(dtype)


_COMPILED = None


def _fused_delta_step():
    global _COMPILED
    if _COMPILED is None:
        import torch._dynamo
        torch._dynamo.config.cache_size_limit = max(torch._dynamo.config.cache_size_limit, 64)
        _COMPILED = torch.compile(delta_step, dynamic=False, fullgraph=True)
    return _COMPILED


def _rope(q, k, cos, sin):
    cos, sin = cos.unsqueeze(1), sin.unsqueeze(1)
    rot = cos.shape[-1]
    q_rot, q_pass = q[..., :rot], q[..., rot:]
    k_rot, k_pass = k[..., :rot], k[..., rot:]
    q_rot = q_rot * cos + _rotate_half(q_rot) * sin
    k_rot = k_rot * cos + _rotate_half(k_rot) * sin
    return torch.cat([q_rot, q_pass], dim=-1), torch.cat([k_rot, k_pass], dim=-1)


def _rotate_half(x):
    half = x.shape[-1] // 2
    return torch.cat((-x[..., half:], x[..., :half]), dim=-1)


def _layer_types(cfg):
    return list(cfg.layer_types) if getattr(cfg, 'layer_types', None) else ['full_attention'] * cfg.num_hidden_layers


def kv_bytes_per_slot(model) -> int:
    cfg = model._causal().config
    full = _layer_types(cfg).count('full_attention')
    return full * 2 * cfg.num_key_value_heads * cfg.head_dim * 2


"""dots for several replies at once (one talker process, frame-synchronous): the parts that batch.

``BatchedDotsLLM``: dots' LLM (Qwen2, 28 layers, 2 KV heads) with one cache row per reply ``[R, 2, L, 128]`` and
per-row positions, as ``batched_thinker.BatchedThinker`` does for the Thinker. One-token steps of any set of rows run
as one CUDA graph per (rows bucket, length bucket): padding rows write a scratch row. Multi-token inputs (a reply's
first text push, with dots' interleave prefix) prefill one row eagerly. Reuses the checkpoint's modules (projections,
norms, rotary, MLP); attention is two bmm over the row's own slots.

``BatchedDotsStep`` runs one talker step (``DotsTurn.step``: a text slot, then a patch) for many replies in phases:
the text slot of every reply in one LLM call, then each reply's DiT ODE and patch encoder (per reply), the patch
slot of every reply in one LLM call, and every reply's vocoder in one call (``stream_vocoder.BatchVocoder``). A reply
in this mode owns its FM buffers and its LLM row, so nothing is shared between replies (no parking).
"""
from __future__ import annotations

from typing import Optional

import torch
import torch.nn.functional as F

from amphionlive1.precision import CUDA_DTYPE
from amphionlive1.talker import apply_initial_silence

ROW_BUCKETS = (1, 2, 3, 4, 6, 8, 12, 16, 24, 32)


def streaming_prefix_ids(tokenizer):
    from dots_tts.data.pipelines.tts_pipeline import TTS_INTERLEAVE_PREFIX
    return tokenizer.encode(TTS_INTERLEAVE_PREFIX, add_special_tokens=False)


def _bucket(n, buckets):
    for b in buckets:
        if n <= b:
            return b
    raise ValueError(f'{n} rows exceed {buckets[-1]}')


class BatchedDotsLLM:
    def __init__(self, core, *, max_rows: int = 32, max_len: int = 2048, len_buckets=(256, 512, 1024, 2048),
                 cuda_graph: bool = True, prefix_ids=()):
        self.core = core
        self.base = core._llm_base_model()
        cfg = core.llm.config
        self.device = core.llm.get_input_embeddings().weight.device
        self.dtype = core.llm.get_input_embeddings().weight.dtype
        self.R = int(max_rows) + 1                    # + a scratch row for padding
        self.scratch = self.R - 1
        self.L = int(max_len)
        self.len_buckets = tuple(b for b in len_buckets if b < self.L) + (self.L,)
        self.row_buckets = tuple(b for b in ROW_BUCKETS if b < max_rows) + (int(max_rows),)
        self.n_heads, self.n_kv = cfg.num_attention_heads, cfg.num_key_value_heads
        self.hd = cfg.hidden_size // cfg.num_attention_heads
        n_layers = cfg.num_hidden_layers
        self.K = torch.zeros(n_layers, self.R, self.n_kv, self.L, self.hd, dtype=self.dtype, device=self.device)
        self.V = torch.zeros_like(self.K)
        self.pos = [0] * self.R
        self.free = list(range(max_rows))[::-1]
        self.cuda_graph = cuda_graph and self.device.type == 'cuda'
        H = cfg.hidden_size
        self.in_x = torch.zeros(self.row_buckets[-1], 1, H, dtype=self.dtype, device=self.device)
        self.in_rows = torch.zeros(self.row_buckets[-1], dtype=torch.long, device=self.device)
        self.in_pos = torch.zeros(self.row_buckets[-1], dtype=torch.long, device=self.device)
        self.graphs: dict = {}
        self.pool = None
        self.prefix_length = len(prefix_ids)
        if self.prefix_length:
            # Rows only write at or after prefix_length. Padding and graph capture use
            # the separate scratch row, so the prefix survives release and reuse.
            tokens = torch.tensor([prefix_ids], device=self.device)
            self.prefill(self.scratch, core.llm.get_input_embeddings()(tokens))
            for cache in (self.K, self.V):
                prefix = cache[:, :, :, :self.prefix_length]
                prefix[:, :self.scratch].copy_(prefix[:, self.scratch:])

    # ---------------------------------------------------------------- rows

    def alloc(self) -> int:
        if not self.free:
            raise RuntimeError('dots LLM rows exhausted')
        r = self.free.pop()
        self.pos[r] = self.prefix_length
        return r

    def release(self, r: Optional[int]) -> None:
        if r is not None and r not in self.free and r != self.scratch:
            self.free.append(r)

    # ---------------------------------------------------------------- one row, several slots (eager)

    @torch.no_grad()
    def prefill(self, r: int, x: torch.Tensor) -> torch.Tensor:
        """``x`` [1, T, H] into row ``r``; returns the normed hidden states [1, T, H] (as dots' LLM step does)."""
        with torch.autocast(self.device.type, enabled=False):     # bf16 weights; the fp32 attention stays fp32
            return self._prefill(r, x)

    def _prefill(self, r: int, x: torch.Tensor) -> torch.Tensor:
        T, p = x.shape[1], self.pos[r]
        if p + T > self.L:
            raise RuntimeError(f'dots LLM row reached {self.L} slots')
        positions = torch.arange(p, p + T, device=self.device)
        x = x.to(self.dtype)
        cos, sin = self.base.rotary_emb(x, positions[None])
        mask = torch.arange(p + T, device=self.device)[None, :] <= positions[:, None]
        for li, layer in enumerate(self.base.layers):
            h = layer.input_layernorm(x)
            a = layer.self_attn
            q = a.q_proj(h).view(1, T, -1, self.hd).transpose(1, 2)
            k = a.k_proj(h).view(1, T, -1, self.hd).transpose(1, 2)
            v = a.v_proj(h).view(1, T, -1, self.hd).transpose(1, 2)
            q, k = _rope(q, k, cos, sin)
            self.K[li, r, :, p:p + T] = k[0]
            self.V[li, r, :, p:p + T] = v[0]
            out = F.scaled_dot_product_attention(q, self.K[li, r:r + 1, :, :p + T], self.V[li, r:r + 1, :, :p + T],
                                                 attn_mask=mask, scale=a.scaling, enable_gqa=True)
            x = x + a.o_proj(out.transpose(1, 2).reshape(1, T, -1))
            x = x + layer.mlp(layer.post_attention_layernorm(x))
        self.pos[r] = p + T
        return self.base.norm(x)

    # ---------------------------------------------------------------- one slot for several rows

    def _body(self, b: int, Lb: int) -> torch.Tensor:
        with torch.autocast(self.device.type, enabled=False):
            return self._body_fp(b, Lb)

    def _body_fp(self, b: int, Lb: int) -> torch.Tensor:
        rows, pos, x = self.in_rows[:b], self.in_pos[:b], self.in_x[:b]
        cos, sin = self.base.rotary_emb(x, pos[:, None])
        mask = torch.where(torch.arange(Lb, device=self.device)[None, :] <= pos[:, None], 0.0, float('-inf'))
        g = self.n_heads // self.n_kv
        for li, layer in enumerate(self.base.layers):
            h = layer.input_layernorm(x)
            a = layer.self_attn
            q = a.q_proj(h).view(b, 1, -1, self.hd).transpose(1, 2)          # [b, 12, 1, hd]
            k = a.k_proj(h).view(b, 1, -1, self.hd).transpose(1, 2)          # [b, 2, 1, hd]
            v = a.v_proj(h).view(b, 1, -1, self.hd).transpose(1, 2)
            q, k = _rope(q, k, cos, sin)
            self.K[li][rows, :, pos] = k[:, :, 0]
            self.V[li][rows, :, pos] = v[:, :, 0]
            keys = self.K[li][rows, :, :Lb].reshape(b * self.n_kv, Lb, self.hd)
            vals = self.V[li][rows, :, :Lb].reshape(b * self.n_kv, Lb, self.hd)
            # fp32 scores and weights: Qwen2's attention logits are large, bf16 rounding of them costs ~5% hidden error.
            qg = q.reshape(b * self.n_kv, g, self.hd).float()
            s = torch.bmm(qg, keys.float().transpose(1, 2)) * a.scaling
            s = s.view(b, self.n_kv * g, Lb) + mask[:, None, :]
            p = s.softmax(-1).view(b * self.n_kv, g, Lb)
            out = torch.bmm(p, vals.float()).to(x.dtype).reshape(b, 1, -1)
            x = x + a.o_proj(out)
            x = x + layer.mlp(layer.post_attention_layernorm(x))
        return self.base.norm(x)

    @torch.no_grad()
    def step(self, rows: list[int], x: torch.Tensor) -> torch.Tensor:
        """One slot ``x`` [n, 1, H] for each of ``rows``; returns the normed hidden states [n, 1, H]."""
        n = len(rows)
        for r in rows:
            if self.pos[r] >= self.L:
                raise RuntimeError(f'dots LLM row reached {self.L} slots')
        b = _bucket(n, self.row_buckets)
        Lb = _bucket(max(self.pos[r] for r in rows) + 1, self.len_buckets)
        pad = b - n
        self.in_rows[:b].copy_(torch.tensor(rows + [self.scratch] * pad), non_blocking=True)
        self.in_pos[:b].copy_(torch.tensor([self.pos[r] for r in rows] + [0] * pad), non_blocking=True)
        self.in_x[:n].copy_(x.to(self.dtype))
        if self.cuda_graph:
            g = self.graphs.get((b, Lb)) or self._capture(b, Lb)
            g[0].replay()
            out = g[1][:n].clone()
        else:
            out = self._body(b, Lb)[:n]
        for r in rows:
            self.pos[r] += 1
        return out

    def _capture(self, b: int, Lb: int):
        saved = (self.in_rows[:b].clone(), self.in_pos[:b].clone())
        self.in_rows[:b].fill_(self.scratch)
        self.in_pos[:b].zero_()
        side = torch.cuda.Stream(self.device)
        side.wait_stream(torch.cuda.current_stream(self.device))
        with torch.cuda.stream(side):
            for _ in range(2):
                self._body(b, Lb)
        torch.cuda.current_stream(self.device).wait_stream(side)
        graph = torch.cuda.CUDAGraph()
        if self.pool is None:
            self.pool = torch.cuda.graph_pool_handle()
        with torch.cuda.graph(graph, pool=self.pool, capture_error_mode='thread_local'):
            out = self._body(b, Lb)
        self.in_rows[:b].copy_(saved[0])
        self.in_pos[:b].copy_(saved[1])
        self.graphs[(b, Lb)] = (graph, out)
        return self.graphs[(b, Lb)]

    def capture_all(self) -> int:
        n = 0
        for b in self.row_buckets:
            for Lb in self.len_buckets:
                if (b, Lb) not in self.graphs:
                    self._capture(b, Lb)
                    n += 1
        return n


def _rope(q, k, cos, sin):
    cos, sin = cos.unsqueeze(1), sin.unsqueeze(1)
    return q * cos + _rotate_half(q) * sin, k * cos + _rotate_half(k) * sin


def _rotate_half(x):
    half = x.shape[-1] // 2
    return torch.cat((-x[..., half:], x[..., :half]), dim=-1)


class BatchedTurn:
    """``talker.DotsTurn`` for batched stepping: the same reply state machine, split into the phases
    ``BatchedDotsStep`` runs for many replies at once. It owns its FM buffers and a ``BatchedDotsLLM`` row (dots'
    shared workspaces are not used), so replies never need parking."""

    def __init__(self, model, g_cond, llm: BatchedDotsLLM, *, eos_threshold: float, ode=('euler', 10, 1.2),
                 max_patches: int = 500, dit=None, enc=None):
        from amphionlive1 import model as dx
        dx.dots_on_path()
        from dots_tts.models.dots_tts.model import _GenerateState
        from amphionlive1.stream_vocoder import StreamingVocoder
        self.model, self.dots, self.llm = model, model.dots, llm
        self.initial_silence = getattr(model, 'talker_initial_silence', ())
        tok = self.dots.tokenizer
        self.prefix = [] if llm.prefix_length else streaming_prefix_ids(tok)
        self.tce = self.dots.core.text_cond_end_id
        self.yield_id = tok.convert_tokens_to_ids(dx.DOTS_YIELD_TOKEN)
        core = self.dots.core
        device = next(core.parameters()).device
        bucket = self.dots._resolve_generate_length_bucket(max_patches)
        cap = bucket * (core.hidden_patch_size + core.latent_patch_size)
        z = lambda: torch.zeros(1, cap, core.fm_hidden_size, dtype=CUDA_DTYPE, device=device)
        self.state = _GenerateState(fm_seq_len=0, fm_capacity=cap, fm_sequence=z(), fm_cfg_sequence=z(),
                                    fm_null_g_cond=torch.zeros(1, core.fm_hidden_size, dtype=CUDA_DTYPE,
                                                               device=device))
        self.svoc = StreamingVocoder(self.dots._get_vocoder_inference())
        self.row = llm.alloc()
        self.g_cond, self.eos_threshold, self.ode = g_cond, eos_threshold, ode
        self.max_patches = max_patches
        self.started, self.tce_pushed, self.done = False, False, False
        self.chunks, self.patches = [], 0
        self.pending: list = []
        # batched_dit: rows of the DiT / patch encoder pools (taken at the first patch); None: dots' own per-reply
        # path (no row free then, or the reply outgrew the DiT pool).
        self.dit, self.enc = dit, enc
        self.dit_row = self.enc_row = None
        self.dit_off, self.enc_off = dit is None, enc is None

    def _embed(self, ids, hidden_rows):
        if not self.started:
            ids, hidden_rows = self.prefix + ids, [None] * len(self.prefix) + hidden_rows
            self.started = True
        llm = self.dots.core.llm
        dev = llm.get_input_embeddings().weight.device
        emb = llm.get_input_embeddings()(torch.tensor([ids], device=dev))
        rows = [r for r in hidden_rows if r is not None]
        if rows and self.model.bridge is not None:
            mask = torch.tensor([[r is not None for r in hidden_rows]], device=dev)
            ctx = torch.zeros(1, len(ids), rows[0].shape[-1], device=dev, dtype=rows[0].dtype)
            for i, r in enumerate(hidden_rows):
                if r is not None:
                    ctx[0, i] = r
            emb = emb + (self.model.bridge.condition(ctx.to(self.model.bridge.proj.weight.dtype))
                         * mask[..., None]).to(emb.dtype)
        return emb

    # Phase 1: the text slot (``DotsTurn.step`` up to its patch).
    def text_request(self, token, hidden_row, text_finished):
        if token is not None:
            return 'push', self._embed([token], [hidden_row])
        if text_finished and not self.tce_pushed:
            self.tce_pushed = True
            return 'push', self._embed([self.tce], [None])
        if self.tce_pushed:
            return 'repeat', None
        return 'stall', None

    def after_text(self, hidden) -> bool:
        """The text slot's hidden states in (None: repeat the last); returns whether this patch is the last."""
        if hidden is not None:
            self.state.llm_hiddens = hidden
        self.dots._append_hidden_chunk(self.state, self.state.llm_hiddens)
        return self.tce_pushed and self.eos_prob() > self.eos_threshold

    def eos_prob(self) -> float:
        return float(self.dots.core.eos_proj(self.state.llm_hiddens).float().softmax(-1)[0, -1, 1])

    # Phase 2: the patch (DiT), its consumption by the patch encoder, and the patch slot's embedding.
    def decode_patch(self):
        # The patch is used at once by consume_request, before the next reply's DiT overwrites its buffer.
        return self.dots._decode_next_audio(self.state, g_cond=self.g_cond, ode_method=self.ode[0],
                                            num_steps=self.ode[1], guidance_scale=self.ode[2])

    def dit_request(self):
        """This patch's arguments for ``BatchedDiT.decode`` (the DiT noise drawn now, as dots draws it), or None
        when it goes dots' own way (``decode_patch``)."""
        if self.dit_off:
            return None
        st = self.state
        if self.dit_row is None:
            self.dit_row = self.dit.alloc(self.g_cond) if self.patches == 0 else None
            if self.dit_row is None:
                self.dit_off = True
                return None
        if self.patches > self.dit.cap:        # longer than the pool's rows: dots' own cache from here on
            self.dit.export(self.dit_row, st.fm_dit_state, st.fm_sequence, st.fm_seq_len,
                            (self.patches - 1) * self.dit.u)
            self.dit.release(self.dit_row)
            self.dit_row, self.dit_off = None, True
            return None
        noise = torch.randn((1, self.dit.lp, self.dit.D), dtype=st.fm_sequence.dtype, device=st.fm_sequence.device)
        return self.dit_row, st.fm_sequence, st.fm_cfg_sequence, st.fm_seq_len, noise

    def enc_request(self) -> Optional[int]:
        """This reply's patch encoder row, or None (dots' own patch encoder)."""
        if self.enc_off:
            return None
        if self.enc_row is None:
            self.enc_row = self.enc.alloc() if self.patches == 0 else None
            if self.enc_row is None:
                self.enc_off = True
        return self.enc_row

    def consume_front(self, patch):
        """The patch into the FM history and the vocoder's front; returns the patch encoder's input."""
        dots, st = self.dots, self.state
        patch = apply_initial_silence(patch, self.initial_silence, self.patches, self.tce_pushed)
        for_llm = dots._prepare_patch_encoder_input(patch, already_normalized=True)
        dots._append_history_chunk(st, patch)
        self.pending.append(self.svoc.front(dots.core.io_helper.denormalize(patch)))
        return for_llm

    def encode_alone(self, for_llm):
        """dots' own patch encoder for this reply (copy its shared graph output before the next reply uses it)."""
        dots, st = self.dots, self.state
        emb, st.patch_encoder_state = dots._get_patch_encoder_inference().decode_patch_with_state(
            for_llm, st.patch_encoder_state, optimize=dots._optimize_enabled,
            bucket_resolver=dots._resolve_generate_length_bucket, dtype=st.fm_sequence.dtype)
        return emb.clone()

    def consume_request(self, patch):
        return self.encode_alone(self.consume_front(patch))

    def after_consume(self, hidden) -> None:
        self.state.llm_hiddens = hidden
        self.patches += 1

    def push_yield(self) -> float:
        """Text step ``<|audio_gen_yield|>`` (alone: rare); returns the EOS probability on the stop patch."""
        x = self._embed([self.yield_id], [None])
        self.state.llm_hiddens = (self.llm.prefill(self.row, x) if x.shape[1] > 1
                                  else self.llm.step([self.row], x))
        prob = self.eos_prob()
        self.finish()
        return prob

    def finish(self) -> None:
        self.done = True
        self._release()

    def _release(self) -> None:      # TalkerWorker's name for "this reply is over"
        if self.row is not None:
            self.llm.release(self.row)
            self.row = None
        if self.dit_row is not None:
            self.dit.release(self.dit_row)
            self.dit_row = None
        if self.enc_row is not None:
            self.enc.release(self.enc_row)
            self.enc_row = None


class BatchedDotsStep:
    """One ``DotsTurn.step`` for each of several ``BatchedTurn`` (one per reply), in phases."""

    def __init__(self, llm: BatchedDotsLLM, vocoder_batch=None, dit=None, enc=None):
        """``dit`` / ``enc``: ``batched_dit.BatchedDiT`` / ``BatchedPatchEncoder`` (``--batched-dit``): the DiT ODE
        and the patch encoder of every reply with a row in one call each. Without them each reply runs dots' own."""
        from amphionlive1.stream_vocoder import BatchVocoder
        self.llm = llm
        self.voc = vocoder_batch or BatchVocoder()
        self.dit, self.enc = dit, enc
        self.seed = None          # tests: seed(turn, patch index) before each reply's DiT noise

    def _llm(self, turns, xs):
        """Each turn's input slots through the LLM: one-token inputs in one batched call, longer ones alone."""
        out = [None] * len(turns)
        one = [i for i, x in enumerate(xs) if x.shape[1] == 1]
        for i, x in enumerate(xs):
            if x.shape[1] > 1:
                out[i] = self.llm.prefill(turns[i].row, x)
        if one:
            h = self.llm.step([turns[i].row for i in one], torch.cat([xs[i] for i in one]))
            for j, i in enumerate(one):
                out[i] = h[j:j + 1]
        return out

    def _patches(self, turns) -> list:
        """batched_dit: every turn's patch (DiT rows in one call, the others dots' own way, noise drawn in turn
        order), its consumption, and the patch encoder (rows in one call); returns the patch slots' embeddings."""
        patches, reqs, who = [None] * len(turns), [], []
        for j, turn in enumerate(turns):
            if self.seed is not None:
                self.seed(turn, turn.patches)
            try:
                req = turn.dit_request()
            except Exception:           # e.g. no memory to move a long reply to dots' path: end this reply only
                import traceback
                traceback.print_exc()
                turn.finish()
                continue
            if req is None:
                # dots' compiled step returns its graph's output buffer, which the next reply's call overwrites.
                patches[j] = turn.decode_patch().clone()
            else:
                reqs.append(req)
                who.append(j)
        # A first decode only writes scratch. The next decode builds history from the
        # consumed patch, which is fixed silence here. Keep the row and noise draw,
        # and keep mixed batches intact so other replies use the same graph shape.
        if reqs and all(turns[j].patches == 0 and turns[j].initial_silence
                        and not turns[j].tce_pushed for j in who):
            for j, req in zip(who, reqs):
                patches[j] = turns[j].initial_silence[0].to(req[-1])
        elif reqs:
            out = self.dit.decode(reqs)
            for k, j in enumerate(who):
                patches[j] = out[k:k + 1]
        fronts = [None if p is None else turn.consume_front(p) for turn, p in zip(turns, patches)]
        embs, reqs, who = [None] * len(turns), [], []
        for j, turn in enumerate(turns):
            if fronts[j] is None:
                continue
            row = turn.enc_request()
            if row is None:
                embs[j] = turn.encode_alone(fronts[j])
            else:
                reqs.append((row, fronts[j]))
                who.append(j)
        if reqs:
            out = self.enc.decode(reqs)
            for k, j in enumerate(who):
                embs[j] = out[k:k + 1]
        return embs

    @torch.no_grad()
    def run(self, items: list) -> list:
        """``items``: (turn, token, hidden_row, text_finished). Returns (status, audio or None) per item:
        status 'patch', 'eos' or 'stall' as ``DotsTurn.step``."""
        result = [('stall', None)] * len(items)
        reqs = [t.text_request(tok, h, fin) for t, tok, h, fin in items]
        live = [i for i, (kind, _) in enumerate(reqs) if kind != 'stall']
        if not live:
            return result
        push = [i for i in live if reqs[i][0] == 'push']
        hidden = dict(zip(push, self._llm([items[i][0] for i in push], [reqs[i][1] for i in push])))
        stop = {i: items[i][0].after_text(hidden.get(i)) for i in live}
        if self.dit is None and self.enc is None:
            embs = []
            for i in live:
                turn = items[i][0]
                if self.seed is not None:
                    self.seed(turn, turn.patches)
                embs.append(turn.consume_request(turn.decode_patch()))
        else:
            embs = self._patches([items[i][0] for i in live])
            ended = [i for i, e in zip(live, embs) if e is None]
            for i in ended:
                result[i] = ('eos', None)
            embs = [e for e in embs if e is not None]
            live = [i for i in live if i not in ended]
            if not live:
                return result
        h2 = self._llm([items[i][0] for i in live], embs)
        for i, h in zip(live, h2):
            items[i][0].after_consume(h)
        audio = self.voc.run([(items[i][0].svoc, items[i][0].pending.pop()) for i in live])
        for i, a in zip(live, audio):
            turn = items[i][0]
            if stop[i] or turn.patches >= turn.max_patches:
                turn.finish()
                result[i] = ('eos', a)
            else:
                result[i] = ('patch', a)
        return result

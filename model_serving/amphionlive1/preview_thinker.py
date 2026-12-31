"""AmphionLive 1.1 word sampling, with an optional second language state.

The controller owns turn timing, the audio path and tool calls. A writer
selects ordinary reply words. Both streams read the same emitted tokens.
"""
from __future__ import annotations

from contextlib import contextmanager
from copy import deepcopy
from itertools import groupby

import torch
import torch.nn.functional as F

from amphionlive1.batched_thinker import BatchedThinker


class _Writer:
    """Run a residual only on writer rows, including writer-only prefill."""

    def __init__(self, lm, factors):
        self.rows = None
        for name, (a, b) in factors.items():
            lm.get_submodule(name).register_forward_hook(self._projection(a, b))

    def _projection(self, a, b):
        def project(module, inputs, output):
            if self.rows is not None:
                x = inputs[0][self.rows]
                output[self.rows].add_(F.linear(F.linear(x, a), b))
        return project

    @contextmanager
    def use(self, rows):
        self.rows = rows
        try:
            yield
        finally:
            self.rows = None


def _penalties(history, current):
    """Discourage repeated openings and trigrams. Keep interrupted fragments out of history."""
    if not history and len(current) < 4:
        return {}
    bias = {t: -0.45 for reply in history[-2:] for t in reply}
    if not current:
        bias.update({reply[0]: -2.0 for reply in history[-3:]})
    elif len(current) == 1:
        bias.update({reply[1]: -4.0 for reply in history[-4:] if reply[0] == current[0]})
    else:
        a, b = current[-2:]
        for reply in [*history, current]:
            for i in range(len(reply) - (3 if reply is current else 2)):
                if (reply[i], reply[i + 1]) == (a, b):
                    bias[reply[i + 2]] = -10.0
    return bias


def _sample(logits, forbidden, bias, uniform):
    """The preview uses temperature 0.65, top-k 40 and nucleus mass 0.90."""
    scores = logits.index_fill(-1, forbidden, float('-inf'))
    scores.add_(bias.to(scores.dtype))
    top, ids = scores.topk(min(40, scores.shape[-1]), dim=-1)
    prob = (top.float() / 0.65).softmax(-1)
    prob = torch.where((prob.cumsum(-1) - prob) < 0.9, prob, 0.)
    cdf = (prob / prob.sum(-1, keepdim=True).clamp_min(1e-8)).cumsum(-1)
    index = (cdf < uniform[:, None]).sum(-1, keepdim=True).clamp_max(ids.shape[-1] - 1)
    return ids.gather(-1, index)[:, 0]


class PreviewThinker(BatchedThinker):
    def __init__(self, model, **kwargs):
        factors = model.thinker.preview_writer
        self.packed = self.writer = None
        if factors:
            opts = dict(kwargs, max_rows=2 * kwargs['max_rows'], cuda_graph=False)
            self.packed = BatchedThinker(model, **opts)
            self.writer = BatchedThinker(model, cache_view=(self.packed, slice(1, None, 2)), **kwargs)
            self.projections = _Writer(model._causal(), factors)
            kwargs['cache_view'] = (self.packed, slice(0, None, 2))
        super().__init__(model, **kwargs)
        # Listening and tool-only steps need just the controller. Share its cache with
        # the full batch and update the writer before it is asked for a spoken word.
        self.controller = BatchedThinker(model, **kwargs) if self.writer else None
        if self.controller:
            self.controller.pos = self.pos
            self.controller.audio_yield_history = self.audio_yield_history
        self.pending = [[] for _ in self.pos]
        self.inputs = tuple(k for k in vars(self) if k.startswith('in_'))
        self.tool_open, tool_close = model.tool_call_ids
        forbid = [self.pad_id, model.im_start, self.tool_open]
        self.forbid = torch.tensor(forbid, device=self.device)
        self.control = {*forbid, model.im_end, tool_close}
        self.tool_rows = torch.zeros(self.max_rows, dtype=torch.bool, device=self.device)
        self.uniform = torch.full((self.max_rows,), 0.5, device=self.device)
        self.bias = torch.zeros(self.max_rows, self.causal.lm_head.weight.shape[0], device=self.device)
        self.current = [[] for _ in self.pos]
        self.history = [[] for _ in self.pos]

    def capture_all(self, *args, **kwargs):
        n = super().capture_all(*args, **kwargs)
        return n + (self.controller.capture_all(*args, **kwargs) if self.controller else 0)

    @torch.no_grad()
    def _flush(self, r):
        slots = self.pending[r]
        if not slots:
            return None
        if self.writer.pos[r] + len(slots) != self.pos[r]:
            raise RuntimeError('Writer lost deferred input')
        # Closed microphone frames and open text-only slots use different fusion masks.
        # Replay each contiguous group once. The two streams share the audio projection.
        with self._autocast(), self.projections.use(slice(None)):
            for audio, run in groupby(slots, key=lambda slot: isinstance(slot, tuple)):
                chunk = list(run)
                user = None
                if audio:
                    chunk, frames = zip(*chunk)
                    features = torch.stack(frames)[None].to(self.device, torch.float32)
                    user = self.model.project_user(features)
                ids = torch.tensor([chunk], device=self.device)
                embeds = self.causal.get_input_embeddings()(ids)
                last = self.writer.prefill(r, embeds, user=user.to(embeds.dtype) if audio else None)
        slots.clear()
        return last

    @torch.no_grad()
    def prefill(self, r, embeds, **kwargs):
        self._flush(r)
        result = super().prefill(r, embeds, **kwargs)
        if self.writer:
            with self.projections.use(slice(None)):
                self.writer.prefill(r, embeds, **kwargs)
        return result

    def _step_body(self, b, Lb):
        if self.writer:
            # Interleave rows for one shared dense projection per layer.
            for name in self.inputs:
                x = getattr(self, name)[:b]
                packed = getattr(self.packed, name)[:2 * b]
                packed.view(b, 2, *x.shape[1:]).copy_(x[:, None])
            # A mixed batch still serves other callers. Don't advance the writer on rows
            # with a pending call. Inactive keys always use the cache's reserved final slot.
            pending = self.tool_rows[:b]
            self.packed.in_active[1:2 * b:2].masked_fill_(pending, False)
            self.packed.in_pos[1:2 * b:2].masked_fill_(pending, self.max_len - 1)
            self.packed.in_mpos[1:2 * b:2].masked_fill_(pending, 0)
            with self.projections.use(slice(1, None, 2)):
                values = self.packed._step_body(2 * b, Lb, return_logits=True)
            token, alt, margin, yprob, hidden = (x[::2] for x in values[:-1])
            logits = values[-1][1::2]
        else:
            token, alt, margin, yprob, hidden, logits = super()._step_body(b, Lb, return_logits=True)

        word = _sample(logits, self.forbid, self.bias[:b], self.uniform[:b])
        use_writer = (self.in_active[:b] & ~self.in_closed[:b] & ~self.in_yield[:b] & ~self.tool_rows[:b]
                      & (self.in_token[:b] != self.model.im_end) & (token != self.pad_id)
                      & (token != self.model.im_start) & (token != self.tool_open))
        return torch.where(use_writer, word, token), alt, margin, yprob, hidden.contiguous()

    def _update_words(self, r, row):
        if row.get('tool_payload'):
            return
        token = int(row['token'])
        current, history = self.current[r], self.history[r]
        if row['yield_in'] or token == self.model.im_start:
            current.clear()
        elif row['closed'] or token == self.model.im_end:
            if len(current) >= 3:
                history.append(current.copy())
                del history[:-8]
            current.clear()
        elif token not in self.control:
            current.append(token)
        self.bias[r].zero_()
        penalties = _penalties(history, current)
        if penalties:
            ids = torch.tensor(list(penalties), device=self.device)
            scores = torch.tensor(list(penalties.values()), device=self.device, dtype=self.bias.dtype)
            self.bias[r].index_copy_(0, ids, scores)

    @staticmethod
    def _controller_only(row):
        return (row.get('tool_payload') or row.get('header_step')
                or (row['closed'] and not row['yield_in'] and row['user'] is not None))

    def _listen(self, rows, n_rows, **kwargs):
        # The last header slot can select a tool or begin speech. In the first
        # case the writer stays deferred through the entire tool payload.
        for row in rows:
            r = row['row']
            slot = int(row['token'])
            if row['user'] is not None:
                slot = slot, row['user'].detach().reshape(-1).clone()
            self.pending[r].append(slot)
            self._update_words(r, row)
        self.controller.yield_readout = self.yield_readout
        self.controller.yield_null_logit_penalty = self.yield_null_logit_penalty
        result = self.controller.step(rows, n_rows, **kwargs)
        tokens = result[0]
        for row in rows:
            r = row['row']
            if (row.get('header_step') == 'word' and tokens[r] not in (self.pad_id, self.model.im_start,
                                                                       self.tool_open)):
                hidden = self._flush(r)
                with self._autocast():
                    logits = self.causal.lm_head(hidden[None])
                tokens[r] = int(_sample(logits, self.forbid, self.bias[r:r + 1], self.uniform[r:r + 1]).item())
            elif len(self.pending[r]) >= 256:
                self._flush(r)
        return result

    @torch.no_grad()
    def step(self, rows, n_rows, **kwargs):
        self.uniform.uniform_(1e-6, 1.0 - 1e-6)
        for row in rows:
            if row.get('tool_payload') and (row['user'] is not None or row['closed'] or row['yield_in']):
                raise ValueError('Tool arguments must be open text slots')
        if self.controller and rows and all(self._controller_only(row) for row in rows):
            return self._listen(rows, n_rows, **kwargs)
        calls = [False] * n_rows
        for row in rows:
            r = row['row']
            calls[r] = row.get('tool_payload', False)
            if self.writer and calls[r]:
                self.pending[r].append(int(row['token']))
            else:
                self._flush(r)
            self._update_words(r, row)
        self.tool_rows[:n_rows].copy_(torch.tensor(calls), non_blocking=True)
        result = super().step(rows, n_rows, **kwargs)
        if self.writer:
            for row in rows:
                r = row['row']
                if not calls[r]:
                    self.writer.pos[r] = self.pos[r]
        return result

    def _forget(self, r):
        self.pending[r].clear()
        self.current[r].clear()
        self.history[r].clear()
        self.bias[r].zero_()
        self.tool_rows[r] = False

    def reset_row(self, r, **kwargs):
        super().reset_row(r, **kwargs)
        if self.writer:
            self.writer.reset_row(r, **kwargs)
        self._forget(r)

    def move_row(self, src, dst):
        if src == dst:
            return
        super().move_row(src, dst)
        if self.writer:
            self.writer.move_row(src, dst)
            self.pending[dst] = self.pending[src].copy()
        self.current[dst] = self.current[src].copy()
        self.history[dst] = deepcopy(self.history[src])
        self.bias[dst].copy_(self.bias[src])
        self._forget(src)

    def snapshot(self, r):
        self._flush(r)
        snap = super().snapshot(r)
        if self.writer:
            snap['writer'] = self.writer.snapshot(r)
        return snap

    def restore(self, r, snap, **kwargs):
        super().restore(r, snap, **kwargs)
        if self.writer:
            self.writer.restore(r, snap['writer'], **kwargs)
        # Snapshots are shared prompt prefixes and must never carry another call's words.
        self._forget(r)

    def evict(self, r, keep, window):
        self._flush(r)
        count = super().evict(r, keep, window)
        if self.writer and self.writer.evict(r, keep, window) != count:
            raise RuntimeError('Writer and controller cache positions diverged')
        return count

"""dots' vocoder decoder, streamed with per-layer caches instead of re-decoding a window.

dots' ``VocoderInference.stream_step`` decodes a fixed window every patch: the 4 new latent frames plus the decoder's
whole left receptive field and its lookahead, 33 frames, for 4 frames of new audio (~29 ms of a ~54 ms patch on an
H20). Every layer of the decoder is causal except ``conv_pre`` (lookahead ``L``), so it can run on the new frames
only, each layer keeping the inputs its next call needs:

- causal ``Conv1d`` (left pad ``d(k-1)``): the last ``d(k-1)`` inputs (zeros at the start, as its padding);
- causal ``ConvTranspose1d`` (kernel ``2s``): the last input;
- ``UpSample1d`` (causal, transposed FIR of ``k`` taps, ratio ``r``): the last ``k/r - 1`` inputs;
- ``LowPassFilter1d`` (causal, replicate padding): the last ``k - 1`` inputs (the first sample repeated at the start);
- ``conv_pre`` (centred, ``2L+1`` taps): the last ``2L`` frames, emitting each frame once ``L`` later ones arrived.

Same audio as the windowed decoder (which equals decoding the whole reply at once on the frames it emits: dots sizes
the window to the receptive field) up to float rounding. The windowed path never flushes the last ``L`` frames of a
reply, and neither does this. State is batched (``[B, ...]``) so rows can be stacked.
"""
from __future__ import annotations

import torch
import torch.nn.functional as F


class StreamingDecoder:
    """Cached streaming forward of ``dots`` ``Decoder`` (``vocoder.decoder``) for ``batch`` streams."""

    def __init__(self, decoder):
        self.dec = decoder
        self.L = (decoder.conv_pre.kernel_size[0] - 1) // 2

    def init_state(self, batch: int, device, dtype) -> dict:
        return {'n': 0}            # layer states are created lazily on first use (shapes from the inputs)

    # ---------------------------------------------------------------- primitives

    @staticmethod
    def _causal_conv(layer, x, st, key):
        ctx = layer.left_padding
        if ctx == 0:
            return layer(x)
        prev = st.get(key)
        if prev is None:
            prev = x.new_zeros(x.shape[0], x.shape[1], ctx)
        z = torch.cat([prev, x], dim=-1)
        _keep(st, key, z[..., -ctx:])
        # The module pads ``ctx`` zeros on the left again; its last T outputs are the ones over ``z``.
        return layer(z)[..., -x.shape[-1]:]

    @staticmethod
    def _conv_transpose(layer, x, st, key):
        s = layer.stride[0] if isinstance(layer.stride, tuple) else layer.stride
        prev = st.get(key)
        if prev is None:
            prev = x.new_zeros(x.shape[0], x.shape[1], 1)
        z = torch.cat([prev, x], dim=-1)
        _keep(st, key, z[..., -1:])
        return layer(z)[..., s:s + x.shape[-1] * s]

    @staticmethod
    def _upsample(up, x, st, key):
        r, k = up.ratio, up.kernel_size
        keep = k // r - 1
        prev = st.get(key)
        if prev is None:
            prev = x.new_zeros(x.shape[0], x.shape[1], keep)
        z = torch.cat([prev, x], dim=-1)
        _keep(st, key, z[..., -keep:])
        C = x.shape[1]
        filt = up.filter.expand(C, -1, -1) if up.fixed_filter else up.filter
        y = r * F.conv_transpose1d(z, filt.to(z.dtype), stride=r, groups=C)
        return y[..., keep * r:keep * r + x.shape[-1] * r]

    @staticmethod
    def _lowpass(lp, x, st, key):
        k = lp.kernel_size
        prev = st.get(key)
        if prev is None:
            prev = x[..., :1].expand(-1, -1, k - 1)           # replicate padding at the start
        z = torch.cat([prev, x], dim=-1)
        _keep(st, key, z[..., -(k - 1):])
        C = x.shape[1]
        filt = lp.filter.expand(C, -1, -1) if lp.fixed_filter else lp.filter
        return F.conv1d(z, filt.to(z.dtype), stride=lp.stride, groups=C)

    def _activation(self, act, x, st, key):
        x = self._upsample(act.upsample, x, st, key + '.up')
        x = act.act(x)
        return self._lowpass(act.downsample.lowpass, x, st, key + '.down')

    def _amp(self, block, x, st, key):
        acts1, acts2 = block.activations[::2], block.activations[1::2]
        for i, (c1, c2, a1, a2) in enumerate(zip(block.convs1, block.convs2, acts1, acts2)):
            xt = self._activation(a1, x, st, f'{key}.{i}.a1')
            xt = self._causal_conv(c1, xt, st, f'{key}.{i}.c1')
            xt = self._activation(a2, xt, st, f'{key}.{i}.a2')
            xt = self._causal_conv(c2, xt, st, f'{key}.{i}.c2')
            x = xt + x
        return x

    # ---------------------------------------------------------------- one call

    @torch.no_grad()
    def step(self, frames: torch.Tensor, st: dict) -> torch.Tensor:
        """``frames`` [B, C, T] new decoder-input frames (after the LSTM); returns [B, 1, samples] of the frames that
        became final (``T`` of them, ``T - L`` on the first call)."""
        dec, L = self.dec, self.L
        frames = frames.to(next(dec.conv_pre.parameters()).dtype)
        buf = st.get('pre')
        if buf is None:
            buf = frames.new_zeros(frames.shape[0], frames.shape[1], L)       # conv_pre's left zero padding
        buf = torch.cat([buf, frames], dim=-1)
        n_out = buf.shape[-1] - 2 * L
        st['n'] += frames.shape[-1]
        if n_out <= 0:
            st['pre'] = buf.clone()
            return frames.new_zeros(frames.shape[0], 1, 0)
        x = dec.conv_pre(buf)[..., L:L + n_out]
        _keep(st, 'pre', buf[..., -2 * L:])
        for i in range(dec.num_upsamples):
            for j, up in enumerate(dec.ups[i]):
                x = self._conv_transpose(up, x, st, f'ups.{i}.{j}')
            xs = None
            for j in range(dec.num_kernels):
                y = self._amp(dec.resblocks[i * dec.num_kernels + j], x, st, f'res.{i}.{j}')
                xs = y if xs is None else xs + y
            x = xs / dec.num_kernels
        x = self._activation(dec.activation_post, x, st, 'post')
        x = self._causal_conv(dec.conv_post, x, st, 'conv_post')
        if dec.h.get('use_tanh_at_final', True):
            return torch.tanh(x)
        return torch.clamp(x, min=-1.0, max=1.0)


def _keep(st: dict, key: str, value: torch.Tensor) -> None:
    """A layer's carried inputs: written in place once they exist (a graph replays over fixed addresses)."""
    cur = st.get(key)
    if cur is not None and cur.shape == value.shape:
        cur.copy_(value)
    else:
        st[key] = value.clone()


class GraphedDecoder:
    """``StreamingDecoder.step`` for steady ``T``-frame calls replayed from one CUDA graph. The layer states live in
    one flat buffer (views per layer), so a reply's state is one tensor: ``load`` / ``save`` copy it in and out."""

    def __init__(self, sd: StreamingDecoder, template: dict, frames: torch.Tensor):
        self.sd = sd
        keys = [k for k, v in template.items() if isinstance(v, torch.Tensor)]
        dtype = template[keys[0]].dtype
        sizes = [template[k].numel() for k in keys]
        self.flat = torch.zeros(sum(sizes), dtype=dtype, device=frames.device)
        self.views, off = {'n': 0}, 0
        for k, n in zip(keys, sizes):
            self.views[k] = self.flat[off:off + n].view(template[k].shape)
            off += n
        self.layout = [(k, template[k].shape) for k in keys]
        self.frames = frames.clone()
        st = self.views
        side = torch.cuda.Stream(frames.device)
        side.wait_stream(torch.cuda.current_stream(frames.device))
        with torch.cuda.stream(side):
            for _ in range(2):
                sd.step(self.frames, st)
        torch.cuda.current_stream(frames.device).wait_stream(side)
        self.graph = torch.cuda.CUDAGraph()
        with torch.cuda.graph(self.graph, capture_error_mode='thread_local'):
            self.out = sd.step(self.frames, st)

    def pack(self, st: dict) -> torch.Tensor:
        return torch.cat([st[k].reshape(-1).to(self.flat.dtype) for k, _ in self.layout])

    def run(self, frames: torch.Tensor, flat: torch.Tensor) -> torch.Tensor:
        self.flat.copy_(flat)
        self.frames.copy_(frames)
        self.graph.replay()
        flat.copy_(self.flat)
        return self.out.clone()


class StreamingVocoder:
    """Drop-in for the ``stream_step`` a ``DotsTurn`` calls: dots' LSTM front (``_decode_stream_latents``) and the
    cached decoder. One instance per reply (it holds the reply's state)."""

    def __init__(self, inference, batch: int = 1, cuda_graph: bool = True):
        self.inf = inference
        self.decoder = _decoder_for(inference.vocoder.decoder)
        self.lstm = inference._init_lstm_stream_state(batch)
        self.state = self.decoder.init_state(batch, None, None)
        self.flat = None              # the state packed for the graph, after the eager first calls
        self.cuda_graph = cuda_graph

    @torch.no_grad()
    @torch.autocast(enabled=False, device_type='cuda')
    def front(self, latent_patch: torch.Tensor) -> torch.Tensor:
        """dots' LSTM front for one patch: the decoder input frames [1, C, T] (this reply's LSTM state advances)."""
        x, self.lstm = self.inf._decode_stream_latents(latent_patch.transpose(1, 2), self.lstm)
        return x

    @property
    def batchable(self) -> bool:
        """Past the eager first calls: the decoder state is packed and can run in a batch."""
        return self.flat is not None

    @torch.no_grad()
    @torch.autocast(enabled=False, device_type='cuda')
    def step(self, latent_patch: torch.Tensor) -> torch.Tensor:
        return self.decode(self.front(latent_patch))

    @torch.no_grad()
    @torch.autocast(enabled=False, device_type='cuda')
    def decode(self, x: torch.Tensor) -> torch.Tensor:
        if self.flat is not None:
            return _graph_for(self.decoder, self.state, x).run(x, self.flat)
        out = self.decoder.step(x, self.state)
        # Once every layer state exists and calls are full-size, continue from the graph.
        if self.cuda_graph and x.is_cuda and self.state['n'] > 2 * self.decoder.L and 'conv_post' in self.state:
            self.flat = _graph_for(self.decoder, self.state, x).pack(self.state)
        return out


_DECODERS: dict[int, StreamingDecoder] = {}


def _decoder_for(decoder) -> StreamingDecoder:
    d = _DECODERS.get(id(decoder))
    if d is None:
        d = _DECODERS[id(decoder)] = StreamingDecoder(decoder)
    return d


_GRAPHS: dict[tuple, GraphedDecoder] = {}


def _graph_for(sd: StreamingDecoder, template: dict, frames: torch.Tensor) -> GraphedDecoder:
    key = (id(sd), tuple(frames.shape), frames.dtype)
    g = _GRAPHS.get(key)
    if g is None:
        scratch = {k: (v.clone() if isinstance(v, torch.Tensor) else v) for k, v in template.items()}
        g = _GRAPHS[key] = GraphedDecoder(sd, scratch, frames)
    return g


class BatchVocoder:
    """The cached decoder for several replies in one graph replay (``b`` rows, ``ROW_BUCKETS``). Each reply keeps
    its own packed state (``StreamingVocoder.flat``); a call gathers the rows' states into the batch graph's buffer
    with one index (layer by layer the batch layout is ``[b, ...]``), replays, and scatters them back."""

    BUCKETS = (1, 2, 3, 4, 6, 8, 12, 16)

    def __init__(self):
        self.graphs: dict[tuple, tuple] = {}

    def _graph(self, sv: 'StreamingVocoder', b: int, x: torch.Tensor):
        key = (id(sv.decoder), b, tuple(x.shape[1:]), x.dtype)
        got = self.graphs.get(key)
        if got is None:
            sd = sv.decoder
            st = sd.init_state(b, None, None)
            probe = torch.randn(b, *x.shape[1:], device=x.device, dtype=x.dtype) * 0.1
            for _ in range(3):
                sd.step(probe, st)
            g = GraphedDecoder(sd, {k: (v.clone() if isinstance(v, torch.Tensor) else v) for k, v in st.items()},
                               probe)
            one = _graph_for(sd, {k: (v[:1].clone() if isinstance(v, torch.Tensor) else v) for k, v in st.items()},
                             probe[:1])
            # Row r's packed state -> the batch buffer: per layer, rows are contiguous blocks.
            N, idx, off = one.flat.numel(), [], 0
            for (k1, shape1), (k2, shape2) in zip(one.layout, g.layout):
                assert k1 == k2 and tuple(shape2[1:]) == tuple(shape1[1:]), (k1, shape1, shape2)
                n = int(torch.Size(shape1).numel())
                idx.append((torch.arange(b, device=x.device)[:, None] * N + off
                            + torch.arange(n, device=x.device)[None, :]).reshape(-1))
                off += n
            got = self.graphs[key] = (g, torch.cat(idx), N)
        return got

    @torch.no_grad()
    @torch.autocast(enabled=False, device_type='cuda')
    def run(self, items: list) -> list:
        """``items``: (StreamingVocoder, decoder input [1, C, T]); returns each one's audio, in order."""
        out = [None] * len(items)
        ready = [i for i, (sv, _) in enumerate(items) if sv.batchable]
        for i, (sv, x) in enumerate(items):
            if i not in ready:
                out[i] = sv.decode(x)
        for start in range(0, len(ready), self.BUCKETS[-1]):
            group = ready[start:start + self.BUCKETS[-1]]
            n = len(group)
            b = next(bb for bb in self.BUCKETS if bb >= n)
            sv0, x0 = items[group[0]]
            g, idx, N = self._graph(sv0, b, x0)
            rows = [items[i][0].flat for i in group] + [items[group[0]][0].flat] * (b - n)
            stacked = torch.stack(rows).reshape(-1)
            xs = [items[i][1] for i in group] + [x0] * (b - n)
            g.flat.copy_(stacked[idx])
            g.frames.copy_(torch.cat(xs))
            g.graph.replay()
            back = stacked.clone()
            back[idx] = g.flat
            back = back.view(b, N)
            for j, i in enumerate(group):
                items[i][0].flat.copy_(back[j])
                out[i] = g.out[j:j + 1].clone()
        return out

"""Live user channel: the Nemotron frames an offline encoding of the whole recording gives, computed as the
microphone audio arrives.

The Nemotron encoder is ``chunked_limited`` with causal convolutions and causal subsampling, so NeMo's cache-aware
streaming step reproduces the offline frames: chunks of two encoder frames (16 mel frames, 9 for the first), each
with the 9 mel frames before it for the subsampling convolutions, and the attention / convolution caches carried
between chunks. Mel frames are local (a 512-sample window every 160 samples, no feature normalization), so each is
computed once all of its window has arrived. As in training, ``user_lag`` blocks of silence go in front.

After the first chunk every chunk has the same shapes (the attention cache is fixed-size; how much of it is filled
lives on the device), so on CUDA the step is replayed from a CUDA graph (captured once per encoder, shared by the
sessions that run one at a time): about 15 ms instead of 35-50 ms of kernel launches, with identical frames.

Encoder frame ``k`` (``k`` odd) is ready once padded sample ``1280 k + 256`` has arrived: a chunk ends 16 ms into
the next block.
"""
from __future__ import annotations

from dataclasses import dataclass

import torch

from amphionlive1.encoder import FRAME_SAMPLES

HOP = 160          # mel hop (10 ms)
HALF_WINDOW = 256  # n_fft // 2: a centred frame reads this far either side


class _GraphedStep:
    """One full-cache chunk step captured as a CUDA graph; inputs and caches live in its static buffers."""

    def __init__(self, enc, chunk_len: int, drop_extra: int, cache: list, device):
        self.chunk = torch.zeros(1, enc._feat_in, chunk_len, device=device)
        self.length = torch.tensor([chunk_len], device=device)
        self.cache = [c.clone() for c in cache]
        self.owner = None

        def step():
            return enc.cache_aware_stream_step(
                processed_signal=self.chunk, processed_signal_length=self.length, cache_last_channel=self.cache[0],
                cache_last_time=self.cache[1], cache_last_channel_len=self.cache[2], keep_all_outputs=True,
                drop_extra_pre_encoded=drop_extra)
        side = torch.cuda.Stream(device)
        side.wait_stream(torch.cuda.current_stream(device))
        saved = [c.clone() for c in self.cache]
        with torch.cuda.stream(side):
            for _ in range(3):
                step()
        torch.cuda.current_stream(device).wait_stream(side)
        self.graph = torch.cuda.CUDAGraph()
        with torch.cuda.graph(self.graph, capture_error_mode='thread_local'):
            self.out = step()
        for c, s in zip(self.cache, saved):
            c.copy_(s)

    def run(self, chunk: torch.Tensor):
        self.chunk.copy_(chunk)
        self.graph.replay()
        out, out_len, *cache = self.out
        for c, new in zip(self.cache, cache):
            c.copy_(new)
        return out, out_len


class _GraphedMel:
    """The preprocessor over a fixed-length segment, captured as a CUDA graph."""

    def __init__(self, pre, seg_len: int, device):
        self.seg = torch.zeros(1, seg_len, device=device)
        self.length = torch.tensor([seg_len], device=device)
        side = torch.cuda.Stream(device)
        side.wait_stream(torch.cuda.current_stream(device))
        with torch.cuda.stream(side):
            for _ in range(3):
                pre(input_signal=self.seg, length=self.length)
        torch.cuda.current_stream(device).wait_stream(side)
        self.graph = torch.cuda.CUDAGraph()
        with torch.cuda.graph(self.graph, capture_error_mode='thread_local'):
            self.feats, _ = pre(input_signal=self.seg, length=self.length)

    def run(self, seg: torch.Tensor) -> torch.Tensor:
        self.seg.copy_(seg[None])
        self.graph.replay()
        return self.feats[0].float()


_GRAPHS: dict[int, _GraphedStep] = {}
_MEL_GRAPHS: dict[int, _GraphedMel] = {}


@dataclass(frozen=True)
class SilencePrime:
    """Read-only encoder state at a chunk boundary after synthetic silence."""

    frames: int
    cache: tuple[torch.Tensor, ...]
    audio: torch.Tensor
    audio_base: int
    mel: torch.Tensor
    mel_base: int
    mel_used: int


@torch.no_grad()
def build_silence_prime(nemotron, frames: int):
    if type(frames) is not int or frames < 0 or frames % 2:
        raise ValueError('encoder_prime_frames must be a nonnegative even integer (two frames per chunk)')
    if frames == 0:
        return None
    stream = LiveUserEncoder(nemotron, user_lag=0, cuda_graph=False, use_prime=False)
    produced = stream.push(torch.zeros(frames * FRAME_SAMPLES))
    if produced != frames:
        raise ValueError(f'encoder prime requested {frames} frames but produced {produced}')
    # Clone the short tails so the snapshot does not retain the entire synthetic waveform.
    return SilencePrime(frames, tuple(stream.cache), stream.audio.clone(), stream.audio_base,
                        stream.mel.clone(), stream.mel_base, stream.mel_used)


class LiveUserEncoder:
    def __init__(self, nemotron, *, user_lag: int = 1, device=None, cuda_graph: bool = True,
                 use_prime: bool = True):
        self.pre, self.enc = nemotron.preprocessor, nemotron.encoder
        self.device = device or next(nemotron.parameters()).device
        self.enc.setup_streaming_params()
        cfg = self.enc.streaming_cfg
        if not (isinstance(cfg.chunk_size, list) and isinstance(cfg.pre_encode_cache_size, list)):
            raise ValueError(f'expected causal striding subsampling, got {cfg}')
        self.first_mel, self.chunk_mel = cfg.chunk_size
        self.pre_cache = cfg.pre_encode_cache_size[1]
        self.drop_extra = cfg.drop_extra_pre_encoded
        prime = getattr(nemotron, 'silence_prime', None) if use_prime else None
        self.prime = prime
        self.cache = ([c.clone() for c in prime.cache] if prime is not None else
                      list(self.enc.get_initial_cache_state(batch_size=1, dtype=torch.float32, device=self.device)))
        self._init_stream(prime, user_lag)
        self.cuda_graph = cuda_graph and self.device.type == 'cuda'

    def _init_stream(self, prime, user_lag):
        # Only the feature extractor's private sample/mel clock includes the prime.
        # Public frame zero, the microphone lag and frame availability stay on the session clock.
        self.audio = torch.zeros(int(user_lag) * FRAME_SAMPLES)
        if prime is not None:
            self.audio = torch.cat([prime.audio, self.audio])
        self.audio_base = prime.audio_base if prime is not None else 0
        self.mel = prime.mel.clone() if prime is not None else torch.zeros(self.enc._feat_in, 0)
        self.mel_base = prime.mel_base if prime is not None else 0
        self.mel_used = prime.mel_used if prime is not None else 0
        self.frames: list[torch.Tensor] = []

    @property
    def samples(self) -> int:
        return self.audio_base + self.audio.numel()

    @torch.no_grad()
    def push(self, pcm: torch.Tensor) -> int:
        """Append 16 kHz mono float audio; encode every chunk whose audio is complete. Returns frames ready."""
        self.audio = torch.cat([self.audio, pcm.to(torch.float32).reshape(-1).cpu()])
        with torch.autocast(device_type=self.device.type, enabled=False):
            while True:
                first = self.mel_used == 0
                end = self.mel_used + (self.first_mel if first else self.chunk_mel)
                if self.samples < (end - 1) * HOP + HALF_WINDOW:
                    break                    # the chunk's last mel window is not complete yet
                self._extend_mel(end)
                start = self.mel_used if first else self.mel_used - self.pre_cache
                chunk = self.mel[:, start - self.mel_base:end - self.mel_base][None]
                graph = self._graph() if not first else None
                if graph is not None:
                    out, out_len = graph.run(chunk)
                else:
                    out, out_len, *cache = self.enc.cache_aware_stream_step(
                        processed_signal=chunk, processed_signal_length=torch.tensor([chunk.shape[-1]], device=self.device),
                        cache_last_channel=self.cache[0], cache_last_time=self.cache[1],
                        cache_last_channel_len=self.cache[2], keep_all_outputs=True,
                        drop_extra_pre_encoded=0 if first else self.drop_extra)
                    self.cache = cache
                # Frames stay on the GPU (the Thinker reads them there); a graph's output buffer is reused, so copy.
                self.frames.extend(out[0, :, :int(out_len[0])].transpose(0, 1).float().clone())
                self.mel_used = end
                # Keep only what later chunks read.
                keep_mel = self.mel_used - self.pre_cache - self.mel_base
                if keep_mel > 0:
                    self.mel, self.mel_base = self.mel[:, keep_mel:], self.mel_base + keep_mel
        return len(self.frames)

    def reset_acoustic_cache(self):
        """Restart acoustic context after omitted silence without changing the frame clock."""
        initial = (self.prime.cache if self.prime is not None else
                   self.enc.get_initial_cache_state(batch_size=1, dtype=torch.float32, device=self.device))
        for cache, initial_cache in zip(self.cache, initial):
            cache.copy_(initial_cache)

    def _graph(self):
        """The shared graphed step, holding this session's caches."""
        if not self.cuda_graph:
            return None
        graph = _GRAPHS.get(id(self.enc))
        if graph is None:
            graph = _GRAPHS[id(self.enc)] = _GraphedStep(self.enc, self.chunk_mel + self.pre_cache, self.drop_extra,
                                                         self.cache, self.device)
        if graph.owner is not self:
            if graph.owner is not None:
                for mine, active in zip(graph.owner.cache, graph.cache):
                    mine.copy_(active)
            for c, mine in zip(graph.cache, self.cache):
                c.copy_(mine)
            graph.owner = self
        return graph

    def _extend_mel(self, upto: int) -> None:
        """Mel frames up to ``upto`` (exclusive): a hop-aligned segment from 4 frames before the first new one (so
        pre-emphasis and the STFT padding at its start never reach it; a segment at 0 starts where the recording
        does, as offline) to the end of the last new frame's window. Past the start its length is fixed, so the
        preprocessor runs from a CUDA graph."""
        done = self.mel_base + self.mel.shape[1]
        if upto <= done:
            return
        seg_start = max(0, (done - 4) * HOP)
        seg_end = (upto - 1) * HOP + HALF_WINDOW
        seg = self.audio[seg_start - self.audio_base:seg_end - self.audio_base].to(self.device)
        first = seg_start // HOP
        if self.cuda_graph and done - first == 4 and upto - done == self.chunk_mel:
            graph = _MEL_GRAPHS.get(id(self.pre))
            if graph is None:
                graph = _MEL_GRAPHS[id(self.pre)] = _GraphedMel(self.pre, seg.numel(), self.device)
            new = graph.run(seg)[:, 4:4 + self.chunk_mel].clone()
        else:
            feats, _ = self.pre(input_signal=seg[None].float(), length=torch.tensor([seg.numel()], device=self.device))
            new = feats[0, :, done - first:upto - first].float()
        self.mel = torch.cat([self.mel.to(self.device), new], dim=1)
        drop = max(0, (upto - 4) * HOP - self.audio_base)
        if drop > 0:
            self.audio, self.audio_base = self.audio[drop:], self.audio_base + drop


class PooledUserEncoder(LiveUserEncoder):
    """``LiveUserEncoder`` whose chunk steps run batched with other sessions' (``BatchedEncoder``): ``push`` only
    buffers audio; ``BatchedEncoder.run`` encodes every complete chunk. Its attention / convolution caches live in a
    row of the pool."""

    def __init__(self, pool: 'BatchedEncoder', *, user_lag: int = 1):
        self.pool = pool
        self.pre, self.enc = pool.pre, pool.enc
        self.device = pool.device
        self.first_mel, self.chunk_mel = pool.first_mel, pool.chunk_mel
        self.pre_cache, self.drop_extra = pool.pre_cache, pool.drop_extra
        self._init_stream(pool.prime, user_lag)
        self.cuda_graph = pool.cuda_graph
        self.row = pool.alloc_row()

    @torch.no_grad()
    def push(self, pcm: torch.Tensor) -> int:
        self.audio = torch.cat([self.audio, pcm.to(torch.float32).reshape(-1).cpu()])
        return len(self.frames)

    def reset_acoustic_cache(self):
        self.pool.reset_row(self.row)

    @property
    def next_mel_end(self):
        return self.mel_used + (self.first_mel if not self.mel_used else self.chunk_mel)

    @property
    def chunk_ready(self):
        return self.samples >= (self.next_mel_end - 1) * HOP + HALF_WINDOW

    def next_chunk(self):
        """The next chunk's mel ``[feat, len]`` and whether it is the first, or None while its audio is incomplete."""
        first = self.mel_used == 0
        end = self.next_mel_end
        if not self.chunk_ready:
            return None
        with torch.autocast(device_type=self.device.type, enabled=False):
            self._extend_mel(end)
        start = self.mel_used if first else self.mel_used - self.pre_cache
        return self.mel[:, start - self.mel_base:end - self.mel_base], first

    def accept(self, out: torch.Tensor) -> None:
        """Frames ``[T, D]`` of the chunk ``next_chunk`` gave."""
        self.frames.extend(out.float())
        self.mel_used += self.first_mel if self.mel_used == 0 else self.chunk_mel
        keep_mel = self.mel_used - self.pre_cache - self.mel_base
        if keep_mel > 0:
            self.mel, self.mel_base = self.mel[:, keep_mel:], self.mel_base + keep_mel

    def close(self) -> None:
        if self.row is not None:
            self.pool.free_row(self.row)
            self.row = None


class _GraphedBatchStep:
    """The full-cache chunk step for ``b`` rows as a CUDA graph over static input, cache and output buffers."""

    def __init__(self, pool: 'BatchedEncoder', b: int):
        enc, dev = pool.enc, pool.device
        self.chunk = torch.zeros(b, enc._feat_in, pool.chunk_mel + pool.pre_cache, device=dev)
        self.length = torch.full((b,), self.chunk.shape[-1], device=dev, dtype=torch.long)
        self.cache = [c[:, :b].clone() if c.dim() > 1 else c[:b].clone() for c in pool.cache]

        def step():
            return enc.cache_aware_stream_step(
                processed_signal=self.chunk, processed_signal_length=self.length, cache_last_channel=self.cache[0],
                cache_last_time=self.cache[1], cache_last_channel_len=self.cache[2], keep_all_outputs=True,
                drop_extra_pre_encoded=pool.drop_extra)
        side = torch.cuda.Stream(dev)
        side.wait_stream(torch.cuda.current_stream(dev))
        with torch.cuda.stream(side):
            for _ in range(3):
                step()
        torch.cuda.current_stream(dev).wait_stream(side)
        self.graph = torch.cuda.CUDAGraph()
        with torch.cuda.graph(self.graph, capture_error_mode='thread_local'):
            self.out = step()


class BatchedEncoder:
    """The Nemotron chunk step for many sessions at once. Caches are pooled ``[layers, R, ...]`` (one row per
    session); a step gathers the rows with a chunk ready into a ``b``-row graph (``ROW_BUCKETS``), replays it and
    scatters the caches back. NeMo masks each row's attention cache by its own ``cache_last_channel_len``, so rows
    at different points of their session batch together. A session's first chunk (shorter, no pre-encode cache)
    runs alone, eagerly, on its row."""

    def __init__(self, nemotron, *, max_rows: int = 64, device=None, cuda_graph: bool = True,
                 row_buckets=(1, 2, 4, 8, 12, 16, 24, 32, 40, 48, 56, 64), use_prime: bool = True):
        self.pre, self.enc = nemotron.preprocessor, nemotron.encoder
        self.device = device or next(nemotron.parameters()).device
        self.enc.setup_streaming_params()
        cfg = self.enc.streaming_cfg
        self.first_mel, self.chunk_mel = cfg.chunk_size
        self.pre_cache = cfg.pre_encode_cache_size[1]
        self.drop_extra = cfg.drop_extra_pre_encoded
        self.max_rows = int(max_rows)
        self.row_buckets = tuple(b for b in row_buckets if b < self.max_rows) + (self.max_rows,)
        self.cache = list(self.enc.get_initial_cache_state(batch_size=self.max_rows, dtype=torch.float32,
                                                           device=self.device))
        self.prime = getattr(nemotron, 'silence_prime', None) if use_prime else None
        self.initial = (self.prime.cache if self.prime is not None else
                        [c[:, :1].clone() if c.dim() > 1 else c[:1].clone() for c in self.cache])
        self.free = list(range(self.max_rows))[::-1]
        self.cuda_graph = cuda_graph and self.device.type == 'cuda'
        self.graphs: dict[int, _GraphedBatchStep] = {}

    def alloc_row(self) -> int:
        if not self.free:
            raise RuntimeError('encoder pool full')
        r = self.free.pop()
        self.reset_row(r)
        return r

    def reset_row(self, r: int) -> None:
        for c, init in zip(self.cache, self.initial):
            if c.dim() > 1:
                c[:, r:r + 1].copy_(init)
            else:
                c[r:r + 1].copy_(init)

    def free_row(self, r: int) -> None:
        self.free.append(r)

    @torch.no_grad()
    def capture_all(self) -> None:
        """Prepare every full-cache batch shape before a threaded Talker starts serving."""
        if self.cuda_graph:
            for b in self.row_buckets:
                if b not in self.graphs:
                    self.graphs[b] = _GraphedBatchStep(self, b)

    def close(self) -> None:
        self.graphs.clear()

    @torch.no_grad()
    def run(self, sessions) -> int:
        """Encode every complete chunk of ``sessions`` (``PooledUserEncoder``), batched; returns chunks encoded."""
        done = 0
        with torch.autocast(device_type=self.device.type, enabled=False):
            while True:
                ready = []
                for s in sessions:
                    if s.row is None:
                        continue
                    nxt = s.next_chunk()
                    if nxt is not None:
                        ready.append((s, *nxt))
                if not ready:
                    return done
                rest = []
                for s, chunk, first in ready:
                    if first:
                        self._eager(s, chunk, first)
                    else:
                        rest.append((s, chunk))
                for i in range(0, len(rest), self.max_rows):
                    self._batched(rest[i:i + self.max_rows])
                done += len(ready)

    def _eager(self, s, chunk, first):
        r = s.row
        cache = [c[:, r:r + 1] if c.dim() > 1 else c[r:r + 1] for c in self.cache]
        out, out_len, *new = self.enc.cache_aware_stream_step(
            processed_signal=chunk[None], processed_signal_length=torch.tensor([chunk.shape[-1]], device=self.device),
            cache_last_channel=cache[0], cache_last_time=cache[1], cache_last_channel_len=cache[2],
            keep_all_outputs=True, drop_extra_pre_encoded=0 if first else self.drop_extra)
        for c, n in zip(cache, new):
            c.copy_(n)
        s.accept(out[0, :, :int(out_len[0])].transpose(0, 1).clone())

    def _batched(self, items):
        from amphionlive1.batched_thinker import bucket_for
        n = len(items)
        if not self.cuda_graph:
            idx = torch.tensor([s.row for s, _ in items], device=self.device)
            cache = [c.index_select(1 if c.dim() > 1 else 0, idx) for c in self.cache]
            chunks = torch.stack([c for _, c in items])
            out, out_len, *new = self.enc.cache_aware_stream_step(
                processed_signal=chunks, processed_signal_length=torch.full((n,), chunks.shape[-1], device=self.device),
                cache_last_channel=cache[0], cache_last_time=cache[1], cache_last_channel_len=cache[2],
                keep_all_outputs=True, drop_extra_pre_encoded=self.drop_extra)
            self._scatter(items, idx, out, out_len, new)
            return
        b = bucket_for(n, self.row_buckets)
        g = self.graphs.get(b)
        if g is None:
            g = self.graphs[b] = _GraphedBatchStep(self, b)
        rows = [s.row for s, _ in items]
        idx = torch.tensor(rows + [rows[0]] * (b - n), device=self.device)
        g.chunk[:n].copy_(torch.stack([c for _, c in items]))
        for buf, c in zip(g.cache, self.cache):
            buf.copy_(c.index_select(1 if c.dim() > 1 else 0, idx))
        g.graph.replay()
        out, out_len, *new = g.out
        self._scatter(items, idx[:n], out, out_len, new)

    def _scatter(self, items, idx, out, out_len, new):
        n = len(items)
        for c, nw in zip(self.cache, new):
            if c.dim() > 1:
                c.index_copy_(1, idx, nw[:, :n])
            else:
                c.index_copy_(0, idx, nw[:n])
        lens = out_len[:n].tolist()
        frames = out[:n].transpose(1, 2)
        for j, (s, _) in enumerate(items):
            s.accept(frames[j, :int(lens[j])].clone())

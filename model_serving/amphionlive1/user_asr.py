"""The user's own words as text, from the encoder frames the duplex model already computes.

The user encoder is the encoder of ``nemotron-3.5-asr-streaming-0.6b``, an RNNT ASR model (language-prompted,
``EncDecRNNTBPEModelWithPrompt``). Its ``.nemo`` also holds what turns encoder frames into text:

- ``prompt_kernel``: ``Linear(1024 + 128, 2048) -> ReLU -> Linear(2048, 1024)`` over each encoder frame concatenated
  with a one-hot language prompt (``auto`` = 101 here; the prompt is constant, so it folds into the first bias);
- the prediction net: an embedding and a 2-layer LSTM (640) over the tokens written so far (blank as padding);
- the joint: ``Linear(1024, 640)(frame) + Linear(640, 640)(prediction)``, ReLU, ``Linear(640, 13088)``.

The duplex encoder runs NeMo's cache-aware streaming step, whose frames equal the offline encoder's
(``live_encoder``), so greedy RNNT decoding of those frames as they arrive gives the offline greedy transcript. The
head is a few small matrices per frame. When the Thinker uses a silence prime, captions use a separate cold
stream of the same encoder to preserve their acoustic inputs.

``UserTranscriber`` decodes many streams at once (one row each, the prediction-net state pooled), frame by frame,
and turns each stream's tokens into caption events:

    {"type": "user.text", "delta": "...", "final": false}         text appended to the current line
    {"type": "user.text", "delta": "", "final": true, "text": "..."}   the line ended (``final_silence_frames``
                                                                   frames without a token), with its whole text
"""
from __future__ import annotations

import tarfile
from pathlib import Path

import torch
import torch.nn.functional as F
from torch import nn


class RnntHead(nn.Module):
    """Prompt projection, prediction net and joint of a Nemotron prompt-RNNT, in plain torch."""

    def __init__(self, enc_dim: int = 1024, num_prompts: int = 128, prompt_hidden: int = 2048, pred_hidden: int = 640,
                 pred_layers: int = 2, joint_hidden: int = 640, vocab_size: int = 13087):
        super().__init__()
        self.blank = int(vocab_size)            # NeMo: blank is the last class, the embedding's padding row
        self.prompt_in = nn.Linear(enc_dim, prompt_hidden)      # prompt_kernel.0 with the one-hot folded into its bias
        self.prompt_out = nn.Linear(prompt_hidden, enc_dim)
        self.embed = nn.Embedding(vocab_size + 1, pred_hidden)
        self.lstm = nn.LSTM(pred_hidden, pred_hidden, pred_layers)
        self.joint_enc = nn.Linear(enc_dim, joint_hidden)
        self.joint_pred = nn.Linear(pred_hidden, joint_hidden)
        self.joint_out = nn.Linear(joint_hidden, vocab_size + 1)
        self.num_prompts, self.layers, self.pred_hidden = num_prompts, pred_layers, pred_hidden
        self.requires_grad_(False)
        self.eval()

    def load_nemo_state(self, state: dict, prompt_index: int) -> None:
        w0 = state['prompt_kernel.0.weight']
        enc_dim = self.prompt_in.in_features
        self.prompt_in.weight.copy_(w0[:, :enc_dim])
        self.prompt_in.bias.copy_(state['prompt_kernel.0.bias'] + w0[:, enc_dim + prompt_index])
        self.prompt_out.weight.copy_(state['prompt_kernel.2.weight'])
        self.prompt_out.bias.copy_(state['prompt_kernel.2.bias'])
        self.embed.weight.copy_(state['decoder.prediction.embed.weight'])
        for name, _ in self.lstm.named_parameters():
            getattr(self.lstm, name).copy_(state[f'decoder.prediction.dec_rnn.lstm.{name}'])
        for mine, theirs in ((self.joint_enc, 'joint.enc'), (self.joint_pred, 'joint.pred'),
                             (self.joint_out, 'joint.joint_net.2')):
            mine.weight.copy_(state[f'{theirs}.weight'])
            mine.bias.copy_(state[f'{theirs}.bias'])

    def project(self, frames: torch.Tensor) -> torch.Tensor:
        """Encoder frames [N, 1024] -> the joint's frame term [N, 640]."""
        enc = self.prompt_out(F.relu(self.prompt_in(frames)))
        return self.joint_enc(enc)

    def predict(self, tokens: torch.Tensor, h: torch.Tensor, c: torch.Tensor):
        """One prediction-net step: tokens [B] (blank reads a zero embedding), state [L, B, H] -> (g [B, J], h, c)."""
        y = self.embed(tokens.clamp(max=self.blank))
        y = torch.where((tokens == self.blank)[:, None], torch.zeros_like(y), y)
        out, (h, c) = self.lstm(y[None], (h, c))
        return self.joint_pred(out[0]), h, c

    def logits(self, f: torch.Tensor, g: torch.Tensor) -> torch.Tensor:
        return self.joint_out(F.relu(f + g))


class SentencePieceText:
    """Token ids to text with the ``.nemo``'s sentencepiece model; language tags (``<xx-XX>``) and ``<unk>`` dropped."""

    def __init__(self, model_proto: bytes):
        import sentencepiece
        self.sp = sentencepiece.SentencePieceProcessor(model_proto=model_proto)
        self.skip = {i for i in range(self.sp.get_piece_size())
                     if self.sp.id_to_piece(i).startswith('<') and self.sp.id_to_piece(i).endswith('>')}

    def decode(self, ids: list[int]) -> str:
        return self.sp.decode([i for i in ids if i not in self.skip])


def _head_state(nemo_path: str) -> dict:
    """The head's weights, config and tokenizer from the ``.nemo``. Reading ``model_weights.ckpt`` (2.5 GB) out of
    the tar takes a minute or more, so the head's 80 MB are cached under ``$XDG_CACHE_HOME/amphionlive-serve``."""
    import hashlib
    import os
    import yaml
    st = os.stat(nemo_path)
    key = hashlib.sha256(f'{os.path.realpath(nemo_path)}:{st.st_size}:{int(st.st_mtime)}'.encode()).hexdigest()[:16]
    root = Path(os.environ.get('XDG_CACHE_HOME') or Path.home() / '.cache')
    cache = root / 'amphionlive-serve' / f'rnnt_head_{key}.pt'
    # Reuse existing heads after an upgrade. Write new heads only to the current directory.
    for candidate in (cache, root / 'flexislm-serve' / cache.name):
        if candidate.is_file():
            try:
                return torch.load(candidate, map_location='cpu')
            except Exception:
                pass
    with tarfile.open(nemo_path) as tar:
        names = {Path(n).name: n for n in tar.getnames()}
        cfg = yaml.safe_load(tar.extractfile(names['model_config.yaml']))
        state = torch.load(tar.extractfile(names['model_weights.ckpt']), map_location='cpu')
        sp_name = next(n for n in names if n.endswith('tokenizer.model'))
        proto = tar.extractfile(names[sp_name]).read()
    out = {'state': {k: v for k, v in state.items() if not k.startswith(('encoder.', 'preprocessor.'))},
           'cfg': {k: cfg[k] for k in ('model_defaults', 'decoder', 'joint')}, 'sp': proto}
    try:
        cache.parent.mkdir(parents=True, exist_ok=True)
        tmp = cache.with_suffix('.tmp')
        torch.save(out, tmp)
        tmp.replace(cache)
    except OSError:
        pass
    return out


def load_head(nemo_path: str, device, *, language: str = 'auto'):
    """(``RnntHead`` on ``device``, ``SentencePieceText``) from the encoder's ``.nemo``."""
    loaded = _head_state(nemo_path)
    state, cfg, proto = loaded['state'], loaded['cfg'], loaded['sp']
    md = cfg['model_defaults']
    prompts = md.get('prompt_dictionary') or {}
    if language not in prompts:
        raise ValueError(f'{nemo_path}: no language prompt {language!r}')
    pred = cfg['decoder']['prednet']
    head = RnntHead(enc_dim=int(md['enc_hidden']), num_prompts=int(md.get('num_prompts', 128)),
                    prompt_hidden=state['prompt_kernel.0.weight'].shape[0], pred_hidden=int(pred['pred_hidden']),
                    pred_layers=int(pred['pred_rnn_layers']), joint_hidden=int(cfg['joint']['jointnet']['joint_hidden']),
                    vocab_size=state['joint.joint_net.2.weight'].shape[0] - 1)
    with torch.no_grad():
        head.load_nemo_state(state, int(prompts[language]))
    return head.to(device), SentencePieceText(proto)


_LEAD = ' \t.,!?;:。，、！？；：…'


def _clean(text: str) -> str:
    """A line's text without the punctuation the model sometimes writes first after silence."""
    return text.lstrip(_LEAD)


class UserStream:
    """One stream's decoding state (its prediction-net state lives in the transcriber's row ``row``)."""

    def __init__(self, row: int):
        self.row = row
        self.ids: list[int] = []        # tokens of the current line
        self.sent = ''                  # text of the current line already sent as deltas
        self.idle = 0                   # frames since the last token
        self.lines: list[str] = []      # finished lines
        self.tokens = 0                 # tokens decoded in total

    @property
    def text(self) -> str:
        return self.sent


class UserTranscriber:
    """Greedy RNNT over the encoder frames of many streams, batched.

    ``run([(stream, frames [T, 1024]), ...])`` decodes those frames (each stream's in order) and returns
    ``{stream: [events]}``. Greedy as NeMo decodes: per frame, write tokens until the joint says blank, at most
    ``max_symbols`` (NeMo's default is 10; at 80 ms a frame speech needs well under 1, so 6 never binds in practice).
    The loop runs a fixed ``T x max_symbols`` steps on the device with masks (no host sync per token), and on CUDA
    replays from a graph per (row bucket, T): one host sync per call."""

    ROW_BUCKETS = (1, 2, 4, 8, 16, 32, 64, 128)

    def __init__(self, head: RnntHead, text: SentencePieceText, *, max_rows: int = 64, max_symbols: int = 6,
                 final_silence_frames: int = 10, cuda_graph: bool = True):
        self.head, self.text = head, text
        dev = self.device = next(head.parameters()).device
        self.max_rows, self.max_symbols = int(max_rows), int(max_symbols)
        self.final_silence = int(final_silence_frames)
        self.row_buckets = tuple(b for b in self.ROW_BUCKETS if b < self.max_rows) + (self.max_rows,)
        L, H = head.layers, head.pred_hidden
        J = head.joint_pred.out_features
        self.h = torch.zeros(L, self.max_rows, H, device=dev)
        self.c = torch.zeros_like(self.h)
        self.g = torch.zeros(self.max_rows, J, device=dev)
        with torch.no_grad():
            self.g0, self.h0, self.c0 = head.predict(torch.full((1,), head.blank, device=dev),
                                                     torch.zeros(L, 1, H, device=dev), torch.zeros(L, 1, H, device=dev))
        self.free = list(range(self.max_rows))[::-1]
        self.cuda_graph = cuda_graph and dev.type == 'cuda'
        self.graphs: dict = {}

    @torch.no_grad()
    def warm_up(self, frame_counts=(1, 2)) -> int:
        """Capture every (row bucket, T) graph up front (a first capture mid-call stalls the frame loop)."""
        if not self.cuda_graph:
            return 0
        for b in self.row_buckets:
            for T in frame_counts:
                self._graph(b, T)
        return len(self.graphs)

    def open(self) -> UserStream:
        if not self.free:
            raise RuntimeError('transcriber full')
        stream = UserStream(self.free.pop())
        self._reset_prediction(stream.row)
        return stream

    def restart_utterance(self, stream: UserStream) -> list[dict]:
        """Finish the current caption and reset its prediction state after omitted silence."""
        events = self.finalize(stream)
        self._reset_prediction(stream.row)
        stream.idle = 0
        return events

    def _reset_prediction(self, r: int) -> None:
        self.h[:, r] = self.h0[:, 0]
        self.c[:, r] = self.c0[:, 0]
        self.g[r] = self.g0[0]

    def close(self, stream: UserStream) -> None:
        if stream.row is not None:
            self.free.append(stream.row)
            stream.row = None

    def _decode(self, f, has, h, c, g):
        """f [T, b, J], has [T, b]; state h, c [L, b, H], g [b, J]. Returns tokens [T, S, b] (blank: none), h, c, g."""
        head, blank = self.head, self.head.blank
        out = []
        for t in range(f.shape[0]):
            live = has[t]
            for _ in range(self.max_symbols):
                k = head.logits(f[t], g).argmax(-1)
                emit = live & (k != blank)
                k = torch.where(emit, k, torch.full_like(k, blank))
                out.append(k)
                g2, h2, c2 = head.predict(k, h, c)
                g = torch.where(emit[:, None], g2, g)
                h = torch.where(emit[None, :, None], h2, h)
                c = torch.where(emit[None, :, None], c2, c)
                live = emit
        return torch.stack(out).view(f.shape[0], self.max_symbols, -1), h, c, g

    def _graph(self, b: int, T: int):
        key = (b, T)
        if key in self.graphs:
            return self.graphs[key]
        dev, L, H, J = self.device, self.head.layers, self.head.pred_hidden, self.g.shape[1]
        st = {'f': torch.zeros(T, b, J, device=dev), 'has': torch.zeros(T, b, dtype=torch.bool, device=dev),
              'h': torch.zeros(L, b, H, device=dev), 'c': torch.zeros(L, b, H, device=dev),
              'g': torch.zeros(b, J, device=dev)}
        try:
            side = torch.cuda.Stream(dev)
            side.wait_stream(torch.cuda.current_stream(dev))
            with torch.cuda.stream(side):
                for _ in range(2):
                    self._decode(st['f'], st['has'], st['h'], st['c'], st['g'])
            torch.cuda.current_stream(dev).wait_stream(side)
            graph = torch.cuda.CUDAGraph()
            with torch.cuda.graph(graph):
                st['out'] = self._decode(st['f'], st['has'], st['h'], st['c'], st['g'])
            st['graph'] = graph
        except Exception as error:          # e.g. an RNN kernel that cannot be captured: eager from now on
            print(f'[user_asr] CUDA graph capture failed ({error!r}); decoding eagerly', flush=True)
            self.cuda_graph = False
            return None
        self.graphs[key] = st
        return st

    @torch.no_grad()
    def run(self, items) -> dict:
        items = [(s, fr) for s, fr in items if s.row is not None and fr is not None and len(fr)]
        if not items:
            return {}
        n, T = len(items), max(len(fr) for _, fr in items)
        out_tokens = []
        with torch.autocast(self.device.type, enabled=False):
            frames = torch.cat([fr.to(self.device, torch.float32).reshape(-1, fr.shape[-1]) for _, fr in items])
            proj = self.head.project(frames)                     # every new frame of every stream at once
            J = proj.shape[1]
            for i in range(0, n, self.max_rows):
                part = items[i:i + self.max_rows]
                out_tokens.append(self._run_part(part, proj, sum(len(fr) for _, fr in items[:i]), T, J))
        tokens = torch.cat(out_tokens, dim=2).cpu()              # [T, S, n]: the one host sync
        events = {}
        for j, (s, fr) in enumerate(items):
            got = [[int(k) for k in tokens[t, :, j] if int(k) != self.head.blank] for t in range(len(fr))]
            events[s] = self._caption(s, got)
        return events

    def _run_part(self, part, proj, base, T, J):
        n = len(part)
        b = next(x for x in self.row_buckets if x >= n) if self.cuda_graph else n
        f = torch.zeros(T, b, J, device=self.device)
        has = torch.zeros(T, b, dtype=torch.bool, device=self.device)
        t_idx, j_idx, src, at = [], [], [], base
        for j, (_, fr) in enumerate(part):
            t_idx += range(len(fr))
            j_idx += [j] * len(fr)
            src += range(at, at + len(fr))
            at += len(fr)
        index = torch.tensor([t_idx, j_idx, src]).to(self.device, non_blocking=True)
        f[index[0], index[1]] = proj[index[2]]
        has[index[0], index[1]] = True
        rows = [s.row for s, _ in part]
        idx = torch.tensor(rows + [rows[0]] * (b - n), device=self.device)
        tokens, h, c, g = self._replay(b, f, has, self.h[:, idx], self.c[:, idx], self.g[idx])
        idx = idx[:n]
        self.h[:, idx] = h[:, :n]
        self.c[:, idx] = c[:, :n]
        self.g[idx] = g[:n]
        return tokens[:, :, :n].clone()

    def _replay(self, b: int, f, has, h, c, g):
        """Decode ``f`` [T, b, J] from state h, c, g with the graphs captured at warm-up only: a capture mid-call runs
        beside the talker thread's GPU work, which breaks the capture and leaves the process's CUDA state unusable
        (10-29: a call whose audio came in a burst of 3+ frames). T beyond the captured frame counts goes through them
        in pieces (state carried over), which is as fast; a shape with no graph at all decodes eagerly."""
        if not self.cuda_graph:
            return self._decode(f, has, h, c, g)
        sizes = sorted({T for (rows, T) in self.graphs if rows == b}, reverse=True)
        if not sizes:
            return self._decode(f, has, h, c, g)
        out, t = [], 0
        while t < f.shape[0]:
            T = next((x for x in sizes if x <= f.shape[0] - t), None)
            if T is None:
                tokens, h, c, g = self._decode(f[t:], has[t:], h, c, g)
                out.append(tokens)
                break
            st = self.graphs[(b, T)]
            st['f'].copy_(f[t:t + T])
            st['has'].copy_(has[t:t + T])
            st['h'].copy_(h)
            st['c'].copy_(c)
            st['g'].copy_(g)
            st['graph'].replay()
            tokens, h, c, g = (x.clone() for x in st['out'])     # the next piece may replay the same graph
            out.append(tokens)
            t += T
        return torch.cat(out), h, c, g

    def _caption(self, s: UserStream, per_frame: list) -> list[dict]:
        """Tokens of each new frame -> caption events (a line ends after ``final_silence`` frames without one)."""
        events = []
        for got in per_frame:
            if got:
                s.ids.extend(got)
                s.tokens += len(got)
                s.idle = 0
                events += self._delta(s)
            else:
                s.idle += 1
                if s.idle == self.final_silence and s.ids:
                    events += self.finalize(s)
        return events

    def _delta(self, s: UserStream) -> list[dict]:
        text = _clean(self.text.decode(s.ids))
        if text.endswith('�') or not text.startswith(s.sent) or len(text) == len(s.sent):
            return []
        delta, s.sent = text[len(s.sent):], text
        return [{'type': 'user.text', 'delta': delta, 'final': False}]

    def finalize(self, s: UserStream) -> list[dict]:
        """End the current line (silence, a forced break, the session's end); nothing when it is empty."""
        if not s.ids:
            return []
        text, sent = _clean(self.text.decode(s.ids)).strip(), s.sent
        s.ids, s.sent = [], ''
        if not text:      # only tags: close the line the client may have opened, else say nothing
            return [{'type': 'user.text', 'delta': '', 'final': True, 'text': ''}] if sent else []
        s.lines.append(text)
        return [{'type': 'user.text', 'delta': '', 'final': True, 'text': text}]


def make_transcriber(nemo_path: str, device, *, max_rows: int, language: str = 'auto',
                     final_silence_frames: int = 10, cuda_graph: bool = True) -> UserTranscriber:
    head, text = load_head(nemo_path, device, language=language)
    return UserTranscriber(head, text, max_rows=max_rows, final_silence_frames=final_silence_frames,
                           cuda_graph=cuda_graph)

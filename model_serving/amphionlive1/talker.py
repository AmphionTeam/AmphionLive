"""The talker: dots.tts speaking each reply patch by patch (160 ms) from the Thinker's text.

``DotsTurn`` is one reply on the Thinker clock: each due step pushes one dots text token (with the Thinker state that
wrote it, through the bridge) and decodes one patch, or stalls until the next token's word is complete.

``TalkerWorker`` drives replies from messages, in the order the frame loop produces them:

- ``('prepare', rid)``: allocate a reply turn, with no patch due until its ``start``. As in V2 serving, the
  interleave prefix and first text token enter the LLM together. A tool-only reply gets ``end`` and makes no sound.
- ``('start', rid, f[, user_turn])``: a reply opened at frame ``f``; its first patch is due ``SPEECH_DELAY_FRAMES`` later.
- ``('token', rid, token, hidden)``: one reply text token and the Thinker state that wrote it.
- ``('finished', rid[, playback_feedback])``: the reply's ``<|im_end|>``.
- ``('next_patch', rid, f)``: a tool call moved the reply's first patch.
- ``('yield', rid)``: the user cut in; the talker steps ``<|audio_gen_yield|>`` and stops.
- ``('frame', f)``: frame ``f`` is over; the talker runs if a patch is due.
- ``('tool_wait', t)``: from wall time ``t`` the frame loop writes a tool call and sends no frames; until the next
  ``frame``, run-ahead counts that wall time as frames, so a reply's last words keep coming while the call is written.
- ``('end', rid)``: the frame loop closed the reply (a new one started, or the session ended).

A reply that starts while another is still speaking waits by default (``overlap='queue'``): the speaking reply says
the rest of its text, ``gap_ms`` of silence follows, then the next one speaks. A ``yield`` (the user cut in) stops
the speaking reply and drops the waiting ones. ``overlap='cut'`` keeps the old behaviour: the new reply replaces the
speaking one at once.

It answers ``('audio', rid, f, pcm48k)`` and ``('done', rid, reason)``. A player requesting feedback on ``finished``
also gets ``('audio_complete', rid, units)`` right after the last audio, even if run-ahead delays ``done``.
``LocalTalker`` runs it inline in the frame loop. ``ProcessTalker`` runs it in its own process on the same GPU,
so dots' patches don't add to the Thinker's 80 ms budget (both are bound by kernel launches).
"""
from __future__ import annotations

import os
import queue
import time
import types
from pathlib import Path
from typing import Optional

import soundfile as sf
import torch

from amphionlive1.precision import CUDA_DTYPE
from amphionlive1 import model as dx
from amphionlive1 import talker_tags, talker_text
from amphionlive1.greeting import render_cloned_greeting
from amphionlive1.playback import spoken_units
from amphionlive1.layout import DOTS_SR, SR


DEFAULT_INITIAL_SILENCE_PATCHES = 1
DEFAULT_REPLY_OVERLAP = 'queue'
DEFAULT_REPLY_GAP_MS = 200
DEFAULT_RUN_AHEAD_MS = 1000
DEFAULT_TRIM_LEAD_MS = 0       # the release keeps every reply's leading audio (trimming is opt-in)
MAX_HELD_FRAMES = 125   # run-ahead while a tool call is written grows with wall time, up to 10 s
HELD_POLL_S = 0.04      # how often a talker process looks for a due patch while a tool call is written


def add_initial_silence_argument(parser):
    parser.add_argument('--talker-initial-silence-patches', type=int, choices=(0, 1, 2),
                        default=DEFAULT_INITIAL_SILENCE_PATCHES,
                        help='internal silent patches before speech, omitted from playback (default: %(default)s)')


def add_reply_overlap_arguments(parser):
    parser.add_argument('--reply-overlap', choices=('queue', 'cut'), default=DEFAULT_REPLY_OVERLAP,
                        help='a reply that starts while another is still speaking: queue finishes the speaking one '
                             'first; cut stops it at once (default: %(default)s)')
    parser.add_argument('--reply-gap-ms', type=int, default=DEFAULT_REPLY_GAP_MS,
                        help='silence between a finished reply and the queued one after it (default: %(default)s)')


def reply_overlap(cfg: dict) -> dict:
    """A talker process's TalkerWorker settings for replies that overlap (the server's --reply-overlap/-gap-ms),
    and for speaking ahead of the frame clock (--talker-run-ahead-ms, --talker-trim-lead-ms)."""
    run_ahead_ms = int(cfg.get('talker_run_ahead_ms', DEFAULT_RUN_AHEAD_MS))
    trim_lead_ms = cfg.get('talker_trim_lead_ms')
    if trim_lead_ms is None:
        trim_lead_ms = DEFAULT_TRIM_LEAD_MS
    return {'overlap': cfg.get('reply_overlap', DEFAULT_REPLY_OVERLAP),
            'gap_ms': int(cfg.get('reply_gap_ms', DEFAULT_REPLY_GAP_MS)),
            'run_ahead_ms': run_ahead_ms, 'trim_lead_ms': int(trim_lead_ms)}


def add_run_ahead_arguments(parser):
    parser.add_argument('--talker-run-ahead-ms', type=int, default=DEFAULT_RUN_AHEAD_MS,
                        help='let the talker process make patches as soon as their text is ready, up to this far '
                             'ahead of the frame clock, instead of one patch per 160 ms; the player buffers the '
                             'surplus (default: %(default)s ms, 0 disables run-ahead)')
    parser.add_argument('--talker-trim-lead-ms', type=int,
                        help="drop up to this much leading quiet before a reply's first sound "
                             f'(default {DEFAULT_TRIM_LEAD_MS}: no trimming; 160 was the default before 2026-12-06)')


@torch.no_grad()
def initial_silence_patches(dots, count: int) -> tuple[torch.Tensor, ...]:
    """Encode digital silence once, using the reference dots double-streaming silence window."""
    if not count:
        return ()
    patch_size = int(dots.core.latent_patch_size)
    device = next(dots.core.parameters()).device
    # The upstream encoder uses ten patches of silence so the first patches have the same boundary context.
    samples = torch.zeros(1, 1, 10 * patch_size * dots.vocoder.hop_size, device=device)
    means, _ = dots._get_vocoder_inference().extract_latents(samples).chunk(2, dim=1)
    latents = means[:, :, :count * patch_size].transpose(1, 2)
    return dots.core.io_helper.normalize(latents).split(patch_size, dim=1)


def apply_initial_silence(patch, silence_patches, index, text_finished):
    """Use the same patch for acoustic history and vocoder state. Short replies can reach their text end early."""
    if index < len(silence_patches) and not text_finished:
        return silence_patches[index].to(patch)
    return patch


class DotsTurn:
    """dots for one reply, driven on the Thinker clock: one text slot, then one patch."""

    # Process-wide talker options (``TalkerPool`` sets them in its processes): the cached streaming vocoder
    # (``stream_vocoder``: same audio, ~13 instead of ~28 ms a patch on an H20) and the ODE steps.
    cached_vocoder = False
    ode_steps = 10
    # Leave the decoder of each patch to the caller (``_pool_main`` runs all replies' patches of a cycle as one
    # batch, ``BatchVocoder``); the LSTM front runs here, in order. Needs ``cached_vocoder``.
    batch_vocoder = False

    def __init__(self, model, g_cond, *, eos_threshold: float, ode=None, max_patches: int = 500):
        ode = ode or ('euler', DotsTurn.ode_steps, 1.2)
        dx.dots_on_path()
        from dots_tts.data.pipelines.tts_pipeline import TTS_INTERLEAVE_PREFIX
        self.model, self.dots = model, model.dots
        self.initial_silence = getattr(model, 'talker_initial_silence', ())
        tok = self.dots.tokenizer
        self.prefix = tok.encode(TTS_INTERLEAVE_PREFIX, add_special_tokens=False)
        self.tce = self.dots.core.text_cond_end_id
        self.yield_id = tok.convert_tokens_to_ids(dx.DOTS_YIELD_TOKEN)
        device = next(self.dots.core.parameters()).device
        # dots keeps its LLM StaticCache and FM buffers in workspaces shared by every reply (fixed addresses for its
        # compiled steps), and allocating a reply resets them: park the reply that holds them first.
        owner = getattr(self.dots, '_amphionlive_owner', None)
        if owner is not None:
            owner._park()
        self.saved = None
        self.state = self.dots._allocate_generate_state(max_audio_patch_count=max_patches, device=device,
                                                        dtype=CUDA_DTYPE if device.type == 'cuda' else torch.float32)
        self.dots._amphionlive_owner = self
        self.vocoder = self.dots._get_vocoder_inference()
        self.voc_state = self.vocoder.init_stream_state(batch_size=1, chunk_size=self.dots.core.latent_patch_size)
        self.svoc = None
        self.pending: list[torch.Tensor] = []      # decoder inputs waiting for the batched vocoder
        if DotsTurn.cached_vocoder:
            from amphionlive1.stream_vocoder import StreamingVocoder
            self.svoc = StreamingVocoder(self.vocoder)
        self.g_cond, self.eos_threshold, self.ode = g_cond, eos_threshold, ode
        self.started, self.tce_pushed, self.done = False, False, False
        self.chunks, self.patches = [], 0

    # Several replies (one per session) can share one dots: the one stepping holds the shared workspaces; the
    # others keep a copy of their part (``_park``) and put it back when they step again (``_acquire``). About
    # 0.1 ms per switch: the LLM cache up to its length, the FM buffers up to theirs.

    def _shared(self):
        st = self.state
        layers = getattr(st.llm_state.cache, 'layers', None) or []
        return layers, st.fm_sequence, st.fm_cfg_sequence

    def _park(self) -> None:
        if self.done or getattr(self.dots, '_amphionlive_owner', None) is not self:
            return
        layers, fm, cfg = self._shared()
        n, m = int(self.state.llm_state.seq_len), int(self.state.fm_seq_len)
        if self.state.llm_hiddens is not None:     # an output buffer of the compiled step the next reply reuses
            self.state.llm_hiddens = self.state.llm_hiddens.clone()
        self.saved = {
            'kv': [(l.keys[:, :, :n].clone(), l.values[:, :, :n].clone(), l.cumulative_length.clone())
                   if getattr(l, 'is_initialized', False) else None for l in layers],
            'fm': None if fm is None else fm[:, :m].clone(), 'cfg': None if cfg is None else cfg[:, :m].clone()}
        self.dots._amphionlive_owner = None

    def _acquire(self) -> None:
        owner = getattr(self.dots, '_amphionlive_owner', None)
        if owner is self:
            return
        if owner is not None:
            owner._park()
        saved, (layers, fm, cfg) = self.saved, self._shared()
        if saved is None:
            raise RuntimeError('dots reply lost its workspace (parked without a copy)')
        for layer, kv in zip(layers, saved['kv']):
            if kv is None or not getattr(layer, 'is_initialized', False):
                continue
            n = kv[0].shape[2]
            layer.keys.zero_()
            layer.values.zero_()
            layer.keys[:, :, :n].copy_(kv[0])
            layer.values[:, :, :n].copy_(kv[1])
            layer.cumulative_length.copy_(kv[2])
        for buf, part in ((fm, saved['fm']), (cfg, saved['cfg'])):
            if buf is not None:
                buf.zero_()
                buf[:, :part.shape[1]].copy_(part)
        self.saved = None
        self.dots._amphionlive_owner = self

    def _push(self, ids: list[int], hidden_rows: list[Optional[torch.Tensor]]):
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
        fast = bool(getattr(self.dots, '_optimize_enabled', False))
        _, self.state.llm_hiddens, _ = self.dots._get_llm_inference().step(
            self.state.llm_state, inputs_embeds=emb, request_logits=False, optimize=fast, compile_static=fast,
            max_sequence_length=self.dots._llm_max_sequence_length)
        self.dots._append_hidden_chunk(self.state, self.state.llm_hiddens)

    def eos_prob(self) -> float:
        return float(self.dots.core.eos_proj(self.state.llm_hiddens).float().softmax(-1)[0, -1, 1])

    def _patch(self) -> None:
        patch = self.dots._decode_next_audio(self.state, g_cond=self.g_cond, ode_method=self.ode[0],
                                             num_steps=self.ode[1], guidance_scale=self.ode[2])
        patch = apply_initial_silence(patch, self.initial_silence, self.patches, self.tce_pushed)
        self.dots._consume_audio_patch(self.state, audio_patch=patch)
        self.patches += 1
        fast = bool(getattr(self.dots, '_optimize_enabled', False))
        if self.svoc is not None and DotsTurn.batch_vocoder:
            self.pending.append(self.svoc.front(self.dots.core.io_helper.denormalize(patch)))
            return
        if self.svoc is not None:
            chunk = self.svoc.step(self.dots.core.io_helper.denormalize(patch))
        else:
            chunk = self.vocoder.stream_step(self.dots.core.io_helper.denormalize(patch), self.voc_state,
                                             optimize=fast, profile_step=self.patches, use_compiled=fast)
        self.chunks.append(chunk.reshape(-1).float().cpu())

    def step(self, token: Optional[int], hidden_row, text_finished: bool) -> str:
        """One slot + patch. Returns 'patch', 'stall', or 'eos'."""
        if token is not None or text_finished or self.tce_pushed:
            self._acquire()
        if token is not None:
            self._push([token], [hidden_row])
        elif text_finished and not self.tce_pushed:
            self._push([self.tce], [None])
            self.tce_pushed = True
        elif self.tce_pushed:
            self.dots._append_hidden_chunk(self.state, self.state.llm_hiddens)
        else:
            return 'stall'
        stop = self.tce_pushed and self.eos_prob() > self.eos_threshold
        self._patch()
        if stop or self.patches >= 500:
            self._release()
            self.done = True
            return 'eos'
        return 'patch'

    def push_yield(self) -> float:
        """Text step ``<|audio_gen_yield|>``; returns the EOS probability on the stop patch."""
        self._acquire()
        self._push([self.yield_id], [None])
        prob = self.eos_prob()
        self._release()
        self.done = True
        return prob

    def _release(self) -> None:
        if getattr(self.dots, '_amphionlive_owner', None) is self:
            self.dots._amphionlive_owner = None
        self.saved = None


@torch.no_grad()   # the grad mode is part of every compiled graph's guards: match the live loop
def warm_up_talker(model, g_cond, patches: int = 499) -> float:
    """One throw-away dots turn of ``patches`` patches, so each growth bucket of dots' compiled caches
    (DiT KV cache, patch-encoder mask, flex-attention block mask; they double as a reply grows) is
    compiled before a live reply reaches it. Each bucket otherwise stalls one frame for seconds.
    Returns the wall time. Only useful with ``model.dots.set_optimize(True)``."""
    start = time.perf_counter()
    turn = DotsTurn(model, g_cond, eos_threshold=2.0)   # never stops on EOS
    ids = turn.dots.tokenizer('The quick brown fox jumps over the lazy dog. ' * 80, add_special_tokens=False).input_ids
    k = 0
    while not turn.done and turn.patches < patches:
        turn.step(ids[k] if k < len(ids) else None, None, k >= len(ids))
        k += 1
    return time.perf_counter() - start


def _is_cjk(ch: str) -> bool:
    return '\u4e00' <= ch <= '\u9fff' or '\u3400' <= ch <= '\u4dbf'


def _boundary_after(text: str, end: int) -> bool:
    """A dots token is stable once its word is complete: a non-alphanumeric character follows it, or (Chinese has no
    spaces, and str.isalnum() is true for its characters) two Chinese characters follow a token that does not end in
    an ASCII letter or digit. Without the second rule a Chinese token waited for the next punctuation mark (on
    recorded replies streamed through both tokenizers: no pushed token differs from the final tokenization, and a
    token waits 2.5 instead of 4.3 Thinker tokens on average)."""
    rest = text[end:]
    if any(not ch.isalnum() for ch in rest):
        return True
    return (end > 0 and not (text[end - 1].isascii() and text[end - 1].isalnum()) and len(rest) >= 2
            and _is_cjk(rest[0]) and _is_cjk(rest[1]))


def dots_encode(tokenizer, said: str) -> tuple[list[int], list[int]]:
    """dots token ids of ``said`` and each token's end offset in ``said``, piece by piece (``talker_text.dots_pieces``:
    no space glued to a Chinese character)."""
    ids, ends = [], []
    for start, stop in talker_text.dots_pieces(said):
        enc = tokenizer(said[start:stop], add_special_tokens=False, return_offsets_mapping=True)
        ids.extend(enc.input_ids)
        ends.extend(start + end for _, end in enc['offset_mapping'])
    return ids, ends


def mimo_decode(model, ids: list[int], keep_special: bool = False) -> str:
    if not ids:
        return ''
    return model.mimo_tokenizer.decode(ids, skip_special_tokens=not keep_special)


def pad_after_yield(token: int, fired: bool, pad: int) -> int:
    """The frame after a yield consumes it; its input is the yield embedding, then pad history."""
    return pad if fired else token


def load_wave(path: str) -> torch.Tensor:
    """A reference recording as 16 kHz mono float."""
    dx.dots_on_path()
    from dots_tts.utils.audio import high_quality_resample
    wave, sr = sf.read(path, dtype='float32', always_2d=True)
    wave = torch.from_numpy(wave.mean(1)).contiguous()
    if sr != SR:
        wave = high_quality_resample(wave[None], orig_sr=sr, target_sr=SR)[0]
    return wave


def speaker_window(ref48: torch.Tensor, max_samples: int, patch_samples: int) -> torch.Tensor:
    """The part of a 48 kHz reference dots' speaker encoder hears, chosen the same way every time.

    dots pads the reference to whole patches and, when that is longer than ``max_samples`` (10 s), lets
    ``SpeakerXVectorFeatures`` crop a *random* 10 s window (``random.randint``): a 12.5 s reference gave a different
    voice on every restart and every call. A reference that already fits is returned as it is (dots then crops
    nothing, as before). A longer one is cut here to the window centred in it, a whole number of patches long and at
    most ``max_samples``, so dots pads nothing and crops nothing. The centre is where the training crops sit on
    average (dots trains with that same uniform random crop of the reference), and it leaves out the reference's
    first and last moments, where leading and trailing silence are."""
    patch_samples = max(1, int(patch_samples))
    padded = -(-ref48.shape[-1] // patch_samples) * patch_samples
    if max_samples <= 0 or padded <= max_samples:
        return ref48
    length = max(patch_samples, max_samples // patch_samples * patch_samples)
    start = (ref48.shape[-1] - length) // 2
    return ref48[..., start:start + length]


def voice_condition(model, wave16: torch.Tensor, device):
    """dots' speaker conditioning for a 16 kHz reference recording: the voice the replies are spoken in.
    The same recording gives the same condition every time (``speaker_window``)."""
    dx.dots_on_path()
    from dots_tts.utils.audio import high_quality_resample
    dots = model.dots
    ref48 = high_quality_resample(wave16[None], orig_sr=SR, target_sr=DOTS_SR)[0]
    xvec = dots.xvector_extractor
    ref48 = speaker_window(ref48, round(xvec.sample_rate * xvec.max_audio_seconds),
                           dots.config.patch_size * dots.hop_size)
    return dots._prepare_prompt_conditioning(ref48.to(device), use_prompt_prefill=False).g_cond


def repeat_forms(text: str) -> tuple[str, ...]:
    """Complete utterances eligible for an exact playback match, including the recorded Mandarin variant."""
    text = text.strip()
    for phrase, equivalent in (('，没法查', '，查不了'), ('，查不了', '，没法查')):
        if text.count(phrase) == 1:
            return text, text.replace(phrase, equivalent)
    return (text,)


class TalkerWorker:
    # Only a fully spoken reply in this user turn can suppress its immediate successor.
    last_spoken_turn, last_spoken_forms = None, ()
    # A worker made without __init__ (tests, tools) behaves as before reply queueing: one reply, cut by the next.
    overlap, gap_samples, waiting = 'cut', 0, ()
    run_ahead_frames, trim_lead_samples, real_f, deferred = 0, 0, None, ()

    def __init__(self, model, g_cond, *, eos_threshold: float = 0.8, batched=None, dit=None, enc=None,
                 number_words: bool = False, tags: Optional[dict] = None, overlap: str = DEFAULT_REPLY_OVERLAP,
                 gap_ms: int = DEFAULT_REPLY_GAP_MS, run_ahead_ms: int = DEFAULT_RUN_AHEAD_MS, trim_lead_ms: int = 0):
        """``model`` needs ``dots``, ``bridge`` and ``mimo_tokenizer`` (an AmphionLiveDuplex with dots has them).
        ``number_words``: dots reads the reply with numbers in words (``talker_text``), for checkpoints trained with
        ``talker_number_words``; a number that may still grow is held back, as in training.
        ``batched``: a ``batched_dots.BatchedDotsLLM``; replies are then ``BatchedTurn`` and the process steps them
        with ``plan_frame`` / ``finish_frame`` around one ``BatchedDotsStep`` for all sessions.
        ``run_ahead_ms``: the process may step a reply before its frame comes (``run_ahead``), as far ahead as this;
        a reply's end is still reported on its frame, so the frame loop treats it as speaking until then.
        ``trim_lead_ms``: at most this much near-silence is cut from the start of each reply's first sound."""
        self.model, self.g_cond, self.eos_threshold = model, g_cond, eos_threshold
        self.number_words = number_words
        self.tags = tags        # talker_tags.spec: paralinguistic tags inserted into what the talker reads
        self.batched = batched
        self.dit, self.enc = dit, enc          # batched_dit pools (with ``batched``), or None
        self.device = next(model.dots.core.parameters()).device
        self.reply = None
        self.waiting: list[dict] = []    # replies started while ``reply`` still speaks (overlap 'queue'), in order
        self.overlap = overlap
        self.gap_samples = max(0, int(DOTS_SR * gap_ms / 1000))
        self.log = None     # set to a callable to get one line per finished reply (statuses, step times)
        self.run_ahead_frames = max(0, round(run_ahead_ms / 80))
        self.trim_lead_samples = max(0, int(DOTS_SR * trim_lead_ms / 1000))
        self.real_f = None                     # the last frame the frame loop finished
        self.held_since = None                 # wall time the frame loop stopped for a tool call (``tool_wait``)
        self.deferred: list[tuple] = []        # (frame, item): a run-ahead reply's end, reported on its frame

    def _speaking(self) -> bool:
        """Whether a new reply must wait: the current one has words to say and has not been cut."""
        reply = self.reply
        if self.overlap != 'queue':
            return False
        if self.waiting:
            return True
        return reply is not None and not reply['talker'].done and not reply['yield'] and \
            bool(reply['ids'] or reply['talker'].patches)

    def _find(self, rid):
        if self.reply is not None and self.reply['rid'] == rid:
            return self.reply
        return next((reply for reply in self.waiting if reply['rid'] == rid), None)

    def _promote(self, f: int) -> None:
        """The next waiting reply speaks now (its patches were due while it waited), after a gap of silence."""
        reply = self.waiting[0]
        reply['talker'] = self._new_turn()
        self.reply = self.waiting.pop(0)
        if reply['next_patch'] != float('inf'):
            reply['next_patch'] = min(reply['next_patch'], f + 1)
        reply['gap'] = self.gap_samples > 0

    def handle(self, message: tuple) -> list[tuple]:
        kind, reply = message[0], self.reply
        if kind == 'greeting':
            try:
                pcm = next(p for p in render_cloned_greeting(self, message[1]) if p is not None)
                return [('greeting', pcm, message[2])]
            except Exception as error:
                return [('greeting_error', str(error), message[2])]
        if kind in ('prepare', 'start'):
            rid = message[1]
            target = self._find(rid)
            if target is None:
                # No patch is due until the reply's start.
                target = {'rid': rid, 'ids': [], 'hidden': [], 'text_finished': False, 'pushed': 0,
                          'text': '', 'mimo_ends': [], 'dots': None, 'next_patch': float('inf'),
                          'yield': False, 'trace': [], 'gap': False}
                if self._speaking():
                    self.waiting.append(target)
                else:
                    self._report()
                    if reply is not None and not reply['talker'].done:
                        reply['talker']._release()
                    # Only the speaking reply owns a TTS row. Queued replies accumulate text.
                    target['talker'] = self._new_turn()
                    self.reply = target
            if kind == 'start':
                target['user_turn'] = message[3] if len(message) > 3 else None
                target['next_patch'] = message[2] + 1 + dx.SPEECH_DELAY_FRAMES
            return []
        if kind == 'tool_wait':
            self.held_since = message[1]
            return []
        if kind == 'frame':
            due = self.advance_clock(message[1])
            if reply is None and not self.waiting:
                return due
            sent = message[2] if len(message) > 2 else None
            return due + self._frame(message[1], None if sent is None else time.time() - sent)
        target = self._find(message[1])
        if target is None:
            return []
        if kind == 'yield':
            self.last_spoken_turn, self.last_spoken_forms = None, ()
            # The user cut in: the speaking reply stops at its next step and the waiting ones never speak.
            dropped = [('done', waiting['rid'], 'yield') for waiting in self.waiting]
            self.waiting = []
            if self.reply is not None:
                self.reply['yield'] = True
            return dropped
        if kind == 'finished' and len(message) > 2:
            target['playback_feedback'] = message[2]
        if target is not reply:
            # A waiting reply: its text arrives as the Thinker writes it; it speaks after the current one.
            if kind == 'token':
                self._add_token(target, message)
            elif kind == 'finished':
                target['text_finished'], target['dots'] = True, None
            elif kind == 'next_patch':
                target['next_patch'] = message[2]
            elif kind == 'end':
                self.waiting.remove(target)
            return []
        if kind == 'token':
            self._add_token(reply, message)
        elif kind == 'finished':
            reply['text_finished'] = True
            reply['dots'] = None       # a held-back trailing number is final now
            if reply['text'].strip() in reply.pop('repeat_candidates', ()):
                reply['retracted'] = True
                return [('retract', reply['rid'])]
        elif kind == 'next_patch':
            reply['next_patch'] = message[2]
        elif kind == 'end':
            self._report()
            reply['talker']._release()
            self.reply = None
        return []

    def _add_token(self, reply: dict, message: tuple) -> None:
        hidden = message[3]
        if not isinstance(hidden, torch.Tensor):      # from ProcessTalker: (float32 array, dtype name)
            hidden = torch.from_numpy(hidden[0]).to(self.device, getattr(torch, hidden[1]))
        reply['ids'].append(message[2])
        # Decoded once per token: the text, and its length after each token (to pair dots tokens with states).
        reply['text'] = mimo_decode(self.model, reply['ids'])
        reply['mimo_ends'].append(len(reply['text']))
        reply['dots'] = None
        reply['hidden'].append(hidden.to(self.device))

    def release_all(self) -> None:
        """The session is over: every reply, speaking or waiting, stops."""
        if self.reply is not None and not self.reply['talker'].done:
            self.reply['talker']._release()
        self.reply, self.waiting = None, []

    def _report(self) -> None:
        reply = self.reply
        if self.log is None or reply is None or not reply['trace']:
            return
        trace = reply['trace']
        stalls = [f for f, status, _, _ in trace if status == 'stall']
        steps = [took for _, status, took, _ in trace if status != 'stall']
        lags = [lag for *_, lag in trace if lag is not None]
        self.log(f"[talker] reply {reply['rid']}: {len(steps)} patches, {len(stalls)} stalls "
                 f"(frames {stalls[:12]}{'...' if len(stalls) > 12 else ''}), step ms mean "
                 f"{1000 * sum(steps) / max(1, len(steps)):.0f} max {1000 * max(steps, default=0):.0f}, "
                 f"queue lag ms max {1000 * max(lags, default=0):.0f}, text_finished {reply['text_finished']}"
                 + (f", slow steps (patch index: ms) {slow}" if (slow := [(i, round(1000 * took)) for i, (_, status, took, _)
                    in enumerate(trace) if status != 'stall' and took > 0.5]) else ''))

    def _new_turn(self):
        if self.batched is not None:
            from amphionlive1.batched_dots import BatchedTurn
            return BatchedTurn(self.model, self.g_cond, self.batched, eos_threshold=self.eos_threshold,
                               ode=('euler', DotsTurn.ode_steps, 1.2), dit=self.dit, enc=self.enc)
        return DotsTurn(self.model, self.g_cond, eos_threshold=self.eos_threshold)

    def _frame(self, f: int, lag=None) -> list[tuple]:
        outputs = []
        while True:
            plan, events = self.plan_frame(f, lag)
            outputs.extend(events)
            if plan is None or self._run_plan(plan, f, outputs):
                return outputs

    def _run_plan(self, plan: dict, f: int, outputs: list) -> bool:
        """Steps ``plan`` and books it into ``outputs``; whether frame ``f`` is done (a preroll patch is not)."""
        talker = plan['reply']['talker']
        pending = len(talker.pending)
        status = talker.step(*plan['args'])
        audio = [] if plan['preroll'] else [('audio', plan['rid'], f, chunk) for chunk in talker.chunks]
        # Even hidden patches must advance a deferred vocoder's decoder state in order.
        audio.extend(('audio_pending', plan['rid'], f, talker, not plan['preroll'])
                     for _ in range(len(talker.pending) - pending))
        talker.chunks.clear()
        outputs.extend(self.finish_frame(plan, status, self._trim_lead(plan['reply'], audio)))
        return status != 'patch' or not plan['preroll']

    def advance_clock(self, f: int) -> list:
        self.real_f = f
        self.held_since = None
        due = [item for frame, item in self.deferred if frame <= f]
        self.deferred = [(frame, item) for frame, item in self.deferred if frame > f]
        return due

    def held_frames(self) -> int:
        """Frames of wall time since the frame loop stopped for a tool call (at most ``MAX_HELD_FRAMES``)."""
        if self.held_since is None:
            return 0
        return min(MAX_HELD_FRAMES, int((time.time() - self.held_since) / 0.08))

    def plan_ahead(self):
        reply = self.reply
        limit = None if self.real_f is None else self.real_f + self.run_ahead_frames + self.held_frames()
        if not self.run_ahead_frames or self.real_f is None or reply is None or reply['talker'].done \
                or reply['yield'] or not self.real_f < reply['next_patch'] <= limit:
            return None, []
        f = reply['next_patch']
        talker = reply['talker']
        plan, events = self.plan_frame(f)
        if plan is None:
            return None, events
        token, _, finished = plan['args']
        if token is None and not finished and not talker.tce_pushed:
            return None, events
        return plan, events

    def run_ahead(self) -> tuple[list[tuple], bool]:
        """Steps the current reply before its frame comes, when its next word is ready and it is less than
        ``run_ahead_frames`` ahead of the frame loop: (outputs, whether it stepped). A step that would stall waits
        for the Thinker. The reply's end (dots' EOS) is held until its frame (``deferred``)."""
        plan, events = self.plan_ahead()
        if plan is None:
            return events, False
        f = plan['f']
        outputs = list(events)
        while plan is not None and not self._run_plan(plan, f, outputs):
            plan, more = self.plan_frame(f)     # after a preroll patch: the same frame's real patch
            outputs.extend(more)
        held = [item for item in outputs if item[0] == 'done']
        self.deferred.extend((f, item) for item in held)
        return [item for item in outputs if item[0] != 'done'], True

    def _trim_lead(self, reply: dict, audio: list) -> list:
        """Cuts the near-silence dots writes before a reply's first sound: up to ``trim_lead_samples``, keeping
        20 ms before the sound. Whole silent patches within the budget are not sent."""
        if not self.trim_lead_samples or reply.get('voiced'):
            return audio
        out = []
        for item in audio:
            if item[0] != 'audio' or reply.get('voiced'):
                out.append(item)
                continue
            pcm, budget = item[3], self.trim_lead_samples - reply.get('trimmed', 0)
            loud = (pcm.abs() > 0.002).nonzero()
            if not len(loud) and pcm.numel() <= budget:
                reply['trimmed'] = reply.get('trimmed', 0) + pcm.numel()
                continue
            cut = max(0, min(int(loud[0]) - DOTS_SR // 50, budget)) if len(loud) else 0
            reply['trimmed'], reply['voiced'] = reply.get('trimmed', 0) + cut, True
            out.append(item[:3] + (pcm[cut:],) + item[4:])
        return out

    def plan_frame(self, f: int, lag=None):
        """Frame ``f``'s talker step, decided now (the text known so far): (plan, []) when a step is due, else
        (None, outputs). ``finish_frame`` books the step's result."""
        if (self.reply is None or self.reply['talker'].done) and self.waiting:
            self._promote(f)
        reply = self.reply
        if reply is None:
            return None, []
        tick = time.perf_counter()
        talker, rid = reply['talker'], reply['rid']
        if talker.done or f < reply['next_patch']:
            return None, []
        if reply['yield']:
            talker.push_yield()
            self._report()
            self.reply = None
            return None, [('done', rid, 'yield')]
        text = reply['text']
        if reply['dots'] is None:      # dots tokens of the text so far, once per text change
            said, said_ends, stable = text, None, len(text)
            if self.number_words:
                stable = talker_text.stable_length(text, reply['text_finished'])
                said, said_ends = talker_text.spoken(text[:stable])
            if self.tags is not None:
                reply['untagged'] = said
                said, said_ends, placed = talker_tags.insert(said, said_ends, rid, reply['text_finished'] and
                                                             stable == len(text), self.tags)
                if placed != reply.setdefault('tags', []) and self.log is not None:
                    self.log(f'[talker] tags {placed}')
                reply['tags'] = placed
            ids, token_ends = dots_encode(self.model.dots.tokenizer, said)
            reply['dots'] = (ids, token_ends, said, said_ends, stable == len(text))
        dots_ids, ends, said, said_ends, whole = reply['dots']
        j = reply['pushed']
        final = j < len(ends) and ((reply['text_finished'] and whole) or _boundary_after(said, ends[j]))
        hidden_row = None
        if final:
            # The Thinker position that wrote it: by its end in the Thinker's text (a number's words end where it does).
            source_end = ends[j] if said_ends is None or not ends[j] else said_ends[ends[j] - 1]
            mimo_ends = reply['mimo_ends']
            pos = next((i for i, end in enumerate(mimo_ends) if end >= source_end), len(mimo_ends) - 1)
            hidden_row = reply['hidden'][max(0, pos)]
        preroll = final and not talker.tce_pushed and talker.patches < len(talker.initial_silence)
        return {'worker': self, 'reply': reply, 'rid': rid, 'f': f, 'final': final, 'tick': tick, 'lag': lag,
                'preroll': preroll,
                'args': (dots_ids[j] if final else None, hidden_row, reply['text_finished'] and j >= len(ends))}, []

    def finish_frame(self, plan: dict, status: str, audio: list) -> list[tuple]:
        reply, rid, f, final = plan['reply'], plan['rid'], plan['f'], plan['final']
        out = list(audio)
        if out and 'mute_repeat' not in reply and any(
                item[0] == 'audio' or (item[0] == 'audio_pending' and item[4]) for item in out):
            # Decide exactly when the first playable patch would leave. A streaming prefix always plays.
            turn = reply.get('user_turn')
            reply['mute_repeat'] = bool(turn is not None and turn == self.last_spoken_turn
                                        and reply['text_finished'] and reply['text'].strip() in self.last_spoken_forms)
            if reply['mute_repeat']:
                if self.log is not None:
                    self.log(f'[talker] reply {rid}: suppressed repeated speech')
            else:
                if turn is not None and turn == self.last_spoken_turn and not reply['text_finished']:
                    prefix = reply['text'].strip().rstrip('�')
                    if any(form.startswith(prefix) for form in self.last_spoken_forms):
                        # Only the player knows if this already-sent audio is still entirely in its queue.
                        reply['repeat_candidates'] = self.last_spoken_forms
                self.last_spoken_turn, self.last_spoken_forms = None, ()
                if reply.get('gap'):
                    out.insert(0, ('audio', rid, f, torch.zeros(self.gap_samples)))
            reply['gap'] = False
        if reply.get('mute_repeat'):
            # The deferred vocoder must still consume its patch. The Thinker, Talker, and yield clocks stay in sync.
            out = [(*item[:4], False) for item in out if item[0] == 'audio_pending']
        reply['trace'].append((f, status, time.perf_counter() - plan['tick'], plan['lag']))
        if status == 'stall':
            reply['next_patch'] = f + 1
        else:
            reply['pushed'] += int(final)
            reply['next_patch'] = f if plan['preroll'] else f + dx.FRAMES_PER_PATCH
            if status == 'eos':
                if (reply.get('user_turn') is not None and plan['args'][2] and reply['pushed']
                        and reply.get('mute_repeat') is False):
                    self.last_spoken_turn = reply['user_turn']
                    self.last_spoken_forms = repeat_forms(reply['text'])
                if self.reply is reply:
                    self._report()
                    self.reply = None
                    if self.waiting:
                        self._promote(f)
                # Only a naturally completed, audible reply has a tail worth protecting. Both
                # run-ahead paths defer done to the frame clock but deliver this marker with the PCM.
                turn = reply['talker']
                if (reply.get('playback_feedback') and plan['args'][2] and reply['pushed']
                        and reply.get('mute_repeat') is False and not reply.get('retracted')
                        and turn.patches < getattr(turn, 'max_patches', 500)):
                    spoken = reply.get('untagged', reply['dots'][2])
                    out.append(('audio_complete', rid, spoken_units(spoken)))
                done = ('done', rid, 'eos')
                out.append((*done, 'repeat') if reply.get('mute_repeat') else done)
        return out


@torch.no_grad()
def warm_up_bridge(model, g_cond, patches: int = 499) -> float:
    """A throw-away turn shaped like a live reply: a short text whose tokens carry Thinker states, then speech with
    no new text (after ``<|text_cond_end|>``) up to ``patches``. warm_up_talker feeds no states and never runs out of
    text, so without this each dots cache growth bucket compiles during the first live replies that reach it: patches
    stall for 5-20 s."""
    start = time.perf_counter()
    turn = DotsTurn(model, g_cond, eos_threshold=2.0)    # never stops on EOS
    ids = turn.dots.tokenizer('Sure, here is what I found in the code.', add_special_tokens=False).input_ids
    bridge = model.bridge
    dim = bridge.norm.normalized_shape[0] if bridge is not None else 0
    device = next(bridge.parameters()).device if bridge is not None else None
    k = 0
    while not turn.done and turn.patches < patches:
        hidden = (torch.randn(dim, device=device, dtype=CUDA_DTYPE)
                  if bridge is not None and k < len(ids) else None)
        turn.step(ids[k] if k < len(ids) else None, hidden, k >= len(ids))
        k += 1
    return time.perf_counter() - start


class LocalTalker:
    """The talker inline in the frame loop: every message is handled at once."""

    def __init__(self, worker: TalkerWorker):
        self.worker, self.out = worker, []

    def send(self, message: tuple) -> None:
        self.out.extend(self.worker.handle(message))

    def poll(self) -> list[tuple]:
        out, self.out = self.out, []
        return out

    def close(self) -> None:
        pass


def exit_with_parent() -> None:
    """A talker process ends when the server that started it dies, even by SIGKILL (Linux parent-death signal);
    the loops below also check the parent pid while idle, for platforms without it."""
    import signal
    import sys
    if not sys.platform.startswith('linux'):
        return
    try:
        import ctypes
        libc = ctypes.CDLL('libc.so.6', use_errno=True)
        libc.prctl(1, signal.SIGTERM)          # PR_SET_PDEATHSIG
        if os.getppid() == 1:                  # the parent already died before prctl
            os._exit(0)
    except OSError:
        pass


def _talker_main(cfg: dict, checkpoint: str, voice_ref: str, eos_threshold: float, optimize: bool,
                 warmup_patches: int, inbox, outbox, cpu_threads: int = 0):
    exit_with_parent()
    parent = os.getppid()
    torch.set_grad_enabled(False)
    from amphionlive1.checkpoint import checkpoint_hidden_size
    device = torch.device('cuda')
    t = time.time()
    # Weights in host memory first, cast, then onto the GPU: loading dots in fp32 on the GPU and casting there peaks
    # at about twice its bf16 size, which a server sharing the card (a standby beside the live one) cannot spare.
    dots = dx.load_dots(cfg['dots_path'], 'cpu')
    bridge = (dx.ThinkerTalkerBridge(checkpoint_hidden_size(checkpoint, cfg),
                                     int(dots.core.llm.config.hidden_size)).to(device)
              if dx.talker_bridge_enabled(cfg) else None)
    source = dx.talker_weights(Path(checkpoint), cfg.get('talker_from'))
    if source is not None:
        if bridge is not None:
            bridge.load_state_dict(torch.load(source / 'bridge.pt', map_location='cpu'))
        dots.core.load_state_dict(torch.load(source / 'dots_core.pt', map_location='cpu'))
    print(f'[talker] weights: {source if source is not None else cfg["dots_path"]} '
          f'({"trained donor" if source is not None else "released dots.tts"}); '
          f'bridge {"on" if bridge is not None else "off (text only)"}', flush=True)
    dots.eval()
    if optimize:
        dots.core.to(CUDA_DTYPE)
    dots.to(device)
    if optimize:
        dots.set_optimize(True)
    model = types.SimpleNamespace(dots=dots, bridge=bridge, mimo_tokenizer=dx.load_thinker_tokenizer(cfg, checkpoint))
    if cpu_threads > 0:
        # Before the warm-up: torch.compile guards on the thread count, so changing it later makes every warmed-up
        # graph recompile during live replies (5-20 s stalls).
        torch.set_num_threads(cpu_threads)
    with torch.autocast('cuda', dtype=CUDA_DTYPE):
        model.talker_initial_silence = initial_silence_patches(
            dots, cfg.get('talker_initial_silence_patches', DEFAULT_INITIAL_SILENCE_PATCHES))
        g_cond = voice_condition(model, load_wave(voice_ref), device)
        if optimize and warmup_patches > 0:
            warm_up_talker(model, g_cond, warmup_patches)
            warm_up_bridge(model, g_cond, patches=warmup_patches)
    worker = TalkerWorker(model, g_cond, eos_threshold=eos_threshold,
                          number_words=bool(cfg.get('talker_number_words', False)), **reply_overlap(cfg))
    voices = {voice_ref: g_cond}
    worker.log = lambda line: print(line, flush=True)
    outbox.put(('ready', time.time() - t))
    with torch.autocast('cuda', dtype=CUDA_DTYPE):
        ahead = True        # whether a run-ahead step may be possible; any message may make one possible
        while True:
            try:
                message = inbox.get_nowait() if ahead and worker.run_ahead_frames else \
                    inbox.get(timeout=HELD_POLL_S if worker.held_since is not None else 5)
            except queue.Empty:
                if (ahead or worker.held_since is not None) and worker.run_ahead_frames:
                    # Nothing to read: spend the time on the next patch, if its text is ready.
                    items, ahead = worker.run_ahead()
                    for item in items:
                        if item[0] == 'audio':
                            item = item[:3] + (item[3].numpy(), time.time())
                        outbox.put(item)
                    if ahead:
                        continue
                if os.getppid() != parent:      # the server died without closing us: free the GPU
                    return
                continue
            ahead = True
            if message[0] == 'reset':
                worker.reply, worker.waiting, worker.deferred, worker.real_f = None, [], [], None
                worker.held_since = None
                if len(message) > 1 and message[1]:     # the session's voice: a reference recording
                    if message[1] not in voices:
                        voices[message[1]] = voice_condition(model, load_wave(message[1]), device)
                    worker.g_cond = voices[message[1]]
                continue
            if message[0] == 'close':
                return
            for item in worker.handle(message):
                if item[0] == 'audio':      # numpy pickles inline; a tensor would go by fd and wait on this process
                    item = item[:3] + (item[3].numpy(), time.time())
                outbox.put(item)


class ProcessTalker:
    """The talker in a child process on the same GPU, fed by queue; ``poll`` collects what it has produced."""

    def __init__(self, cfg: dict, checkpoint: str, voice_ref: str, *, eos_threshold: float = 0.8,
                 optimize: bool = True, warmup_patches: int = 499, cpu_threads: int = 0):
        import torch.multiprocessing as mp
        ctx = mp.get_context('spawn')
        self.inbox, self.outbox = ctx.Queue(), ctx.Queue()
        self.process = ctx.Process(target=_talker_main, daemon=True,
                                   args=(cfg, checkpoint, voice_ref, eos_threshold, optimize, warmup_patches,
                                         self.inbox, self.outbox, cpu_threads))
        self.process.start()
        self.delays: list[float] = []    # patch made -> collected by the frame loop, seconds

    def wait_ready(self, timeout: float = 3600.0) -> float:
        message = self.outbox.get(timeout=timeout)
        if message[0] != 'ready':
            raise RuntimeError(f'talker process: {message}')
        return message[1]

    def send(self, message: tuple) -> None:
        if message[0] == 'token':
            # Plain arrays pickle inline; torch would share the tensor by fd, a handshake with the busy child.
            hidden = message[3].detach()
            message = message[:3] + ((hidden.float().cpu().numpy(), str(hidden.dtype).split('.')[-1]),)
        self.inbox.put(message)

    def poll(self) -> list[tuple]:
        out = []
        while True:
            try:
                item = self.outbox.get_nowait()
            except queue.Empty:
                return out
            if item[0] == 'audio':
                self.delays.append(time.time() - item[4])
                item = item[:3] + (torch.from_numpy(item[3]),)
            out.append(item)

    def reset(self, voice_ref: str | None = None) -> None:
        """A new session: forget any reply (its late audio is dropped by reply id); speak with ``voice_ref``."""
        self.inbox.put(('reset', voice_ref))

    def close(self) -> None:
        self.inbox.put(('close',))
        self.process.join(timeout=10)


def _pool_main(cfg: dict, checkpoint: str, voice_ref: str, eos_threshold: float, optimize: bool,
               warmup_patches: int, inbox, outbox, cpu_threads: int = 0, device: str = 'cuda',
               options: Optional[dict] = None):
    """One talker process of a ``TalkerPool``: a ``TalkerWorker`` per session, all on one dots (``DotsTurn`` parks
    the shared workspaces of the replies not stepping). Messages are handled in arrival order.

    In thread mode (``options['thread']``) it runs inside the server process instead: everything (loading, warm-up,
    the compiled graphs, every cycle) on its own low-priority CUDA stream, so the engine's high-priority stream gets
    the GPU first; and between cycles it waits while ``options['pause']`` (a ``threading.Event``) is set."""
    options = options or {}
    if options.get('thread'):
        low = torch.cuda.Stream(torch.device(device), priority=0)        # 0 is the lowest priority
        with torch.cuda.stream(low):
            return _pool_body(cfg, checkpoint, voice_ref, eos_threshold, optimize, warmup_patches, inbox, outbox,
                              0, device, options)
    exit_with_parent()                  # a process of its own: end with the server
    return _pool_body(cfg, checkpoint, voice_ref, eos_threshold, optimize, warmup_patches, inbox, outbox,
                      cpu_threads, device, options)


def _pool_body(cfg: dict, checkpoint: str, voice_ref: str, eos_threshold: float, optimize: bool,
               warmup_patches: int, inbox, outbox, cpu_threads: int, device: str, options: dict):
    torch.set_grad_enabled(False)
    from amphionlive1.checkpoint import checkpoint_hidden_size
    device = torch.device(device)
    if device.type == 'cuda' and device.index is not None:
        torch.cuda.set_device(device)
    t = time.time()
    # Weights in host memory first, cast, then onto the GPU: loading dots in fp32 on the GPU and casting there peaks
    # at about twice its bf16 size, which a server sharing the card (a standby beside the live one) cannot spare.
    dots = dx.load_dots(cfg['dots_path'], 'cpu')
    bridge = (dx.ThinkerTalkerBridge(checkpoint_hidden_size(checkpoint, cfg),
                                     int(dots.core.llm.config.hidden_size)).to(device)
              if dx.talker_bridge_enabled(cfg) else None)
    source = dx.talker_weights(Path(checkpoint), cfg.get('talker_from'))
    if source is not None:
        if bridge is not None:
            bridge.load_state_dict(torch.load(source / 'bridge.pt', map_location='cpu'))
        dots.core.load_state_dict(torch.load(source / 'dots_core.pt', map_location='cpu'))
    print(f'[talker] weights: {source if source is not None else cfg["dots_path"]} '
          f'({"trained donor" if source is not None else "released dots.tts"}); '
          f'bridge {"on" if bridge is not None else "off (text only)"}', flush=True)
    dots.eval()
    if optimize:
        dots.core.to(CUDA_DTYPE)
    if options.get('llm_quantization') == 'nf4':
        dx.prepare_talker_llm_nf4(dots.core)
        print('[talker] LLM attention and MLP weights: NF4 (BF16 compute)', flush=True)
    dots.to(device)
    if optimize:
        dots.set_optimize(True)
    DotsTurn.cached_vocoder = bool(options.get('cached_vocoder', False))
    DotsTurn.ode_steps = int(options.get('ode_steps', 10))
    DotsTurn.batch_vocoder = DotsTurn.cached_vocoder and bool(options.get('batch_vocoder', False))
    batcher = None
    if DotsTurn.batch_vocoder:
        from amphionlive1.stream_vocoder import BatchVocoder
        batcher = BatchVocoder()
    stepper = llm_rows = dit = enc = None
    if options.get('batched_dots'):
        # Every reply's step of a cycle in phases (batched_dots): LLM rows pooled, vocoder batched.
        from amphionlive1.batched_dots import BatchedDotsLLM, BatchedDotsStep, streaming_prefix_ids
        DotsTurn.cached_vocoder, DotsTurn.batch_vocoder, batcher = True, False, None
        llm_rows = BatchedDotsLLM(dots.core, max_rows=int(options.get('max_replies', 32)),
                                  prefix_ids=streaming_prefix_ids(dots.tokenizer) if options.get('cache_prefix') else ())
        if options.get('batched_dit'):
            # ... and the DiT ODE and the patch encoder of every reply with a pool row in one call each.
            dit, enc = make_batched_dit(dots, rows=int(options.get('dit_rows', 8)),
                                        patches=int(options.get('dit_patches', 128)),
                                        nfe=int(options.get('ode_steps', 10)))
        stepper = BatchedDotsStep(llm_rows, dit=dit, enc=enc)
    if options.get('vocoder_bf16'):
        dots.vocoder.decoder.to(torch.bfloat16)
    model = types.SimpleNamespace(dots=dots, bridge=bridge, mimo_tokenizer=dx.load_thinker_tokenizer(cfg, checkpoint))
    if cpu_threads > 0:
        torch.set_num_threads(cpu_threads)
    tag_spec = talker_tags.spec(cfg.get('talker_tags'))
    voices = {}

    def voice(path):
        path = path or voice_ref
        if path not in voices:
            voices[path] = voice_condition(model, load_wave(path), device)
        return voices[path]
    with torch.autocast('cuda', dtype=CUDA_DTYPE):
        model.talker_initial_silence = initial_silence_patches(
            dots, cfg.get('talker_initial_silence_patches', DEFAULT_INITIAL_SILENCE_PATCHES))
        g_cond = voice(voice_ref)
        if optimize and warmup_patches > 0:
            keep, DotsTurn.batch_vocoder = DotsTurn.batch_vocoder, False
            warm_up_talker(model, g_cond, warmup_patches)
            warm_up_bridge(model, g_cond, patches=warmup_patches)
            DotsTurn.batch_vocoder = keep
        if batcher is not None:     # capture the batch graphs now, not during the first replies
            _warm_batch_vocoder(model, g_cond, batcher)
        if stepper is not None:
            _warm_batched_dots(model, g_cond, llm_rows, stepper, dit, enc)
    workers: dict[int, TalkerWorker] = {}
    greetings = {}  # incremental synthesis on the owning worker, at most one patch per scheduler cycle
    outbox.put(('ready', time.time() - t))
    import os
    # The parent-pid watch is for a talker *process* (the server died without closing it). A talker *thread* lives
    # in the server's own process: its getppid() is the server's parent, which may change (a launcher that exits
    # after the warm-up) without anything having died; the thread then stopped and every later reply was silent.
    parent = None if options.get('thread') else os.getppid()
    ahead = False
    with torch.autocast('cuda', dtype=CUDA_DTYPE):
        while True:
            # One cycle: every message queued now (all sessions' frames that are due), each session's patch computed
            # in order; with the batched vocoder, all of the cycle's patches are then decoded in one call.
            # A session whose frame loop is writing a tool call sends nothing; its speech goes on by wall time.
            held = any(worker.held_since is not None for worker in workers.values())
            try:
                messages = [inbox.get_nowait() if ahead else inbox.get(timeout=HELD_POLL_S if held else 5)]
            except queue.Empty:
                if parent is not None and os.getppid() != parent:   # the server died without closing us: free the GPU
                    return
                if not ahead and not held:
                    continue
                messages = []
            pause = options.get('pause')
            if pause is not None:               # the engine is behind: let it have the GPU first (bounded)
                waited = 0.0
                while pause.is_set() and waited < options.get('max_pause', 0.2):
                    time.sleep(0.005)
                    waited += 0.005
            while len(messages) < 512:
                try:
                    messages.append(inbox.get_nowait())
                except queue.Empty:
                    break
            outputs, round_, planned = [], [], {}
            # Ahead work only takes an idle turn. Control messages, including a yield, retain priority.
            ahead = bool(messages) and bool(cfg.get('talker_run_ahead_ms', DEFAULT_RUN_AHEAD_MS))
            if not messages:
                for sid, worker in workers.items():
                    if stepper is None:
                        items, stepped = worker.run_ahead()
                        outputs.extend((sid, item) for item in items)
                        ahead |= stepped
                        continue
                    plan, items = worker.plan_ahead()
                    outputs.extend((sid, item) for item in items)
                    if plan is not None:
                        plan['ahead'] = True
                        outputs.append((sid, ('plan', plan)))
                        round_.append(len(outputs) - 1)
                        ahead = True
            for message in messages:
                kind = message[0]
                if kind == 'close_all':
                    return
                if kind == 'ping':          # answered after everything queued before it
                    outputs.append((None, ('pong', message[1])))
                    continue
                if kind == 'swap':          # another checkpoint's weights in place (hot_swap), answered like a ping
                    _, key, swap_ckpt, files, number_words = message
                    try:
                        from amphionlive1.hot_swap import swap_talker
                        swap_talker(dots, bridge, swap_ckpt, files)
                        cfg['talker_number_words'] = bool(number_words)
                        voices.clear()      # voice conditioning comes from dots
                    except Exception as error:
                        import traceback
                        traceback.print_exc()
                        outputs.append((None, ('error', ('swap', key), f'{type(error).__name__}: {error}')))
                    outputs.append((None, ('pong', key)))
                    continue
                sid = message[1]
                try:
                    # A preroll frame may consume several already-stable tokens. Finish it before
                    # admitting text that arrived after that frame.
                    if sid in planned and (planned[sid] or kind != 'msg' or message[2][0] != 'token'):
                        _flush(stepper, outputs, round_)        # this session's earlier frame runs first
                        planned.clear()
                    if kind == 'open':
                        workers[sid] = TalkerWorker(model, voice(message[2]), eos_threshold=eos_threshold,
                                                    batched=llm_rows, dit=dit, enc=enc,
                                                    number_words=bool(cfg.get('talker_number_words', False)),
                                                    tags=tag_spec if len(message) > 3 and message[3] else None,
                                                    **reply_overlap(cfg))

                        workers[sid].log = lambda line, sid=sid: print(f'[talker s{sid}] {line[9:]}', flush=True)
                    elif kind == 'close':
                        greeting = greetings.pop(sid, None)
                        if greeting is not None:
                            greeting.close()
                        worker = workers.pop(sid, None)
                        if worker is not None:
                            worker.release_all()
                    elif sid in workers and message[2][0] == 'greeting':
                        greetings[sid] = render_cloned_greeting(workers[sid], message[2][1], stepper, batcher)
                    elif sid in workers and stepper is not None and message[2][0] == 'frame':
                        sent = message[2][2] if len(message[2]) > 2 else None
                        outputs.extend((sid, item) for item in workers[sid].advance_clock(message[2][1]))
                        plan, out = workers[sid].plan_frame(message[2][1], None if sent is None else time.time() - sent)
                        outputs.extend((sid, item) for item in out)
                        if plan is not None:
                            outputs.append((sid, ('plan', plan)))
                            round_.append(len(outputs) - 1)
                            planned[sid] = plan['preroll']
                    elif sid in workers:
                        outputs.extend((sid, item) for item in workers[sid].handle(message[2]))
                except Exception as error:      # this session's talker fails; the others go on
                    import traceback
                    traceback.print_exc()
                    workers.pop(sid, None)
                    outputs.append((None, ('error', sid, f'{type(error).__name__}: {error}')))
            if stepper is not None:
                _flush(stepper, outputs, round_)
            if batcher is not None:
                _run_batch_vocoder(batcher, outputs)
            for sid, greeting in list(greetings.items()):
                try:
                    pcm = next(greeting)
                    if pcm is None:
                        ahead = True
                        continue
                    outputs.append((sid, ('greeting', pcm)))
                except Exception as error:
                    outputs.append((sid, ('greeting_error', str(error))))
                greetings.pop(sid).close()
            for sid, item in _expand(outputs):
                if sid is None:
                    outbox.put(item)
                    continue
                if item[0] == 'audio':
                    item = item[:3] + (item[3].numpy(), time.time())
                outbox.put(('out', sid, item))


def _flush(stepper, outputs: list, round_: list) -> None:
    """Run the planned steps of this round as one ``BatchedDotsStep`` and put each one's outputs (audio, maybe
    'done') where its plan was. A failing round fails only its sessions."""
    pending = [(i, outputs[i][1][1]) for i in round_]
    round_.clear()
    for i, _ in pending:
        outputs[i] = (outputs[i][0], ('many', []))
    while pending:
        try:
            results = stepper.run([(p['reply']['talker'], *p['args']) for _, p in pending])
        except Exception as error:
            import traceback
            traceback.print_exc()
            for i, _ in pending:
                outputs[i] = (None, ('error', outputs[i][0], f'{type(error).__name__}: {error}'))
            return
        following = []
        for (i, p), (status, audio) in zip(pending, results):
            events = outputs[i][1][1]
            items = []
            if audio is not None and not p['preroll']:
                items.append(('audio', p['rid'], p['f'], audio.reshape(-1).float().cpu()))
            worker = p['worker']
            if status == 'eos' and audio is None:     # BatchedDotsStep aborts a failed patch this way.
                p['reply']['playback_feedback'] = False
            finished = worker.finish_frame(p, status, worker._trim_lead(p['reply'], items))
            if p.get('ahead'):
                worker.deferred.extend((p['f'], item) for item in finished if item[0] == 'done')
                finished = [item for item in finished if item[0] != 'done']
            events.extend(finished)
            if p['preroll'] and status == 'patch':
                next_plan, extra = worker.plan_frame(p['f'], p['lag'])
                events.extend(extra)
                if next_plan is not None:
                    if p.get('ahead'):
                        next_plan['ahead'] = True
                    following.append((i, next_plan))
        pending = following


def _expand(outputs: list):
    for sid, item in outputs:
        if item[0] == 'many':
            for sub in item[1]:
                yield sid, sub
        else:
            yield sid, item


def make_batched_dit(dots, *, rows: int, patches: int = 128, nfe: int = 10, compile: bool = True):
    """``--batched-dit``: the DiT pool (``rows`` replies of up to ``patches`` patches; longer ones continue on dots'
    own path) and the patch encoder pool (same rows, whole replies)."""
    from amphionlive1.batched_dit import BatchedDiT, BatchedPatchEncoder
    sampling = dots.config.sampling
    mode = sampling.solver if sampling is not None else dots.core.mode
    solver = dots._get_dit_solver(solver_mode=mode)
    lens = tuple(b for b in (64, 128, 256, 512) if b < patches) + (int(patches),)
    dit = BatchedDiT(solver, max_rows=rows, max_patches=patches, len_buckets=lens, nfe=nfe, compile=compile)
    enc = BatchedPatchEncoder(dots._get_patch_encoder_inference(), max_rows=rows, max_patches=512, compile=compile)
    return dit, enc


def _warm_batched_dots(model, g_cond, llm, stepper, dit=None, enc=None) -> None:
    """Capture the batched LLM graphs and every vocoder bucket with throw-away replies, before live replies; with
    batched_dit, compile and capture the DiT and patch encoder graphs of every bucket too."""
    from amphionlive1.batched_dots import BatchedTurn
    llm.capture_all()
    if dit is not None:
        t = time.time()
        dit.modulations(g_cond)
        n = dit.capture_all() + enc.capture_all()
        print(f'[talker] batched DiT / patch encoder: {n} graphs in {time.time() - t:.0f} s', flush=True)
    n = stepper.voc.BUCKETS[-1]
    turns = [BatchedTurn(model, g_cond, llm, eos_threshold=2.0, dit=dit, enc=enc)
             for _ in range(min(n, len(llm.free)))]
    ids = model.dots.tokenizer('Warm up the batched talker for every bucket now please.',
                               add_special_tokens=False).input_ids
    for k, b in enumerate((len(turns), len(turns)) + tuple(stepper.voc.BUCKETS)):
        stepper.run([(t, ids[k % len(ids)], None, False) for t in turns[:min(b, len(turns))]])
    for t in turns:
        t._release()


def _run_batch_vocoder(batcher, outputs: list) -> None:
    """Replace each ``audio_pending`` placeholder with its patch's audio: round k decodes every reply's k-th
    pending patch in one batched call (a reply that made two patches this cycle needs two rounds, in order)."""
    slots = [i for i, (_, item) in enumerate(outputs) if item[0] == 'audio_pending']
    if not slots:
        return
    queues: dict[int, list[int]] = {}
    turns_of: dict[int, DotsTurn] = {}
    for i in slots:
        queues.setdefault(id(outputs[i][1][3]), []).append(i)
        turns_of[id(outputs[i][1][3])] = outputs[i][1][3]
    k = 0
    while True:
        round_ = [q[k] for q in queues.values() if len(q) > k]
        if not round_:
            break
        turns = [outputs[i][1][3] for i in round_]
        audio = batcher.run([(t.svoc, t.pending[k]) for t in turns])
        for i, a in zip(round_, audio):
            sid, item = outputs[i]
            _, rid, frame, _, emit = item
            if emit:
                outputs[i] = (sid, ('audio', rid, frame, a.reshape(-1).float().cpu()))
            else:
                outputs[i] = (sid, ('many', []))
        k += 1
    for turn in turns_of.values():
        turn.pending.clear()


def _warm_batch_vocoder(model, g_cond, batcher) -> None:
    """Capture the batched vocoder graph of every bucket (with throw-away replies)."""
    n = batcher.BUCKETS[-1]
    turns = [DotsTurn(model, g_cond, eos_threshold=2.0) for _ in range(n)]
    ids = model.dots.tokenizer('Warm up the batched vocoder for every bucket now please.',
                               add_special_tokens=False).input_ids
    k = 0
    for b in (n, n) + tuple(batcher.BUCKETS):    # two full rounds make every row batchable, then each bucket
        for t in turns:
            t.step(ids[k % len(ids)], None, False)
        k += 1
        batcher.run([(t.svoc, t.pending[-1]) for t in turns[:b]])
        for t in turns:
            t.pending.clear()
    for t in turns:
        t._release()


class TalkerPool:
    """``procs`` talker processes (on ``device``, which may be another GPU), each speaking for the sessions assigned
    to it (fewest sessions first). Output is routed back by session id, so a session never receives another's
    audio, whatever reply ids are in flight."""

    def __init__(self, cfg: dict, checkpoint: str, voice_ref: str, *, procs: int = 2, device: str = 'cuda',
                 eos_threshold: float = 0.8, optimize: bool = True, warmup_patches: int = 499, cpu_threads: int = 0,
                 options: Optional[dict] = None, thread: bool = False):
        """``thread``: the talkers run as threads of this process on a low-priority CUDA stream (``_pool_main``)
        instead of processes, so on a shared GPU they only fill the gaps the engine leaves; ``pause`` holds them
        back while the engine catches up."""
        import threading
        import torch.multiprocessing as mp
        ctx = mp.get_context('spawn')
        self.inboxes, self.outboxes, self.processes = [], [], []
        self.thread = bool(thread)
        self.paused = threading.Event()
        for _ in range(int(procs)):
            if self.thread:
                inbox, outbox = queue.Queue(), queue.Queue()
                process = threading.Thread(target=_pool_main, daemon=True, name='talker',
                                           args=(cfg, checkpoint, voice_ref, eos_threshold, optimize,
                                                 warmup_patches, inbox, outbox, 0, device,
                                                 dict(options or {}, thread=True, pause=self.paused)))
            else:
                inbox, outbox = ctx.Queue(), ctx.Queue()
                process = ctx.Process(target=_pool_main, daemon=True,
                                      args=(cfg, checkpoint, voice_ref, eos_threshold, optimize, warmup_patches,
                                            inbox, outbox, cpu_threads, device, options))
            process.start()
            self.inboxes.append(inbox)
            self.outboxes.append(outbox)
            self.processes.append(process)
        self.assigned: dict[int, int] = {}
        self.out: dict[int, list] = {}
        self.errors: dict[int, str] = {}
        self.delays: list[float] = []
        self.pongs: set = set()

    def wait_ready(self, timeout: float = 3600.0) -> float:
        took = 0.0
        for outbox in self.outboxes:
            message = outbox.get(timeout=timeout)
            if message[0] != 'ready':
                raise RuntimeError(f'talker process: {message}')
            took = max(took, message[1])
        return took

    def open(self, sid: int, voice: Optional[str], tags: bool = False) -> 'SessionTalker':
        load = [0] * len(self.inboxes)
        for k in self.assigned.values():
            load[k] += 1
        k = min(range(len(load)), key=lambda i: load[i])
        self.assigned[sid] = k
        self.out[sid] = []
        self.inboxes[k].put(('open', sid, voice, bool(tags)))
        return SessionTalker(self, sid)

    def close(self, sid: int) -> None:
        k = self.assigned.pop(sid, None)
        self.out.pop(sid, None)
        if k is not None:
            self.inboxes[k].put(('close', sid))

    def send(self, sid: int, message: tuple) -> None:
        k = self.assigned.get(sid)
        if k is None:
            return
        if message[0] == 'token':
            hidden = message[3].detach()
            message = message[:3] + ((hidden.float().cpu().numpy(), str(hidden.dtype).split('.')[-1]),)
        self.inboxes[k].put(('msg', sid, message))

    def collect(self) -> None:
        for outbox in self.outboxes:
            while True:
                try:
                    item = outbox.get_nowait()
                except queue.Empty:
                    break
                if item[0] == 'error':
                    self.errors[item[1]] = item[2]
                    continue
                if item[0] == 'pong':
                    self.pongs.add(item[1])
                    continue
                _, sid, item = item
                if sid not in self.out:
                    continue         # a closed session's late output
                if item[0] == 'audio':
                    self.delays.append(time.time() - item[4])
                    item = item[:3] + (torch.from_numpy(item[3]),)
                self.out[sid].append(item)
        if len(self.delays) > 20000:
            del self.delays[:10000]

    def has_output(self, sid: int) -> bool:
        return bool(self.out.get(sid))

    def take(self, sid: int) -> list:
        out = self.out.get(sid) or []
        if out:
            self.out[sid] = []
        return out

    def status(self) -> dict:
        load = [0] * len(self.inboxes)
        for k in self.assigned.values():
            load[k] += 1
        d = sorted(self.delays[-2000:])
        return {'procs': len(self.inboxes), 'sessions_per_proc': load,
                'alive': [p.is_alive() for p in self.processes],
                'collect_lag_ms_p99': round(1000 * d[int(len(d) * .99)], 1) if d else None}

    def pause(self, on: bool) -> None:
        """Thread mode: hold the talkers between cycles (at most ~0.2 s each) while the engine is behind."""
        if on:
            self.paused.set()
        else:
            self.paused.clear()

    def drain(self, timeout: float = 600.0) -> None:
        """Wait until every process has handled everything sent so far."""
        token = time.time()
        for inbox in self.inboxes:
            inbox.put(('ping', (token, id(inbox))))
        want = {(token, id(inbox)) for inbox in self.inboxes}
        end = time.time() + timeout
        while not want <= self.pongs and time.time() < end:
            self.collect()
            time.sleep(0.01)

    def swap(self, checkpoint: str, files, number_words: bool, timeout: float = 900.0) -> None:
        """Every talker process loads ``files`` of ``checkpoint`` into its loaded weights (no session open)."""
        token = ('swap', time.time())
        for inbox in self.inboxes:
            inbox.put(('swap', (token, id(inbox)), str(checkpoint), list(files), bool(number_words)))
        want = {(token, id(inbox)) for inbox in self.inboxes}
        end = time.time() + timeout
        while not want <= self.pongs and time.time() < end:
            self.collect()
            time.sleep(0.01)
        failed = [self.errors.pop(('swap', key)) for key in want if ('swap', key) in self.errors]
        if failed or not want <= self.pongs:
            raise RuntimeError(f'talker swap failed: {failed or "timed out"}')

    def shutdown(self) -> None:
        for inbox in self.inboxes:
            inbox.put(('close_all',))
        for p in self.processes:
            p.join(timeout=10)


class SessionTalker:
    """One session's view of a ``TalkerPool`` (the ``send`` / ``poll`` of ``ProcessTalker``)."""

    def __init__(self, pool: TalkerPool, sid: int):
        self.pool, self.sid = pool, sid

    def send(self, message: tuple) -> None:
        self.pool.send(self.sid, message)

    def poll(self) -> list[tuple]:
        self.pool.collect()
        if self.sid in self.pool.errors:
            raise RuntimeError(f'talker: {self.pool.errors.pop(self.sid)}')
        return self.pool.take(self.sid)


class SharedTalkers:
    """One Talker pool for several Thinker engines in the same process."""

    def __init__(self, pool: TalkerPool):
        from itertools import count
        from threading import RLock

        self.pool = pool
        self.lock = RLock()
        self.ids = count(1)
        self.paused = set()

    def group(self):
        return TalkerGroup(self)


class TalkerGroup:
    """Translate engine-local session IDs to distinct IDs in the shared pool."""

    def __init__(self, shared: SharedTalkers):
        self.shared = shared
        self.sessions = {}

    def open(self, sid, voice, tags=False):
        with self.shared.lock:
            pool_id = next(self.shared.ids)
            talker = self.shared.pool.open(pool_id, voice, tags)
            self.sessions[sid] = pool_id
            return LockedTalker(talker, self.shared.lock)

    def close(self, sid):
        with self.shared.lock:
            pool_id = self.sessions.pop(sid, None)
            if pool_id is not None:
                self.shared.pool.close(pool_id)

    def collect(self):
        with self.shared.lock:
            self.shared.pool.collect()

    def has_output(self, sid):
        with self.shared.lock:
            return self.shared.pool.has_output(self.sessions.get(sid))

    def pause(self, on):
        with self.shared.lock:
            if on:
                self.shared.paused.add(self)
            else:
                self.shared.paused.discard(self)
            self.shared.pool.pause(bool(self.shared.paused))

    def status(self):
        with self.shared.lock:
            return dict(self.shared.pool.status(), shared=True)


class LockedTalker:
    def __init__(self, talker, lock):
        self.talker, self.lock = talker, lock

    def send(self, message):
        with self.lock:
            self.talker.send(message)

    def poll(self):
        with self.lock:
            return self.talker.poll()

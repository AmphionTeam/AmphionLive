"""One live duplex session: the model's frame loop driven by microphone audio as it arrives.

Each 80 ms frame runs once its user audio is in (``LiveUserEncoder``): one Thinker step over the KV cache, the
yield head, and a dots patch on the frames the talker is due. Text the frontend sends (typed text, backend
notices) is read before the next frame, as training places inserts. A tool call is written out between frames;
audio that arrives meanwhile waits and the frames catch up after it.

``push_audio`` returns what happened, in order, as events:

- ``reply.started``: the Thinker opened a reply (its audio starts ``SPEECH_DELAY_FRAMES`` later).
- ``reply.text``: new text of the reply (``delta``).
- ``audio``: 48 kHz float audio of one dots patch (160 ms).
- ``audio.end``: the last PCM has been sent, for players that requested playback feedback.
- ``yield``: the user cut in. The player can finish a short, confirmed ending when ``audio_complete`` is true.
- ``reply.done``: the reply ended (``reason`` eos, yield, next_reply, tool_rejected or session_end) with its ``text``.
- ``tool_call``: a ``<tool_call>`` (``name``, ``arguments``, raw ``text``).
- ``tool_call.rejected``: an invalid generated call was discarded (``reason``, ``tokens``).
"""
from __future__ import annotations

import logging
import math
import re
import time
from collections import deque
from typing import Optional

import torch

from amphionlive1.precision import CUDA_DTYPE
from amphionlive1.yield_head import default_yield_readout, null_logit_penalty, readout_yield_logits

from amphionlive1.deferred_listening import advance_yield, speech_grace_frames

from amphionlive1 import model as dx
from amphionlive1.layout import NINE_B_PROFILES, SessionTools
from amphionlive1.live_encoder import LiveUserEncoder
from amphionlive1.speech import SpeechBlocks, listening, talking_over
from amphionlive1.playback import finish_samples
from amphionlive1.tool_turn import SpokenTurns
from amphionlive1.talker import (DEFAULT_REPLY_GAP_MS, DEFAULT_REPLY_OVERLAP, LocalTalker, TalkerWorker, mimo_decode,
                                 pad_after_yield)

logger = logging.getLogger(__name__)

MODES = ('qa', 'delegation')
_FUNCTION = re.compile(r'<function=([^>]+)>(.*?)</function>', re.S)
_PARAMETER = re.compile(r'<parameter=([^>]+)>(.*?)</parameter>', re.S)


class InvalidGeneratedToolCall(ValueError):
    def __init__(self, message: str, *, reason: str = 'malformed_envelope', tokens: Optional[int] = None,
                 boundary: Optional[int] = None):
        super().__init__(f'Invalid generated tool call: {message}')
        self.reason, self.tokens, self.boundary = reason, tokens, boundary


def parse_tool_call(text: str) -> dict:
    """``<tool_call><function=NAME><parameter=KEY>VALUE</parameter>...</function></tool_call>``, as MiMo writes it."""
    match = _FUNCTION.search(text)
    if match is None:
        return {'name': None, 'arguments': {}}
    return {'name': match.group(1).strip(), 'arguments': {k.strip(): v for k, v in _PARAMETER.findall(match.group(2))}}


def checked_tool_call(text: str, *, delegate_mode: Optional[str] = None) -> dict:
    """``parse_tool_call`` for a complete, well-formed envelope only; anything else raises before it is dispatched.
    Values stay strings; checking them against the offered schemas is the client's job."""
    begin, end = '<tool_call>', '</tool_call>'
    if not text.startswith(begin) or not text.endswith(end):
        raise InvalidGeneratedToolCall('incomplete envelope')
    body = text[len(begin):-len(end)].strip()
    match = _FUNCTION.fullmatch(body)
    if match is None or re.fullmatch(r'[^\s<>]+', match.group(1).strip()) is None:
        raise InvalidGeneratedToolCall('malformed function')
    arguments, previous = {}, 0
    payload = match.group(2)
    for parameter in _PARAMETER.finditer(payload):
        if payload[previous:parameter.start()].strip():
            raise InvalidGeneratedToolCall('malformed parameters')
        key, value = parameter.groups()
        key = key.strip()
        if re.fullmatch(r'[^\s<>]+', key) is None or key in arguments:
            raise InvalidGeneratedToolCall('malformed or duplicate parameter')
        arguments[key] = value
        previous = parameter.end()
    if payload[previous:].strip():
        raise InvalidGeneratedToolCall('malformed parameters')
    name = match.group(1).strip()
    call = {'name': name, 'arguments': arguments}
    if name == 'delegate' and delegate_mode is not None:
        call['delegate_mode'] = delegate_mode
    return call


def checked_session_call(text: str, layout, tools, *, interleaved=False) -> Optional[dict]:
    """A disabled memory call completes normally in the decoder but emits no event."""
    # Preserve legacy interleaved routing unless a 9B profile explicitly selects steer.
    mode = getattr(layout, 'delegate_mode', None)
    if interleaved and getattr(layout, 'prompt_profile', None) not in NINE_B_PROFILES:
        mode = None
    call = checked_tool_call(text, delegate_mode=mode)
    if call['name'] == 'memory' and getattr(layout, 'prompt_profile', None) == 'training':
        if layout.memory_disabled:
            return None
        if not any(t['function']['name'] == 'memory' for t in layout.tool_block(tools) or []):
            raise InvalidGeneratedToolCall('memory unavailable for session', reason='tool_unavailable')
    return call


def decode_tool_call_tokens(step, *, open_id: int, close_id: int, stop_ids, max_tokens: int) -> list[int]:
    """The call's tokens through ``</tool_call>``; a call that writes a frame/chat boundary or a nested
    ``<tool_call>``, or does not close within ``max_tokens``, raises."""
    call, last = [open_id], open_id
    forbidden = set(stop_ids) | {open_id}
    while last != close_id and len(call) < max_tokens:
        last = int(step(last))
        if last in forbidden:
            raise InvalidGeneratedToolCall('unexpected control boundary', reason='control_boundary',
                                           tokens=len(call), boundary=last)
        call.append(last)
    if last != close_id:
        raise InvalidGeneratedToolCall(f'exceeded {max_tokens} tokens without closing',
                                       reason='token_limit', tokens=len(call))
    return call


def event_log_fields(event: dict) -> dict:
    """Keep memory notes out of server diagnostics, including their raw XML and token IDs."""
    if event['type'] == 'tool_call' and event.get('name') == 'memory':
        return {'name': 'memory'}
    return {k: v for k, v in event.items() if k not in ('type', 'frame', 'pcm48k')}


def tool_rejection_message(session, frame: int, reason: str, tokens: int, boundary: Optional[int] = None) -> str:
    """Log only control metadata, never generated arguments or the user's request."""
    message = f'Dropped generated tool call: frame={frame} reason={reason} tokens={tokens}'
    if boundary is not None:
        names = {session.tok_pad: 'pad', session.im_start: 'im_start',
                 session.im_end: 'im_end', session.tool_open: 'tool_open'}
        message += f' boundary={names.get(boundary, "unknown")}'
    return message


def tool_recovery_ids(layout, tool_close: int, im_end: int) -> list[int]:
    """Close the partial assistant message and give the Thinker a tool failure to read."""
    return [tool_close, im_end] + layout.message_ids(
        'tool', 'result failed\nThe generated tool call was invalid and was not executed. '
        'Continue helping the user. If a tool is needed, generate a complete valid call.')


class GraphedThinker:
    """The Thinker over a static KV cache, its one-slot step replayed from a CUDA graph.

    Eager, a one-slot step spends ~41 ms launching ~1700 small kernels for ~14 ms of GPU work; replayed, it takes
    ~16 ms. Needs ``sdpa`` attention (flash-attention 2 reads a static cache's padding and syncs with the host).
    One cache serves one session at a time: ``reset`` zeroes it in place (the graphs keep their addresses).
    Several slots at once (the prompt, inserts) run eagerly into the same cache, except slot counts listed in
    ``graph_sizes``, which get a graph of their own too (the fixed reply header of interleaved checkpoints).
    """

    def __init__(self, model, max_len: int = 16384):
        from transformers import StaticCache
        self.causal = model._causal()
        if self.causal.config._attn_implementation != 'sdpa':
            raise ValueError('GraphedThinker needs attn_implementation sdpa')
        self.device = self.causal.get_input_embeddings().weight.device
        self.max_len = int(max_len)
        self.cache = StaticCache(config=self.causal.config, max_cache_len=self.max_len)
        self.graphs, self.pos = {}, 0     # slot count -> (graph, slot, slot_pos, out)
        self.graph_sizes = {1}

    def reset(self) -> None:
        self.cache.reset()
        self.pos = 0

    def __call__(self, embeds: torch.Tensor, *, return_all: bool = False) -> torch.Tensor:
        """Slots [1, T, H] in at the next positions; the last slot's hidden state out."""
        n = embeds.shape[1]
        if self.pos + n > self.max_len:
            raise RuntimeError(f'session reached the {self.max_len}-slot Thinker cache')
        if n in self.graphs:
            graph, slot, slot_pos, out = self.graphs[n]
            slot.copy_(embeds)
            slot_pos.copy_(torch.arange(self.pos, self.pos + n, device=self.device))
            graph.replay()
            hidden = out[0].clone() if return_all else out[0, -1].clone()
        else:
            positions = torch.arange(self.pos, self.pos + n, device=self.device)
            hidden = self.causal.model(inputs_embeds=embeds, past_key_values=self.cache, use_cache=True,
                                       cache_position=positions).last_hidden_state[0]
            if not return_all:
                hidden = hidden[-1]
            if n in self.graph_sizes:
                self._capture(embeds)      # this step ran for real; the capture itself runs nothing
        self.pos += n
        return hidden

    def _capture(self, embeds: torch.Tensor) -> None:
        slot = embeds.detach().clone()
        slot_pos = torch.arange(self.pos, self.pos + embeds.shape[1], device=self.device)
        side = torch.cuda.Stream(self.device)
        side.wait_stream(torch.cuda.current_stream(self.device))
        torch.cuda.current_stream(self.device).wait_stream(side)
        graph = torch.cuda.CUDAGraph()
        with torch.cuda.graph(graph):
            out = self.causal.model(inputs_embeds=slot, past_key_values=self.cache, use_cache=True,
                                    cache_position=slot_pos).last_hidden_state
        self.graphs[embeds.shape[1]] = (graph, slot, slot_pos, out)


def speech_at(session, block: int, over_reply: bool = False) -> bool:
    """Whether the user talks in 80 ms ``block`` of ``session`` (speech.py): ``listening`` while the model listens,
    the louder ``talking_over`` while a reply plays and its echo is in the microphone. A session built without a
    detector (tests, tools: no ``block_prob``) is judged by energy alone, at the old 0.02."""
    rms = getattr(session, 'block_rms', ())
    if not 0 <= block < len(rms):
        return False
    probs = getattr(session, 'block_prob', None)
    if probs is None:
        return rms[block] >= 0.02
    prob = probs[block] if block < len(probs) else 0.0
    return (talking_over if over_reply else listening)(prob, rms[block])


class ReplyTiming:
    """Per-call microphone and reply timing shared by the single and batched engines."""

    typed_reply_pending = False  # opt-in user submits; consumed by the next reply header
    playback_feedback = False

    def _playback_event(self, item, events) -> bool:
        """The worker can send the last PCM before its EOS frame. Wait for both the frame
        and the player's acknowledgement, in either order, without blocking microphone input."""
        reply = self.reply
        if item[0] == 'audio':
            # A queued reply starts with a gap. Exclude everything before its first
            # nonzero PCM16 sample so playing that gap cannot protect the reply.
            pcm = item[3]
            if reply.get('samples'):
                reply['samples'] += len(pcm)
            else:
                audible = (pcm.abs() > 0.5 / 32767).nonzero()
                if len(audible):
                    reply['samples'] = len(pcm) - int(audible[0, 0])
        if item[0] == 'audio_complete':
            if 'playback_deadline' not in reply and not reply.get('yield_sent'):
                reply['playback_deadline'] = time.monotonic() + 30
                samples = reply.get('samples', 0)
                events.append({'type': 'audio.end', 'id': str(reply['rid']), 'samples': samples,
                               'finish_samples': finish_samples(samples, item[2])})
            return True
        if item[0] == 'done' and item[2] == 'eos' and 'playback_deadline' in reply:
            reply['talker_done'] = True
            events.extend(self.release_playback())
            return True
        return False

    def ack_playback(self, marker: str) -> bool:
        """Disarm this reply only. An early acknowledgement must not advance the Talker clock."""
        reply = self.reply
        if (reply is None or 'playback_deadline' not in reply or marker != str(reply['rid'])
                or reply.get('playback_drained')):
            return False
        reply['playback_drained'] = True
        return True

    def playback_timeout(self) -> Optional[float]:
        """Bound a missing playback acknowledgement even if microphone frames stop arriving."""
        if self.reply is None or 'playback_deadline' not in self.reply:
            return None
        return max(0., self.reply['playback_deadline'] - time.monotonic())

    def release_playback(self) -> list[dict]:
        reply = self.reply
        if reply is not None and 'playback_deadline' in reply and (
                (reply.get('talker_done') and reply.get('playback_drained')) or self.playback_timeout() == 0):
            return self._finish_reply('eos')
        return []

    def _close_playback(self, reply: dict, reason: str) -> str:
        # The worker already released this turn. There is no synthesis to queue or cancel,
        # and its interruption evidence must not carry into a replacement on the same frame.
        self.recent = []
        self.yield_pending = False
        self.talk_over_run = self.talk_over_quiet = 0
        return 'eos' if reason == 'next_reply' and reply.get('playback_drained') else reason

    def _playback_only(self) -> bool:
        """When only the player is speaking, the model is already listening.
        A yield slot would suppress its next decision and replay already-heard input."""
        return (self.playback_feedback and self.reply is not None
                and self.reply.get('text_finished', False) and not self.is_open)

    def _interrupt_playback(self, event: dict) -> list[dict]:
        """A completed Talker no longer has a turn to stop or a yield response to send."""
        reply = self.reply
        self._stop_draining('yield')
        if 'playback_deadline' in reply:
            event['audio_complete'] = True
            return [event, *self._finish_reply('yield')]
        if self.playback_feedback:
            reply['yield_sent'] = True    # EOS and an interruption can cross in flight.
        self._tell('yield', reply['rid'])
        return [event]

    def _init_reply_timing(self, force_reply_after, force_min_speech, force_result_after, force_yield_after):
        # Forced barge-in: this many 80 ms blocks of the user talking over a speaking reply stop it whatever the
        # yield score (ckpt-6000's scores often stay under the threshold for a whole sentence).
        self.force_yield_blocks = math.ceil(float(force_yield_after) / 0.08 - 1e-9) if force_yield_after else 0
        self.talk_over_run, self.talk_over_quiet = 0, 0
        # Forced reply start (force_reply_after): the speech since the last reply.
        self.force_frames = math.ceil(float(force_reply_after) / 0.08 - 1e-9) if force_reply_after else 0
        self.force_min_blocks = max(1, math.ceil(float(force_min_speech) / 0.08 - 1e-9))
        # Whether the user talks, per 80 ms block: Silero VAD with an energy floor (speech.py), beside block_rms.
        self.speech = SpeechBlocks()
        self.spoken_turns = SpokenTurns()
        self.block_prob: list[float] = []
        self.force_voice_blocks = 0
        self.force_run = 0      # consecutive speech blocks now
        self.force_last_voice: Optional[int] = None
        self.result_frames = math.ceil(float(force_result_after) / 0.08 - 1e-9) if force_result_after else 0
        self.result_wait: Optional[int] = None  # idle frames since an unanswered final result was read

    def _observe_voice(self, pcm: torch.Tensor) -> None:
        from amphionlive1.encoder import FRAME_SAMPLES
        audio = torch.cat([self.audio_tail, pcm.reshape(-1).float().cpu()])
        whole = audio.numel() // FRAME_SAMPLES * FRAME_SAMPLES
        if whole:
            blocks = audio[:whole].reshape(-1, FRAME_SAMPLES)
            self.block_rms.extend(blocks.pow(2).mean(1).sqrt().tolist())
        observed = self.speech.push(pcm.reshape(-1).float().cpu())
        self.spoken_turns.observe(observed, len(self.block_prob) + self.model.user_lag, self.reply is not None)
        self.block_prob.extend(p for p, _ in observed)
        self.audio_tail = audio[whole:]

    def _speech(self, block: int, over_reply: bool = False) -> bool:
        return speech_at(self, block, over_reply)

    def _force_reply(self, f: int) -> bool:
        """Whether frame ``f`` must open a reply (see ``force_reply_after``). Speech counts only while no reply is
        playing, so the assistant's own voice in the microphone never asks for another reply. A block is speech by
        ``_speech`` (Silero with an energy floor), and only a continuous ``force_min_speech`` of it counts: WebRTC VAD
        passed faint noise and echo, whose scattered blocks added up over a silence and forced replies to nothing
        (2026-11-24: 8 of 9 forced replies had a mic peak under 0.02)."""
        if (self.typed_reply_pending and self.reply is None and not (self.is_open or self.in_header or self.consumed)
                and not speech_at(self, f - self.model.user_lag)):
            return True
        if self._result_unanswered(f):
            return True
        if not self.force_frames:
            return False
        block = f - self.model.user_lag
        if self.reply is None and 0 <= block < len(self.block_rms):
            if speech_at(self, block):
                self.force_run += 1
                if self.force_run >= self.force_min_blocks:
                    self.force_voice_blocks = max(self.force_voice_blocks, self.force_run)
                if self.force_voice_blocks >= self.force_min_blocks:
                    self.force_last_voice = f
            else:
                self.force_run = 0
        if self.force_last_voice is None or self.force_voice_blocks < self.force_min_blocks:
            return False
        if self.reply is not None or self.is_open or self.in_header or self.consumed:
            return False
        return f - self.force_last_voice >= self.force_frames

    def _result_unanswered(self, f: int) -> bool:
        """Whether a final result has waited ``force_result_after`` idle frames (no reply, the user quiet)."""
        if self.result_wait is None:
            return False
        block = f - self.model.user_lag
        talking = speech_at(self, block)
        if self.reply is not None or self.is_open or self.in_header or self.consumed or talking:
            self.result_wait = 0
            return False
        self.result_wait += 1
        return self.result_wait >= self.result_frames

    def _mark_answered(self) -> None:
        """A reply started: the user's speech so far is answered."""
        self.answered = True
        self.typed_reply_pending = False
        self.result_wait = None
        self.force_voice_blocks, self.force_last_voice, self.force_run = 0, None, 0

    def _init_barge_replay(self, enabled: bool, max_frames: int = 25):
        self.replay_barge_in = enabled
        self.replay_max_frames = max(1, int(max_frames))
        self.recent_users = deque(maxlen=64)
        self.replay = None

    def _barge_frames(self, f: int, reply: Optional[dict]) -> list:
        """The projected user audio of the open (text-carrying) slots of ``reply`` since the user's speech in it
        began (pauses of up to three blocks belong to it), up to frame ``f``: what ``replay_barge_in`` feeds again."""
        if not self.replay_barge_in or reply is None:
            return []
        start, onset, quiet = reply.get('start_f', 0), None, 0
        for g in range(f, max(start, f - 63) - 1, -1):
            if speech_at(self, g - self.model.user_lag, over_reply=True):
                onset, quiet = g, 0
            else:
                quiet += 1
                if quiet > 3 and onset is not None:
                    break
        if onset is None:
            return []
        frames = [u for g, u, closed in self.recent_users if onset <= g <= f and not closed]
        return frames[-self.replay_max_frames:]

    def _talked_over(self, f: int, speaking: bool) -> bool:
        """Whether the user has talked over the speaking reply for force_yield_blocks (pauses of up to three blocks
        do not reset the count)."""
        if not self.force_yield_blocks or not speaking:
            self.talk_over_run, self.talk_over_quiet = 0, 0
            return False
        if speech_at(self, f - self.model.user_lag, over_reply=True):
            self.talk_over_run, self.talk_over_quiet = self.talk_over_run + 1, 0
        else:
            self.talk_over_quiet += 1
            if self.talk_over_quiet > 3:
                self.talk_over_run, self.talk_over_quiet = 0, 0
        return self.talk_over_run >= self.force_yield_blocks

    def _user_spoke_since(self, start_f: int, min_blocks: int = 3, *, end_f: Optional[int] = None) -> bool:
        """Whether the user talked (``min_blocks`` 80 ms blocks of speech, judged as over a reply) since frame
        ``start_f``. A new reply after such speech answers it: the old one is cut, as a barge-in would, instead of
        queued."""
        first = max(0, start_f - self.model.user_lag)
        stop = len(self.block_rms) if end_f is None else min(len(self.block_rms), end_f - self.model.user_lag + 1)
        return sum(speech_at(self, b, over_reply=True) for b in range(first, stop)) >= min_blocks


class LiveDuplexSession(ReplyTiming):
    def __init__(self, model, layout, *, mode: str = 'qa', memories=(), talker=None, g_cond=None,
                 yield_threshold: float = 0.25, eos_threshold: float = 0.8, start_pad_bias: float = 0.0,
                 bias_window: Optional[tuple[int, int]] = None, voice_rms: float = 0.02,
                 max_tool_tokens: int = 512, thinker: Optional[GraphedThinker] = None, yield_window: int = 3,
                 talker_number_words: bool = False, header_tail: Optional[list[int]] = None,
                 decision_with_word: bool = False, speech_delay: int = dx.SPEECH_DELAY_FRAMES,
                 min_user_speech_frames: int = 0, defer_listening_during_text: bool = False,
                 session_tools: Optional[list[dict]] = None, offline: bool = False,
                 system_text: Optional[str] = None,
                 system_ids: Optional[list[int]] = None, yield_readout: Optional[str] = None,
                 yield_speech_grace_frames: int = 0, yield_null_logit_penalty: float = 0.0, force_yield_after: float = 0.0,
                 force_reply_after: float = 0.0, force_min_speech: float = 0.4, force_result_after: float = 0.0,
                 reply_overlap: str = DEFAULT_REPLY_OVERLAP, reply_gap_ms: int = DEFAULT_REPLY_GAP_MS,
                 replay_barge_in: bool = True, replay_max_frames: int = 25):
        """``talker``: a ``ProcessTalker``, or None for the talker inline (``model.dots`` with ``g_cond``).
        ``thinker``: a ``GraphedThinker`` (reset here), or None for the dynamic-cache Thinker.
        Serving defaults are W=3 at threshold 0.25, matching the deployment launcher.
        ``yield_window`` W > 1 fires on 1 - prod(1 - p) over the last W eligible frames
        (checkpoint-4000 on: W=3 at 0.25; one-frame yield labels spread a stop over 2-3 frames).
        ``yield_readout`` (``yield_head.readout_yield_logits``): the state the yield head reads on text-writing frames;
        None: ``null`` when the yield head has a null state, else ``real`` (``yield_head.default_yield_readout``).
        ``talker_number_words``: the inline talker reads numbers as words (checkpoints trained with
        ``talker_number_words``); a ``ProcessTalker`` reads it from its own config.
        ``header_tail`` (checkpoints trained with ``header_frames: 1``, the v2 run): once the Thinker writes
        ``<|im_start|>``, these tokens (``assistant\n<think></think>``) are fed between frames, as in training, and the
        reply text starts on the next frame. None: the whole header takes one frame per token (checkpoint-4000).
        The system prompt and tools are ``layout``'s contract (the checkpoint's); ``session_tools`` (delegation, through
        ``layout.session_tools``): the client's tools, rendered after the enabled contract tools.
        ``force_reply_after`` (seconds, 0: off): when the user has spoken (WebRTC VAD, at least ``force_min_speech``
        seconds while no reply plays) and that much silence follows without a reply, the next token is forced to
        ``<|im_start|>``: the model still chooses the reply's first word or tool call. A turn the model misses
        (it waits for more, e.g. after a trailing phrase) then gets an answer instead of silence.
        ``force_result_after`` (seconds, 0: off): the same for a backend's final result (``result done`` or
        ``result failed``): that many seconds with no reply playing and the user quiet after it is read, and a reply
        is forced, so a result is never read in silence.
        ``replay_barge_in``: while the Thinker writes a reply its slots carry the text, and the user's audio reaches it
        only faintly (``open_user_scale`` and the fusion window); what the user says over a reply is mostly not heard.
        When a yield cuts the reply, the user's frames from the start of their speech in it (at most
        ``replay_max_frames``) are fed again, after the yield slot, as listening slots (zero time, like inserts), so
        the next reply answers the whole interruption."""
        if mode not in MODES:
            raise ValueError(f'mode must be one of {MODES}, got {mode!r}')
        self.model, self.layout, self.mode = model, layout, mode
        if talker is None and model.dots is not None:
            talker = LocalTalker(TalkerWorker(model, g_cond, eos_threshold=eos_threshold,
                                              number_words=talker_number_words, overlap=reply_overlap,
                                              gap_ms=reply_gap_ms))
        self.talker, self.rid = talker, 0
        # reply_overlap 'queue': a reply that a new one followed keeps speaking to its end (the talker queues the new
        # one after a gap); its rid stays here until its speech is done, so its audio still goes out.
        self.reply_overlap, self.draining = reply_overlap, set()
        self.yield_threshold, self.yield_window = yield_threshold, max(1, int(yield_window))
        self.yield_speech_grace_frames = speech_grace_frames(yield_speech_grace_frames)
        self._init_reply_timing(force_reply_after, force_min_speech, force_result_after, force_yield_after)
        self._init_barge_replay(replay_barge_in, replay_max_frames)
        self.last_confirmed_speech = None
        self.recent: list[float] = []      # yield probabilities of the last eligible frames
        self.yield_null_logit_penalty = null_logit_penalty(yield_null_logit_penalty)
        self.yield_readout = yield_readout or default_yield_readout(model)
        self.trace: Optional[list[dict]] = None   # set to [] to record every frame (serve --record-dir)
        self.pending_trace: list[int] = []
        self.start_pad_bias, self.max_tool_tokens = start_pad_bias, max_tool_tokens
        # bias_window (a, b): the bias applies only from a to b frames after the user's speech last ended (an
        # energy VAD on the microphone, frame f hearing block f - 1), and only until a reply starts. Every training
        # reply starts on one frame after the user stops; past it the model never saw a late start, so a bias that
        # rescues missed replies would otherwise also start replies in silence (repeating its last turn).
        self.bias_window, self.voice_rms = bias_window, float(voice_rms)
        # A stop needs the user to have been talking this many 80 ms blocks (energy VAD on the microphone, one
        # quiet block tolerated), like a VAD cascade's barge-in: a cough or a short word does not cut the reply. 0: off.
        self.min_user_speech_frames = int(min_user_speech_frames)
        self.yields_held = 0
        if defer_listening_during_text:
            raise ValueError('TEXT audio deferral was retired; use immediate listening')
        self.defer_listening_during_text = False
        self.yield_audio_history = None
        self.listening_trace = []
        self.yield_pending = False   # the head fired on speech too short so far; fires once it lasts
        self.block_rms: list[float] = []      # microphone RMS per 80 ms block, in order
        self.audio_tail = torch.zeros(0)
        self.last_voice_frame: Optional[int] = None
        self.answered = True                  # no user speech is waiting for a reply
        self.causal = model._causal()
        self.embed = self.causal.get_input_embeddings()
        self.device = self.embed.weight.device
        self.tok_pad, self.im_start, self.im_end = model.pad_id, model.im_start, model.im_end
        self.header_last = layout.header_ids[-1]
        if thinker is not None:
            thinker.graph_sizes.add(len(layout.header_ids))     # an interleaved reply header is one forward
        self.header_tail = list(header_tail) if header_tail else None
        # header_frames 0 (v3): the turn's first token is written right after the header, in the <|im_start|> frame;
        # speech_delay: the first dots patch is due that many frames after the reply opens.
        self.decision_with_word, self.speech_delay = bool(decision_with_word), int(speech_delay)
        self.tool_open, self.tool_close = getattr(model, 'tool_call_ids', (None, None))
        self.hist_len = model.fusion.window_frames - 1 if model.fusion is not None else 0
        self.encoder = None if offline else LiveUserEncoder(model.thinker.encoder, user_lag=model.user_lag, device=self.device)
        self.state = {'z': None, 'cache': None}
        self.thinker = thinker
        if thinker is not None:
            thinker.reset()
        self.pending: list[list[int]] = []          # messages read before the next frame
        self.f = 0
        self.prev, self.consumed, self.is_open, self.in_header = self.tok_pad, False, False, False
        self.reply: Optional[dict] = None
        self.frame_seconds: list[float] = []
        tools = SessionTools(session_tools or [], getattr(session_tools, 'without', ())) if mode == 'delegation' else []
        self.system_text = system_text
        if system_ids is None and self.system_text is None:
            self.system_text = layout.system_text(mode, memories)
        self.system_tools = tools or mode == 'delegation'
        self.tool_calls_enabled = bool(layout.tool_block(self.system_tools))
        self.system_ids = list(system_ids) if system_ids is not None else layout.system_ids(self.system_text, tools=self.system_tools)
        with torch.no_grad(), self._autocast():
            ids = torch.tensor(self.system_ids, device=self.device)
            e = self.embed(ids)[None]
            self._run(e, torch.zeros_like(e), torch.zeros(1, len(self.system_ids), dtype=torch.bool, device=self.device))

    # ---------------------------------------------------------------- inputs

    def insert(self, role: str, text: str) -> None:
        """A message the Thinker reads before the next frame: ``user`` for typed text, ``tool`` for backend notices."""
        self.pending.append(self.layout.message_ids(role, text))
        if role == 'tool' and self.result_frames and text.startswith(('result done', 'result failed')):
            self.result_wait = 0

    @torch.no_grad()
    def push_audio(self, pcm: torch.Tensor, on_frame=None, before_frames=None) -> list[dict]:
        """16 kHz mono float audio in; events of every frame it completes (and talker audio so far) out.

        With ``on_frame``, events go to it as they become available and nothing is returned.
        Speech can arrive during a long tool call, before the current frame finishes."""
        self._observe_voice(pcm)
        ready = self.encoder.push(pcm)
        events = []
        if before_frames is not None and self.f < ready:
            before_frames()
        with self._autocast():
            while self.f < ready:
                frame = self.encoder.frames[self.f]
                self.encoder.frames[self.f] = None      # each frame is read once
                if on_frame is None:
                    events.extend(self._step(frame))
                elif done := self._step(frame, on_frame=on_frame):
                    on_frame(done)
        if on_frame is None:
            return events + self._talker_events()
        if tail := self._talker_events():
            on_frame(tail)
        return []

    def _bias_open(self, f: int) -> bool:
        """Whether the start bias applies on frame ``f`` (see ``bias_window``)."""
        if self.bias_window is None:
            return True
        if speech_at(self, f - self.model.user_lag):
            self.last_voice_frame, self.answered = f, False
        if self.answered or self.last_voice_frame is None:
            return False
        since = f - self.last_voice_frame
        return self.bias_window[0] <= since <= self.bias_window[1]

    def _user_run(self, f: int) -> int:
        """Blocks of user speech ending at the block frame ``f`` hears (one quiet block tolerated), up to the gate."""
        block, run, quiet = f - self.model.user_lag, 0, 0
        while 0 <= block < len(self.block_rms) and run < self.min_user_speech_frames:
            if speech_at(self, block, over_reply=True):
                run, quiet = run + 1, 0
            else:
                quiet += 1
                if quiet > 1:
                    break
            block -= 1
        return run

    def close(self) -> list[dict]:
        events = self._talker_events() + self._finish_reply('session_end')
        return events

    @property
    def backlog_frames(self) -> int:
        """Frames whose audio is in but that have not run yet (after a tool call, or when the GPU falls behind)."""
        return len(self.encoder.frames) - self.f

    # ---------------------------------------------------------------- one frame

    def _autocast(self):
        return torch.autocast(self.device.type, dtype=CUDA_DTYPE, enabled=self.device.type == 'cuda')

    def _run(self, embeds: torch.Tensor, users: torch.Tensor, closed: torch.Tensor, *, return_all: bool = False) -> torch.Tensor:
        """Slots through fusion and the Thinker cache; returns the last hidden state."""
        if self.model.fusion is None:
            fused = torch.where(closed[..., None], users, embeds)
        else:
            fused, z = self.model.fusion(embeds, users, closed, history=self.state['z'])
            self.state['z'] = (z if self.state['z'] is None else torch.cat([self.state['z'], z], dim=1))[:, -self.hist_len:]
        if self.thinker is not None:
            return self.thinker(fused.to(embeds.dtype), return_all=True) if return_all else self.thinker(fused.to(embeds.dtype))
        out = self.causal.model(inputs_embeds=fused.to(embeds.dtype), past_key_values=self.state['cache'], use_cache=True)
        self.state['cache'] = out.past_key_values
        rows = out.last_hidden_state[0]
        return rows if return_all else rows[-1]

    def _tell(self, *message) -> None:
        # A header/tool call is not evidence of speech. Hold Talker startup until
        # the first spoken token; tool-only turns must never synthesize audio.
        # The voice setup (prepare) goes now, so it runs while the Thinker picks the first word or writes a call.
        if self.talker is None:
            return
        pending = getattr(self, '_pending_talker_starts', None)
        if pending is None:
            pending = self._pending_talker_starts = {}
        kind = message[0]
        if kind == 'start':
            pending[message[1]] = [message]
            self.talker.send(('prepare', message[1]))
            return
        if kind == 'next_patch' and message[1] in pending:
            pending[message[1]] = [pending[message[1]][0], message]
            return
        if kind in ('finished', 'end', 'yield') and message[1] in pending:
            pending.pop(message[1])
            self.talker.send(('end', message[1]))      # the prepared turn never speaks
            return
        if kind == 'token':
            for held in pending.pop(message[1], ()):
                self.talker.send(held)
        if kind == 'finished' and self.playback_feedback:
            message = (*message, True)
        self.talker.send(message)

    def _finish_reply(self, reason: str) -> list[dict]:
        reply, self.reply = self.reply, None
        if reply is None:
            return []
        if 'playback_deadline' in reply:
            reason = self._close_playback(reply, reason)
        elif reason == 'next_reply' and self.reply_overlap == 'queue' and reply['ids'] \
                and not self._user_spoke_since(reply.get('start_f', self.f)):
            # Not cut: the talker says the rest of its text, then the new reply. What the Thinker wrote is what
            # the user hears, so the new reply has no reason to say it again.
            self._tell('finished', reply['rid'])
            self.draining.add(reply['rid'])
        elif reason != 'eos':
            self._tell('end', reply['rid'])
        if reason == 'session_end':
            self._stop_draining('end')
        return [{'type': 'reply.done', 'frame': self.f, 'reason': reason, 'text': mimo_decode(self.model, reply['ids'])}]

    def _stop_draining(self, kind: str) -> None:
        """Replies still finishing their speech stop now (``yield``: the user cut in; ``end``: the session ended);
        whatever audio of theirs is still on its way is dropped."""
        if self.talker is not None:
            for rid in sorted(self.draining):
                self.talker.send((kind, rid))
        self.draining.clear()

    def _talker_events(self) -> list[dict]:
        """Speech of the current reply and of replies still finishing (``draining``); the current reply's end when
        dots stops. Output of replies already closed is dropped."""
        if self.talker is None:
            return []
        events = []
        for item in self.talker.poll():
            current = self.reply is not None and item[1] == self.reply['rid']
            if current and getattr(self, 'playback_feedback', False) and self._playback_event(item, events):
                continue
            if item[0] == 'audio' and (current or item[1] in self.draining):
                if current and self.reply.get('yield_sent'):
                    continue
                events.append({'type': 'audio', 'frame': item[2], 'pcm48k': item[3]})
            elif item[0] == 'done':
                self.draining.discard(item[1])
                if current:
                    events += self._finish_reply('yield' if self.reply.get('yield_sent') else item[2])
        return events

    def _reject_tool_call(self, reason: str, tokens: int, boundary: Optional[int] = None) -> list[dict]:
        logger.warning(tool_rejection_message(self, self.f, reason, tokens, boundary))
        # The sampled boundary or closing token has not entered the cache. Repair the message before the next frame.
        self.pending.append(tool_recovery_ids(self.layout, self.tool_close, self.im_end))
        self.replay = None
        self.recent_users.clear()
        self.recent.clear()
        self.is_open = self.in_header = False
        return self._finish_reply('tool_rejected') + [
            {'type': 'tool_call.rejected', 'frame': self.f, 'reason': reason, 'tokens': tokens}]

    def _reply_logits(self, hidden: torch.Tensor) -> torch.Tensor:
        logits = self.causal.lm_head(hidden)
        if self.tool_open is not None and not self.tool_calls_enabled:
            # The checkpoint can select the tool marker even when its prompt has no tool definitions.
            logits[..., self.tool_open] = float('-inf')
        return logits

    def _step(self, user_frame: torch.Tensor, on_frame=None) -> list[dict]:
        if getattr(self.model, 'interleave', None):
            from amphionlive1.interleave import step_interleaved
            return step_interleaved(self, user_frame)
        model, device, f = self.model, self.device, self.f
        tick = time.perf_counter()
        events: list[dict] = []
        if self.pending:
            self.pending_trace = [t for message in self.pending for t in message]
            ids = torch.tensor([[t for message in self.pending for t in message]], device=device)
            self.pending = []
            e = self.embed(ids)
            self._run(e, torch.zeros_like(e), torch.zeros(ids.shape, dtype=torch.bool, device=device))
        token_in, consumed = self.prev, self.consumed
        if token_in == self.im_start:
            self.is_open = True
        closed = not (self.is_open or consumed) or (token_in == self.tok_pad and not consumed)
        if token_in == self.im_end or consumed:
            self.is_open = False
        e = self.embed(torch.tensor([[token_in]], device=device))
        if consumed:
            e = model.control_embedding.weight[dx.YIELD_SLOT].to(e.dtype)[None, None]
        u = model.project_user(user_frame.to(device)[None]).to(self.embed.weight.dtype)[None]
        self.listening_trace.append({'source_frame':f, 'processed_frame':f,
                                     'delay_frames':0, 'deferred':False})
        h = self._run(e, u, torch.tensor([[closed]], device=device))
        if self.replay_barge_in:
            self.recent_users.append((f, u.detach(), bool(closed)))
        replayed = 0
        if consumed and self.replay is not None:
            # After the yield slot: the interruption the user spoke over the reply, heard again as listening slots,
            # with this slot's own audio (the yield embedding carried it) last.
            users = torch.cat(self.replay + [u], dim=1)
            replayed = users.shape[1]
            pads = self.embed(torch.full((1, replayed), self.tok_pad, dtype=torch.long, device=device))
            self._run(pads, users, torch.ones(1, replayed, dtype=torch.bool, device=device))
        self.replay = None
        logits = self._reply_logits(h)
        bias_open = self._bias_open(f)
        if self.start_pad_bias and bias_open and not self.is_open and not self.in_header:
            logits = logits.clone()
            logits[..., self.tok_pad] += self.start_pad_bias
        token = int(logits.argmax())
        force_start = token == self.tok_pad and self._force_reply(f)
        if force_start:
            token = self.im_start
        ylogit, self.yield_audio_history, yreal, ynull = readout_yield_logits(
            model, h, user_frame.to(device), audio_history=self.yield_audio_history,
            text=torch.tensor(not closed, device=device), readout=self.yield_readout,
            null_penalty=self.yield_null_logit_penalty)
        yprob = float(ylogit.sigmoid())
        if self.trace is not None:
            # How sure the pad was: its logit over the best other token (< 0 means something else won).
            others = logits.float().clone()
            others[..., self.tok_pad] = float('-inf')
            best = int(others.argmax())
            self.trace.append({'f': f, 't': round(time.time(), 3), 'tok': token, 'p_yield': round(yprob, 4),
                               'p_real': round(float(yreal.sigmoid()), 4),
                               'p_null': None if ynull is None else round(float(ynull.sigmoid()), 4),
                               'open': bool(self.is_open or self.in_header),
                               'pad_margin': round(float(logits[..., self.tok_pad].float() - others[..., best]), 3),
                               'alt': best, 'closed': bool(closed), 'consumed': bool(consumed),
                               'inserted': len(self.pending_trace), 'listening_deferred':False,
                               'replayed_audio_frames':replayed, 'listening_queue_frames':0,
                               'replay_compute_ms':0., 'forced': force_start})
            self.pending_trace = []
        if consumed:
            token = self.tok_pad
        reply = self.reply
        # Evaluate yield while the reply is speaking (without a Talker: until its text ends).
        speaking = (reply is not None and not reply.get('speech_pending') and not reply.get('playback_drained')
                    and not reply.get('yield_sent') and (self.talker is not None or not reply['text_finished']))
        if self.trace is not None:
            self.trace[-1].update(speaking=speaking, rid=None if reply is None else reply['rid'])
        voice = self._user_run(f) if self.min_user_speech_frames > 0 else 0
        fires, score = advance_yield(self, yprob, speaking=speaking, consumed=consumed, user_run=voice)
        if self._talked_over(f, speaking and not consumed) and not fires:
            fires, score = True, 1.0
        playback_only = fires and self._playback_only()
        if fires and self.playback_feedback:
            # A simultaneous header must not replace the reply before its audio is flushed.
            token = self.tok_pad
        keep = 1. - score
        if token == self.tool_open and self.tool_open is not None and reply is not None and not reply['ids']:
            self._tell('next_patch', reply['rid'], f + 1 + self.speech_delay)
        if reply is not None and not reply['text_finished'] and token not in (self.tok_pad, self.tool_open):
            if token == self.im_end:
                reply['text_finished'] = True
                self._tell('finished', reply['rid'])
                if not reply['ids']:
                    events += self._finish_reply('eos')
            else:
                reply['speech_pending'] = False
                reply['ids'].append(token)
                self._tell('token', reply['rid'], token, h.detach())
                text = mimo_decode(model, reply['ids'])
                if len(text) > reply['sent_chars'] and not text.endswith('\ufffd'):
                    events.append({'type': 'reply.text', 'frame': f, 'delta': text[reply['sent_chars']:]})
                    reply['sent_chars'] = len(text)
        if self.header_tail and token == self.im_start and not consumed:
            # One-frame header: the rest is fixed text, written between frames (open, no user audio).
            previous = self.im_start
            for forced in self.header_tail:
                e = self.embed(torch.tensor([[previous]], device=device))
                self._run(e, torch.zeros_like(e), torch.zeros(1, 1, dtype=torch.bool, device=device))
                previous = forced
            token, self.is_open, self.in_header = self.header_tail[-1], True, True
            if self.decision_with_word:
                # The turn's first token, right after the header (training's out slot). A reply opens on this frame;
                # a tool call is written below and its reply opens on the next frame. The talker pairs a first word
                # with this frame's state, as training pairs it with the onset frame.
                e = self.embed(torch.tensor([[previous]], device=device))
                word_hidden = self._run(e, torch.zeros_like(e), torch.zeros(1, 1, dtype=torch.bool, device=device))
                logits = self._reply_logits(word_hidden).clone()
                logits[..., self.tok_pad] = float('-inf')
                first, self.in_header = int(logits.argmax()), False
                tool_only = first == self.tool_open and self.tool_open is not None and \
                    getattr(model, 'call_after_reply', False)
            if self.decision_with_word and tool_only:
                # Speak first: a call alone in its message, after a reply's words. The reply keeps speaking.
                token = first
            elif self.decision_with_word:
                events += self._finish_reply('next_reply')
                self.rid += 1
                self._mark_answered()
                self.reply = reply = {'rid': self.rid, 'ids': [], 'text_finished': False, 'sent_chars': 0, 'speech_pending': True,
                                      'start_f': self.f}
                self._tell('start', self.rid, f - 1)     # the talker counts from the frame before the reply opens
                tool = first == self.tool_open and self.tool_open is not None
                self._tell('next_patch', self.rid, f + (1 if tool else 0) + self.speech_delay)
                events.append({'type': 'reply.started', 'frame': f, **({'forced': True} if force_start else {})})
                if first == self.im_end:
                    reply['text_finished'] = True
                    self._tell('finished', self.rid)
                    events += self._finish_reply('eos')
                elif not tool:
                    reply['speech_pending'] = False
                    reply['ids'].append(first)
                    self._tell('token', self.rid, first, h.detach())
                token = first
        if token == self.im_start:
            self.in_header = True
        elif self.in_header and token == self.header_last:
            self.in_header = False
            events += self._finish_reply('next_reply')
            self.rid += 1
            self._mark_answered()
            self.reply = reply = {'rid': self.rid, 'ids': [], 'text_finished': False, 'sent_chars': 0, 'speech_pending': True,
                                      'start_f': self.f}
            self._tell('start', self.rid, f)
            if self.speech_delay != dx.SPEECH_DELAY_FRAMES:
                self._tell('next_patch', self.rid, f + 1 + self.speech_delay)
            events.append({'type': 'reply.started', 'frame': f})
        if fires:
            self.replay = None if playback_only else self._barge_frames(f, reply) or None
            events += self._interrupt_playback({'type': 'yield', 'frame': f, 'prob': 1.0 - keep,
                                                'audio_source_frame': f, 'deferred_frames': 0})
        self._tell('frame', f, time.time())
        events += self._talker_events()
        if token == self.tool_open and self.tool_open is not None and not consumed:
            # A tool call can take many tokens within this one microphone frame.
            # Let the worker keep speaking by wall time and forward its audio in order.
            has_speech = self.draining or (self.reply and self.reply['ids'])
            send_speech = on_frame if self.talker is not None and has_speech else None
            if send_speech is not None:
                self._tell('tool_wait', time.time())
            if on_frame is not None and events:
                on_frame(events)
                events = []

            def next_tool_token(last):
                e = self.embed(torch.tensor([[last]], device=device))
                h = self._run(e, torch.zeros_like(e), torch.zeros(1, 1, dtype=torch.bool, device=device))
                predicted = int(self.causal.lm_head(h).argmax())
                if send_speech is not None and last != self.tool_close and (speech := self._talker_events()):
                    send_speech(speech)
                return predicted
            call = []
            try:
                call = decode_tool_call_tokens(next_tool_token, open_id=token, close_id=self.tool_close,
                                               stop_ids=(self.tok_pad, self.im_start, self.im_end),
                                               max_tokens=self.max_tool_tokens)
                text = mimo_decode(model, call, keep_special=True)
                parsed = checked_session_call(text, self.layout, self.system_tools)
            except InvalidGeneratedToolCall as error:
                tokens = error.tokens if error.tokens is not None else len(call)
                events += self._reject_tool_call(error.reason, tokens, error.boundary)
                token, fires = self.tok_pad, False
            else:
                if parsed is not None:
                    events.append({'type': 'tool_call', 'frame': f, 'text': text, **parsed})
                token = call[-1]
                if getattr(model, 'call_after_reply', False) and token == self.tool_close and \
                        (self.reply is None or self.reply['ids'] or self.reply['text_finished']):
                    # A tool-only message ends with <|im_end|> written after the call (training's last out slot): the
                    # call's close goes in, and <|im_end|> is the next frame's input.
                    next_tool_token(token)
                    token, self.is_open = self.im_end, False
                if self.reply is not None and not self.reply['ids']:
                    self._tell('next_patch', self.reply['rid'], f + 1 + self.speech_delay)
        self.prev = pad_after_yield(token, fires, self.tok_pad)
        self.consumed = fires and not playback_only
        if device.type == 'cuda':
            torch.cuda.synchronize(device)
        self.frame_seconds.append(time.perf_counter() - tick)
        self.f += 1
        return events

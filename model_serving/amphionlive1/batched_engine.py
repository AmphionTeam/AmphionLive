"""Many live duplex sessions on one GPU: every session's frames run in shared batched steps.

``BatchedSession`` is ``engine.LiveDuplexSession`` with its frame split around the model step:

- ``frame_input``: what the session feeds the Thinker for its next frame (the token it wrote last or the yield
  embedding, its encoder frame, closed/open, the start-pad bias): the part of ``_step`` before the model.
- ``frame_output``: the step's token, runner-up, pad margin, yield probability in; reply, yield,
  talker and tool-call bookkeeping as in ``_step``; events out.
- A ``<tool_call>`` no longer blocks the frame loop: the session switches to writing it, one token per step
  (``tool_input`` / ``tool_output``, no user audio, as the single-session loop writes it between frames), while its
  frames wait; then they catch up. Meanwhile the talker keeps speaking by wall time (``tool_wait``).
- Checkpoints trained with ``header_frames: 1`` (the v2 run, checkpoint-5000 on): once the Thinker writes
  ``<|im_start|>``, the rest of the reply header (``assistant\n<think></think>``) is fed the same way, one token per
  step between frames (``Engine(header_tail=...)``, as ``engine.LiveDuplexSession``), and the reply starts on that
  frame.
- Inserts (typed text, backend notices) run before the session's next frame, as a prefill of its row in chunks of
  ``prefill_chunk`` slots between steps, so a long insert does not stall the other sessions.

- A client's ``session.update`` (``Engine.update``) waits on the session: new tools for the next quiet point
  (``long_session.BatchedLongSessions.maybe_update``), a new voice for the next reply boundary (``_apply_voices``).

``Engine`` owns the model and the scheduler thread. Each loop:

1. takes what the connections queued (audio, inserts, updates, opens, closes), in order per session;
2. encodes every complete encoder chunk of every session in one batched step (``live_encoder.BatchedEncoder``);
3. runs at most ``prefill_chunk`` slots of one pending prefill (a new session's prompt beyond the shared cached
   prefix, or an insert);
4. runs one batched Thinker step (``batched_thinker.BatchedThinker``) over every session with a frame ready or a
   tool call to write, once all of them are ready or the oldest ready frame has waited ``coalesce_ms``;
5. hands each session its row of the result; talker output goes back to its session by session id.

A session whose processing raises (or whose cache is full) is closed alone with an ``error`` event; the others go on.
The talker is a pool of processes (``talker.TalkerPool``), each speaking for many sessions.
"""
from __future__ import annotations

import collections
import concurrent.futures
import hashlib
import queue
import re
import statistics
import threading
import time
import traceback
from typing import Callable, Optional

import torch

from amphionlive1.precision import CUDA_DTYPE
from amphionlive1 import model as dx
from amphionlive1.batched_thinker import BatchedThinker
from amphionlive1.deferred_listening import advance_yield, speech_grace_frames
from amphionlive1.encoder import FRAME_SAMPLES
from amphionlive1.tool_turn import READ_HELP_GRACE, READ_HELP_TIMEOUT, deferred_result
from amphionlive1.engine import (MODES, InvalidGeneratedToolCall, ReplyTiming, checked_session_call, speech_at,
                                 tool_recovery_ids, tool_rejection_message)
from amphionlive1.idle import PostReplyIdle, listening
from amphionlive1.live_encoder import BatchedEncoder, PooledUserEncoder
from amphionlive1.talker import DEFAULT_REPLY_OVERLAP, mimo_decode, pad_after_yield


def overloaded_session(live, max_backlog: int):
    """Shed the session furthest behind. Audio queued while writing a call or waiting for a lookup is exempt
    until the session catches up, so only further backlog growth can shed it."""
    for s in live:
        waiting = s.tool is not None or getattr(s, 'pending_read_help', None) is not None
        s.tool_debt = s.backlog_frames if waiting else min(getattr(s, 'tool_debt', 0), s.backlog_frames)
    behind = [s for s in live if s.ready and s.backlog_frames - s.tool_debt > max_backlog]
    return max(behind, key=lambda s: s.backlog_frames - s.tool_debt) if behind else None


class SessionClosed(Exception):
    pass


class BatchedSession(ReplyTiming):
    """One session's state machine (``engine.LiveDuplexSession`` without the model calls)."""

    playback_edits = False
    last_audio_rid = None
    inline_read_help = False
    pending_read_help: Optional[tuple[int, float]] = None
    late_read_help: Optional[tuple[int, float]] = None

    def __init__(self, engine: 'Engine', sid: int, *, mode: str, memories=(), voice: Optional[str] = None,
                 yield_threshold: float = 0.25, eos_threshold: float = 0.8, start_pad_bias: float = 0.0,
                 bias_window: Optional[tuple[int, int]] = None, voice_rms: float = 0.02,
                 max_tool_tokens: int = 512, yield_window: int = 1, emit: Callable[[list], None] = None,
                 opening_pad_bias: Optional[float] = None, qa_system: Optional[str] = None, session_tools=None,
                 min_user_speech_frames: int = 0, account_instructions: str = '', yield_speech_grace_frames: int = 0,
                 system_text: Optional[str] = None, force_reply_after: float = 0,
                 force_result_after: float = 0, force_yield_after: float = 0, replay_barge_in: bool = True):
        if mode not in MODES:
            raise ValueError(f'mode must be one of {MODES}, got {mode!r}')
        model, layout = engine.model, engine.layout
        self.idle = None
        self.engine, self.sid, self.mode, self.model, self.layout = engine, sid, mode, model, layout
        self.emit = emit or (lambda events: None)
        # Reply ids are unique across sessions (talker output is routed by session too).
        self.rid = sid << 32
        self.yield_threshold, self.yield_window = yield_threshold, max(1, int(yield_window))
        self.yield_speech_grace_frames = speech_grace_frames(yield_speech_grace_frames)
        self.last_confirmed_speech = None
        self.recent: list[float] = []
        # A yield needs this many 80 ms blocks of user speech (engine.LiveDuplexSession, deferred_listening.advance_yield).
        self.min_user_speech_frames, self.yield_pending, self.yields_held = int(min_user_speech_frames), False, 0
        self.trace: Optional[list[dict]] = None
        self.start_pad_bias, self.max_tool_tokens = start_pad_bias, max_tool_tokens
        # Before the session's first reply a lone greeting ("你好") hardly tips the model into answering, while a
        # strong bias later in a call makes it talk over pauses: opening_pad_bias (None: start_pad_bias) until then.
        self.opening_pad_bias, self.replied = opening_pad_bias, False
        self.bias_window, self.voice_rms = bias_window, float(voice_rms)
        self.block_rms: list[float] = []
        self.audio_tail = torch.zeros(0)
        self._init_reply_timing(force_reply_after, 0.4, force_result_after, force_yield_after)
        self._init_barge_replay(replay_barge_in and getattr(engine, 'native_listening', None) is None)
        self.last_voice_frame: Optional[int] = None
        self.answered = True
        self.tok_pad, self.im_start, self.im_end = model.pad_id, model.im_start, model.im_end
        self.header_last = layout.header_ids[-1]
        self.header_tail = engine.header_tail
        self.decision_with_word = getattr(engine, 'decision_with_word', False)
        self.speech_delay = getattr(engine, 'speech_delay', dx.SPEECH_DELAY_FRAMES)
        self.tool_open, self.tool_close = model.tool_call_ids
        self.f = 0
        self.prev, self.consumed, self.is_open, self.in_header = self.tok_pad, False, False, False
        self.reply: Optional[dict] = None
        self.yielded_rids: set[int] = set()
        # The engine's reply overlap ('queue'): a reply that a new one followed keeps speaking to its end; its rid stays
        # here until its speech is done, so its audio still goes out.
        self.reply_overlap = getattr(engine, 'reply_overlap', DEFAULT_REPLY_OVERLAP)
        self.draining: set[int] = set()
        self.tool: Optional[dict] = None
        self.voice = voice
        # qa_system: an experiment's own QA prompt (batched_server --allow-prompt-overrides); the trained one otherwise.
        self.qa_system = qa_system if mode == 'qa' else None
        self.system_text = self.qa_system or system_text or layout.system_text(
            mode, memories, account_instructions=account_instructions)
        self.system_tools = (session_tools or True) if mode == 'delegation' else False
        self.system_ids = layout.system_ids(self.system_text, tools=self.system_tools)
        self.prefill_queue: collections.deque = collections.deque()   # (token ids, kind) not yet in the cache
        self.inserts: collections.deque = collections.deque()         # inserts awaiting their turn on the audio frame clock
        self.row: Optional[int] = None
        self.ready = False            # prompt in the cache, session.ready sent
        self.closed = False
        self.encoder: Optional[PooledUserEncoder] = None
        self.caption_encoder: Optional[PooledUserEncoder] = None
        self.frame_ready_at: list[float] = []     # per encoder frame: arrival of the audio that completed it
        self.last_audio_at = 0.0
        self.frame_seconds: list[float] = []
        self.lags: list[float] = []
        self.started = time.time()
        self.talker = None
        self.playback_turn = None
        self.last_reply_start = None
        self.forced_speech = collections.deque()
        self.speech_after_prefill = None
        self.native_resume_pending = False
        # session.update, until applied: (SessionTools, frame asked on) and (reference recording, session.updated label).
        self.pending_tools: Optional[tuple] = None
        self.pending_voice: Optional[tuple[str, str]] = None

    # ---------------------------------------------------------------- inputs

    def observe_voice(self, pcm: torch.Tensor) -> None:
        self._observe_voice(pcm)

    def expire_read_help(self, now: float) -> None:
        if self.pending_read_help is None:
            return
        origin, deadline = self.pending_read_help
        if self.spoken_turns.supersedes(origin) or now >= deadline:
            self.pending_read_help = None
            # The one-second wait bounds model latency. A slow browser can still
            # deliver this exact result until a new user turn, tool, or reply.
            if not self.spoken_turns.supersedes(origin) and self.reply is None:
                self.late_read_help = (origin, deadline + READ_HELP_GRACE)

    def accept_read_help(self, origin: int, now: float) -> bool:
        self.expire_read_help(now)
        if self.pending_read_help is not None:
            if self.pending_read_help[0] != origin:
                return False
            self.pending_read_help = None
            return True
        late = self.late_read_help
        if late is None or late[0] != origin:
            return False
        self.late_read_help = None
        return (now < late[1] and not self.spoken_turns.supersedes(origin)
                and self.reply is None and self.tool is None and not self.in_header
                and not self.inserts and not self.prefill_queue)

    def _bias_open(self, f: int) -> bool:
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

    @property
    def frames_ready(self) -> int:
        return 0 if self.encoder is None else len(self.encoder.frames)

    @property
    def backlog_frames(self) -> int:
        return self.frames_ready - self.f

    def wants_step(self) -> bool:
        """A tool call to write, or a frame whose audio is in (and no insert due before it)."""
        if not self.ready or self.closed or self.prefill_queue or (self.idle and self.idle.paused):
            return False
        if self.tool is not None:
            return True
        if self.pending_read_help is not None:
            return False
        if self.inserts and self.inserts[0][0] <= self.f:
            return False
        return self.f < self.frames_ready

    def due_insert(self) -> bool:
        return (not (self.idle and self.idle.paused) and self.tool is None and self.pending_read_help is None
                and bool(self.inserts) and self.inserts[0][0] <= self.f)

    # ---------------------------------------------------------------- one frame, around the batched step

    def frame_input(self) -> dict:
        f = self.f
        frame = self.encoder.frames[f]
        self.encoder.frames[f] = None           # each frame is read once
        token_in, consumed = self.prev, self.consumed
        if token_in == self.im_start:
            self.is_open = True
        closed = not (self.is_open or consumed) or (token_in == self.tok_pad and not consumed)
        if token_in == self.im_end or consumed:
            self.is_open = False
        bias_open = self._bias_open(f)
        start = self.start_pad_bias if self.replied or self.opening_pad_bias is None else self.opening_pad_bias
        listener = getattr(self.engine, 'native_listening', None)
        if self.native_resume_pending and listener is not None:
            start = listener.resume_pad_bias
        bias = float(start) if start and bias_open and not self.is_open and not self.in_header else 0.0
        if self.replay_barge_in:
            self.recent_users.append((f, frame, closed))
        self._closed_in = closed
        return {'row': self.row, 'token': token_in, 'yield_in': consumed, 'user': frame, 'closed': closed,
                'bias': bias}

    def frame_output(self, token: int, alt: int, margin: float, yprob: float,
                     step_seconds: float, listening: Optional[dict] = None) -> list[dict]:
        f, consumed = self.f, self.consumed
        events: list[dict] = []
        forced_word = bool(self.forced_speech) and not consumed
        if forced_word:
            token = self.forced_speech.popleft()
        force_start = token == self.tok_pad and not forced_word and self._force_reply(f)
        if force_start:
            token = self.im_start
        if self.trace is not None:
            self.trace.append({'forced': force_start, 'f': f, 't': round(time.time(), 3), 'tok': token, 'p_yield': round(yprob, 4),
                               'pad_margin': round(margin, 3), 'alt': alt, 'closed': bool(self._closed_in),
                               'consumed': bool(consumed), 'inserted': 0})
            if listening is not None:
                self.trace[-1]['native_listening'] = dict(listening)
        if consumed:
            token = self.tok_pad
        reply = self.reply
        speaking = (reply is not None and not reply.get('playback_drained') and reply['rid'] not in self.yielded_rids
                    and (self.talker is not None or not reply['text_finished']))
        voice = self._user_run(f) if self.min_user_speech_frames > 0 else 0
        fires, score = advance_yield(self, yprob, speaking=speaking, consumed=consumed, user_run=voice)
        keep = 1.0 - score
        source = 'model_yield'
        if listening is not None:
            # The independent lane owns both detection and state promotion. A competing speaking-head
            # yield would discard this lane before it has retained the complete new question.
            fires, keep = listening['fires'], 1.0 - listening['score']
            if fires:
                token = self.tok_pad
        if listening is None and self._talked_over(f, speaking and not consumed) and not fires:
            fires, source = True, 'user_talk_over'
        playback_only = fires and self._playback_only()
        if fires and (forced_word or self.playback_feedback):
            # Honor the interruption before opening a new reply on the same frame.
            token = self.tok_pad
        if token == self.tool_open and reply is not None and not reply['ids']:
            self._tell('next_patch', reply['rid'], f + 1 + self.speech_delay)
        if reply is not None and not reply['text_finished'] and token not in (self.tok_pad, self.tool_open):
            if token == self.im_end:
                reply['text_finished'] = True
                self._tell('finished', reply['rid'])
            else:
                reply['ids'].append(token)
                self._tell('token', reply['rid'], token)
                text = mimo_decode(self.model, reply['ids'])
                if len(text) > reply['sent_chars'] and not text.endswith('�'):
                    events.append({'type': 'reply.text', 'frame': f, 'delta': text[reply['sent_chars']:]})
                    reply['sent_chars'] = len(text)
        if self.header_tail and token == self.im_start and not consumed:
            # One-frame header: the rest is fixed text, written between frames (open, no user audio) like a tool call.
            self.tool = {'forced': [self.im_start] + self.header_tail[:-1]}
            if self.decision_with_word:
                self.tool.update(first_word=True, f=f)
            token, self.is_open, self.in_header = self.header_tail[-1], True, True
        if token == self.im_start:
            self.in_header = True
        elif self.in_header and token == self.header_last and not self.decision_with_word:
            self.in_header = False
            events += self._finish_reply('next_reply')
            self.late_read_help = None
            self.rid += 1
            self._mark_answered()
            self.replied = True
            self.native_resume_pending = False
            self.reply = reply = {'rid': self.rid, 'start_f': self.f, 'ids': [], 'text_finished': False, 'sent_chars': 0}
            self._tell('start', self.rid, f)
            self._tell('next_patch', self.rid, f + 1 + self.speech_delay)
            events.append({'type': 'reply.started', 'frame': f})
        if fires:
            self.replay = None if playback_only else self._barge_frames(f, reply) or None
            self.forced_speech.clear()
            event = {'type': 'yield', 'frame': f, 'prob': 1.0 - keep, 'source': source}
            if listening is not None and listening['fires']:
                self.native_resume_pending = True
                event.update(readout='native_listening', threshold=listening['threshold'],
                             window=listening['window'])
            self.engine.log(f'[yield] session {self.sid} frame {f} source {source} model_prob {1.0 - keep:.4f}')
            if listening is not None and listening['fires']:
                self.engine.log(f'[native listening] session {self.sid} frame {f} '
                                f'score {listening["score"]:.6f} threshold {listening["threshold"]}')
            self.yielded_rids.add(reply['rid'])   # its audio still in flight is dropped (the client flushed)
            events += self._interrupt_playback(event)
        if self.reply is not None:
            self._tell('frame', f, time.time())
        events += self.talker_events()
        if token == self.tool_open and not consumed:
            self.tool = {'call': [token], 'last': token, 'f': f, 'fires': fires}
        else:
            self.prev = pad_after_yield(token, fires, self.tok_pad)
            self.consumed = fires and not playback_only
        ready_at = self.frame_ready_at[f] if f < len(self.frame_ready_at) else None
        if ready_at is not None:
            self.lags.append(time.time() - ready_at)
        self.frame_seconds.append(step_seconds)
        self.f += 1
        return events

    def tool_input(self) -> dict:
        forced = self.tool.get('forced')
        row = {'row': self.row, 'token': forced[0] if forced else self.tool['last'], 'yield_in': False, 'user': None,
               'closed': False, 'bias': float('-inf') if self.tool.get('word_step') else 0.0}
        if hasattr(getattr(self.model, 'thinker', None), 'preview_writer'):
            if 'call' in self.tool:
                row['tool_payload'] = True
            else:
                row['header_step'] = 'word' if self.tool.get('word_step') else 'forced'
        return row

    def tool_output(self, token: int) -> list[dict]:
        tool = self.tool
        if tool.get('word_step'):
            if self.forced_speech:
                token = self.forced_speech.popleft()
            self.tool = None
            self.in_header = False
            if token == self.tool_open and getattr(self.model, 'call_after_reply', False):
                # Speak first: a call alone in its message, after a reply's words. The reply keeps speaking.
                self.tool = {'call': [token], 'last': token, 'f': tool['f'], 'fires': False, 'tool_only': True}
                self.prev, self.consumed = token, False
                self._tell('frame', tool['f'], time.time())
                return self.talker_events()
            events = self._finish_reply('next_reply')
            self.late_read_help = None
            self.rid += 1
            self._mark_answered()
            self.replied = True
            self.native_resume_pending = False
            f = tool['f']
            self.reply = reply = {'rid': self.rid, 'start_f': f, 'ids': [], 'text_finished': False, 'sent_chars': 0}
            self._tell('start', self.rid, f - 1)
            self._tell('next_patch', self.rid, f + (1 if token == self.tool_open else 0) + self.speech_delay)
            events.append({'type': 'reply.started', 'frame': f})
            if token == self.im_end:
                reply['text_finished'] = True
                self._tell('finished', self.rid)
            elif token == self.tool_open:
                self.tool = {'call': [token], 'last': token, 'f': f, 'fires': False}
            else:
                reply['ids'].append(token)
                self._tell('token', self.rid, token)
                text = mimo_decode(self.model, reply['ids'])
                if text and not text.endswith('�'):
                    events.append({'type': 'reply.text', 'frame': f, 'delta': text})
                    reply['sent_chars'] = len(text)
            self.prev, self.consumed = token, False
            self._tell('frame', f, time.time())
            return events + self.talker_events()
        if 'forced' in tool:                 # the Thinker's output under a forced token is not used
            tool['forced'].pop(0)
            if not tool['forced']:
                if tool.get('first_word'):
                    tool.pop('forced')
                    tool.update(word_step=True, last=self.header_tail[-1])
                else:
                    self.tool = None
            return []
        if token in (self.tok_pad, self.im_start, self.im_end, self.tool_open):
            return self._reject_tool_call('control_boundary', token)
        tool['call'].append(token)
        tool['last'] = token
        if len(tool['call']) == 2:
            # No frames until the call is written (a long delegate takes seconds): the talker says the reply's
            # words on by wall time, and its audio goes out as each token is written.
            self._tell('tool_wait', time.time())
        if token != self.tool_close and len(tool['call']) < self.max_tool_tokens:
            return self.talker_events()
        if token != self.tool_close:
            return self._reject_tool_call('token_limit')
        self.late_read_help = None
        text = mimo_decode(self.model, tool['call'], keep_special=True)
        try:
            parsed = checked_session_call(text, self.layout, getattr(self, 'system_tools', False))
        except InvalidGeneratedToolCall as error:
            return self._reject_tool_call(error.reason)
        self.tool = None
        events = [] if parsed is None else [{'type': 'tool_call', 'frame': tool['f'], 'text': text, **parsed}]
        if self.inline_read_help and parsed and parsed['name'] == 'read_help' and not tool['fires']:
            self.pending_read_help = (tool['f'], time.monotonic() + READ_HELP_TIMEOUT)
            # Finish the call in KV before prefilling its result. Forced slots do not advance microphone time
            # or sample a reply token while the result is in flight.
            self.tool = {'forced': [self.tool_close, self.im_end]}
            self.prev, self.consumed, self.is_open, self.in_header = self.tok_pad, False, False, False
            return events
        if tool.get('tool_only'):
            # The message ends with <|im_end|> written after the call (training's last out slot): the call's close
            # goes in as a zero-time step, and <|im_end|> is the next frame's input.
            self.tool = {'forced': [self.tool_close]}
            self.prev, self.consumed = self.im_end, False
            return events
        if self.reply is not None and not self.reply['ids']:
            self._tell('next_patch', self.reply['rid'], tool['f'] + 1 + self.speech_delay)
        self.prev = pad_after_yield(token, tool['fires'], self.tok_pad)
        self.consumed = tool['fires']
        return events

    def _reject_tool_call(self, reason: str, boundary: Optional[int] = None) -> list[dict]:
        tool, self.tool = self.tool, None
        warning = tool_rejection_message(self, tool['f'], reason, len(tool['call']), boundary)
        self.engine.log(f'[engine] WARNING session {self.sid} {warning}')
        # The sampled boundary/closing token has not entered KV yet. Close the partial assistant turn
        # before a normal tool response, without dispatching the malformed call or spending audio frames.
        recovery = tool_recovery_ids(self.layout, self.tool_close, self.im_end)
        chunk = self.engine.prefill_chunk
        for i in range(0, len(recovery), chunk):
            self.prefill_queue.append((recovery[i:i + chunk], 'tool_recovery', False))
        self.replay = None
        self.recent_users.clear()
        self.prev, self.consumed, self.is_open, self.in_header = self.tok_pad, False, False, False
        self.recent = []
        self.engine.rejected_tool_calls += 1
        return self._finish_reply('tool_rejected') + [
            {'type': 'tool_call.rejected', 'frame': tool['f'], 'reason': reason, 'tokens': len(tool['call'])}]

    # ---------------------------------------------------------------- talker

    def _tell(self, *message) -> None:
        if self.talker is not None:
            if message[0] == 'start':
                _, rid, frame = message
                # A long interval starts a fresh playback comparison and bounds the microphone history scan.
                if (self.last_reply_start is None or frame - self.last_reply_start > 375  # 30 s at 80 ms/frame
                        or self._user_spoke_since(self.last_reply_start, end_f=frame)):
                    self.playback_turn = rid
                self.last_reply_start = frame
                message = (*message, self.playback_turn)
            elif message[0] == 'finished' and self.playback_feedback:
                message = (*message, True)
            self.talker.send(message)

    def _finish_reply(self, reason: str) -> list[dict]:
        reply, self.reply = self.reply, None
        if reply is None:
            return []
        if 'playback_deadline' in reply:
            reason = self._close_playback(reply, reason)
        elif reason == 'next_reply' and self.reply_overlap == 'queue' and reply['ids'] \
                and reply['rid'] not in self.yielded_rids and not self._user_spoke_since(reply.get('start_f', self.f)):
            # Not cut: the talker says the rest of its text, then the new reply (engine.LiveDuplexSession does the same).
            self._tell('finished', reply['rid'])
            self.draining.add(reply['rid'])
        elif reason != 'eos':
            self._tell('end', reply['rid'])
        if reason == 'session_end':
            self._stop_draining('end')
        return [{'type': 'reply.done', 'frame': self.f, 'reason': reason, 'text': mimo_decode(self.model, reply['ids'])}]

    def _stop_draining(self, kind: str) -> None:
        """Replies still finishing their speech stop now (``yield`` or ``end``); their audio on its way is dropped."""
        for rid in sorted(self.draining):
            self._tell(kind, rid)
            self.yielded_rids.add(rid)
        self.draining.clear()

    def talker_events(self) -> list[dict]:
        if self.talker is None:
            return []
        events = []
        for item in self.talker.poll():
            if item[0] in ('greeting', 'greeting_error'):
                events.append({'type': '_' + item[0], 'result': item[1]})
                continue
            current = self.reply is not None and item[1] == self.reply['rid']
            if current and getattr(self, 'playback_feedback', False) and self._playback_event(item, events):
                continue
            audible = current or item[1] in self.draining
            if item[0] == 'audio' and audible and item[1] not in self.yielded_rids:
                if self.playback_edits and self.last_audio_rid != item[1]:
                    self.last_audio_rid = item[1]
                    events.append({'type': 'audio.segment', 'id': str(item[1])})
                events.append({'type': 'audio', 'frame': item[2], 'pcm48k': item[3]})
            elif item[0] == 'retract' and self.playback_edits and audible and item[1] == self.last_audio_rid:
                events.append({'type': 'audio.retract', 'id': str(item[1])})
            elif item[0] == 'done':
                self.draining.discard(item[1])
                if current:
                    done = self._finish_reply('yield' if self.reply.get('yield_sent') else item[2])
                    if len(item) > 3 and item[3] == 'repeat':
                        done[0]['audio_suppressed'] = 'repeat'
                    events += done
        return events

    def close_events(self) -> list[dict]:
        return self.talker_events() + self._finish_reply('session_end')


class Engine:
    """The model, the batched Thinker / encoder, the talker pool, and the scheduler thread."""

    def __init__(self, model, layout, *, max_sessions: int = 32, max_slots: int = 16384, talker=None,
                 coalesce_ms: float = 12.0, prefill_chunk: int = 256, cuda_graph: bool = True,
                 len_buckets=None, log: Callable[[str], None] = print, decode_defaults: Optional[dict] = None,
                 max_backlog_frames: int = 125, header_tail: Optional[list[int]] = None,
                 decision_with_word: bool = False, speech_delay: int = dx.SPEECH_DELAY_FRAMES,
                 native_listening_threshold: Optional[float] = None,
                 native_resume_pad_bias: float = -3.5, native_settling_frames: int = 4,
                 encoder_cuda_graph: bool = True, idle_pause: bool = False,
                 reply_overlap: str = DEFAULT_REPLY_OVERLAP):
        """``header_tail``: for checkpoints trained with ``header_frames: 1``, the reply header after
        ``<|im_start|>`` (``layout.header_ids[1:]``), written between frames; None writes it one frame per token."""
        if getattr(model, 'interleave', None):
            raise ValueError('6T12A requires amphionlive1.server; the legacy batched scheduler is incompatible')
        self.model, self.layout = model, layout
        self.idle_pause = idle_pause
        self.header_tail = list(header_tail) if header_tail else None
        self.decision_with_word, self.speech_delay = decision_with_word, int(speech_delay)
        self.idle_task = None     # (fn, future): run on the engine thread once no session is open (hot_swap)
        self.draining = False     # before a restart: open calls go on, no new one (a standby takes them)
        self.device = model._causal().get_input_embeddings().weight.device
        self.max_sessions = int(max_sessions)
        thinker_class = BatchedThinker
        if hasattr(model.thinker, 'preview_writer'):
            from amphionlive1.preview_thinker import PreviewThinker

            thinker_class = PreviewThinker
        self.thinker = thinker_class(model, max_rows=self.max_sessions, max_len=max_slots, len_buckets=len_buckets,
                                     cuda_graph=cuda_graph)
        self.native_listening = None
        if native_listening_threshold is not None:
            from amphionlive1.native_listening import NativeListening
            # Promoting a listening snapshot must also restore a preview's reply writer.
            listening_thinker = thinker_class(model, max_rows=self.max_sessions, max_len=max_slots,
                                              len_buckets=len_buckets, cuda_graph=cuda_graph)
            self.native_listening = NativeListening(listening_thinker, threshold=native_listening_threshold,
                                                    resume_pad_bias=native_resume_pad_bias,
                                                    settling_frames=native_settling_frames)
        self.encoder = BatchedEncoder(model.thinker.encoder, max_rows=self.max_sessions, device=self.device,
                                      cuda_graph=cuda_graph and encoder_cuda_graph)
        self.talker = talker
        self.reply_overlap = reply_overlap    # sessions read it: queue a reply behind one still speaking
        self.coalesce = coalesce_ms / 1000.0
        self.prefill_chunk = int(prefill_chunk)
        self.log = log
        self.decode_defaults = decode_defaults or {}
        self.max_backlog = int(max_backlog_frames)
        self.pause_backlog = 3          # frames behind before the talker threads are held back
        self.shed = 0
        self.inbox: queue.SimpleQueue = queue.SimpleQueue()
        self.sessions: dict[int, BatchedSession] = {}
        self.rows: list[BatchedSession] = []           # rows[r] holds row r
        self.waiting: list[BatchedSession] = []        # admitted, waiting for a row (never: rows = max_sessions)
        self.snapshots: collections.OrderedDict = collections.OrderedDict()   # prompt ids -> row snapshot
        self.next_sid = 1
        self.lock = threading.Lock()
        self.step_seconds: collections.deque = collections.deque(maxlen=2000)
        self.step_rows: collections.deque = collections.deque(maxlen=2000)
        self.tick_late: collections.deque = collections.deque(maxlen=2000)
        self.host_seconds: collections.deque = collections.deque(maxlen=2000)
        self.encoder_seconds: collections.deque = collections.deque(maxlen=2000)
        self.loop_seconds: collections.deque = collections.deque(maxlen=2000)
        self.lags: collections.deque = collections.deque(maxlen=20000)
        self.refused = 0
        self.closed_with_error = 0
        self.rejected_tool_calls = 0
        self.thread: Optional[threading.Thread] = None
        self.running = False
        self.long = None      # long_session.BatchedLongSessions: user captions and continuation past the cache

    # ---------------------------------------------------------------- setup

    @torch.no_grad()
    def warm_up(self, prompts=(('qa', ()), ('delegation', ())), capture: bool = True) -> None:
        """Cache the shared prompts, capture every graph bucket, run every path once."""
        t = time.time()
        for mode, memories in prompts:
            system = self.layout.system_text(mode, memories)
            self._snapshot_for(self.layout.system_ids(system, tools=mode == 'delegation'))
        if capture and self.thinker.cuda_graph:
            n = self.thinker.capture_all()
            self.log(f'[engine] captured {n} Thinker graphs')
            if self.native_listening is not None:
                n = self.native_listening.thinker.capture_all()
                self.log(f'[engine] captured {n} native listening graphs')
        # Encoder: a first chunk and the graphed chunk at each row bucket.
        encs = [PooledUserEncoder(self.encoder, user_lag=self.model.user_lag) for _ in range(self.max_sessions)]
        for e in encs:
            e.push(torch.zeros(16000))
        self.encoder.run(encs)
        for b in self.encoder.row_buckets:
            for e in encs[:b]:
                e.push(torch.zeros(2560))
            self.encoder.run(encs[:b])
        for e in encs:
            e.close()
        # A long insert's chunked prefill, then reset.
        r = 0
        self.thinker.reset_row(r)
        self.thinker.restore(r, next(iter(self.snapshots.values())))
        ids = self.layout.message_ids('user', '[USER TEXT #1]\n' + 'Write a function that sorts a list. ' * 60)
        for i in range(0, len(ids), self.prefill_chunk):
            self._prefill_ids(r, ids[i:i + self.prefill_chunk])
        self.thinker.reset_row(r)
        torch.cuda.synchronize()
        self.log(f'[engine] warm-up {time.time() - t:.0f} s')

    @torch.no_grad()
    def _prefill_ids(self, r: int, ids: list[int], first: bool = False) -> None:
        if self.native_listening is not None:
            self.native_listening.invalidate(r)
        embed = self.model._causal().get_input_embeddings()
        with torch.autocast(self.device.type, dtype=CUDA_DTYPE, enabled=self.device.type == 'cuda'):
            e = embed(torch.tensor(ids, device=self.device))[None]
            self.thinker.prefill(r, e, first=first)

    def _snapshot_for(self, ids: list[int]) -> dict:
        """The cached row state after ``ids`` (computed now on a scratch row if missing)."""
        key = hashlib.sha256(str(ids).encode()).hexdigest()
        snap = self.snapshots.get(key)
        if snap is None:
            r = len(self.rows)            # a free row (the caller holds no other)
            self.thinker.reset_row(r)
            self._prefill_ids(r, ids, first=True)
            snap = self.thinker.snapshot(r)
            snap['ids'] = list(ids)
            self.thinker.reset_row(r)
            self.snapshots[key] = snap
            while len(self.snapshots) > 8:
                self.snapshots.popitem(last=False)
        self.snapshots.move_to_end(key)
        return snap

    def _best_prefix(self, ids: list[int]):
        best = None
        for snap in self.snapshots.values():
            n = snap['pos']
            if n <= len(ids) and snap['ids'] == ids[:n] and (best is None or n > best['pos']):
                best = snap
        return best

    # ---------------------------------------------------------------- connection side (any thread)

    def open(self, emit, *, mode: str, memories=(), voice=None, decode: Optional[dict] = None,
             qa_system: Optional[str] = None, session_tools=None, account_instructions: str = '',
             talker_tags: bool = False, system_text: Optional[str] = None,
             inline_read_help: bool = False) -> Optional[int]:
        """A new session, or None when full. ``emit(events)`` is called from the engine thread."""
        with self.lock:
            if len(self.sessions) >= self.max_sessions or self.idle_task is not None or self.draining:
                self.refused += 1
                return None
            sid = self.next_sid
            self.next_sid += 1
            d = dict(self.decode_defaults, **(decode or {}))
            s = BatchedSession(self, sid, mode=mode, memories=memories, voice=voice, emit=emit,
                               yield_threshold=d.get('yield_threshold', 0.25), eos_threshold=d.get('eos_threshold', 0.8),
                               start_pad_bias=d.get('start_pad_bias', 0.0),
                               bias_window=None if d.get('bias_window') is None else tuple(d['bias_window']),
                               yield_window=d.get('yield_window', 1),
                               opening_pad_bias=d.get('opening_pad_bias'), qa_system=qa_system, session_tools=session_tools,
                               system_text=system_text, replay_barge_in=d.get('replay_barge_in', True),
                               force_reply_after=d.get('force_reply_after', 0),
                               force_result_after=d.get('force_result_after', 0), force_yield_after=d.get('force_yield_after', 0),
                               min_user_speech_frames=d.get('min_user_speech_frames') or 0,
                               account_instructions=account_instructions,
                               yield_speech_grace_frames=d.get('yield_speech_grace_frames', 0))
            s.memories = [] if getattr(self.layout, 'memory_disabled', False) else list(memories)
            s.talker_tags = talker_tags
            s.inline_read_help = inline_read_help
            self.sessions[sid] = s
        self.inbox.put(('open', sid))
        return sid

    def when_idle(self, fn) -> concurrent.futures.Future:
        """Runs ``fn()`` on the engine thread once every open session has closed, admitting none meanwhile."""
        future = concurrent.futures.Future()
        with self.lock:
            if self.idle_task is not None:
                raise RuntimeError('another task is already waiting for the engine to be idle')
            self.idle_task = (fn, future)
        self.inbox.put(('wake',))
        return future

    def refresh_prompts(self) -> None:
        """Drops the prompt caches (made with the weights before a swap) and rebuilds the shared ones."""
        self.snapshots.clear()
        for mode in ('qa', 'delegation'):
            system = self.layout.system_text(mode, ())
            self._snapshot_for(self.layout.system_ids(system, tools=mode == 'delegation'))

    def audio(self, sid: int, pcm: torch.Tensor) -> None:
        self.inbox.put(('audio', sid, pcm, time.time()))

    def ack_playback(self, sid: int, marker: str) -> None:
        self.inbox.put(('playback.drained', sid, marker))

    def insert(self, sid: int, role: str, text: str, spoken: Optional[str] = None,
               tool_call_frame: Optional[int] = None, respond: bool = False,
               progress_cancelled: Optional[threading.Event] = None, *,
               inline_read_help: bool = False) -> None:
        kind = 'read_help_result' if inline_read_help else 'insert'
        self.inbox.put((kind, sid, role, text, spoken, tool_call_frame, respond, progress_cancelled))

    def update(self, sid: int, tools=None, voice: Optional[tuple[str, str]] = None) -> None:
        """session.update, checked by the server: ``tools`` a ``layout.SessionTools`` (the call's own tools from
        now on), ``voice`` (reference recording, label for session.updated); either may be None (unchanged)."""
        self.inbox.put(('update', sid, tools, voice))

    def close(self, sid: int) -> None:
        self.inbox.put(('close', sid))

    # ---------------------------------------------------------------- engine thread

    def start(self) -> None:
        self.running = True
        self.thread = threading.Thread(target=self._loop, name='engine', daemon=True)
        self.thread.start()

    def stop(self) -> None:
        self.running = False
        self.inbox.put(('wake',))
        if self.thread is not None:
            self.thread.join(timeout=10)

    def _loop(self) -> None:
        torch.set_grad_enabled(False)
        if self.device.type == 'cuda':
            # The highest-priority stream: talker threads in this process (low priority) get what the engine leaves.
            hi = torch.cuda.Stream(self.device, priority=torch.cuda.Stream.priority_range()[1])
            with torch.cuda.stream(hi):
                return self._run_loop()
        return self._run_loop()

    def _run_loop(self) -> None:
        last_stats = time.time()
        next_due = None
        while self.running:
            t0 = time.perf_counter()
            # 1. inputs; block only when nothing could run
            timeout = 0.0 if self._has_work() else 0.05
            if next_due is not None:
                timeout = min(timeout, max(0.0, next_due - time.time()))
            self._drain(timeout)
            if self.idle_task is not None and not self.sessions:
                self._run_idle_task()
                continue
            # 2. encoder
            live = [s for s in self.rows if s is not None and not s.closed]
            te = time.perf_counter()
            try:
                if self.encoder.run([s.encoder for s in live if s.encoder is not None]):
                    if self.device.type == 'cuda':
                        torch.cuda.current_stream(self.device).synchronize()   # not the talkers' stream
                    self.encoder_seconds.append(time.perf_counter() - te)
            except Exception as error:
                traceback.print_exc()
                for s in live:
                    self._fail(s, error)
                continue
            for s in live:
                self._stamp_frames(s)
                s.expire_read_help(time.monotonic())
                if s.playback_feedback:
                    self._emit(s, s.release_playback())
            # Back-pressure: talker threads wait between their cycles while any session is behind.
            if self.talker is not None and getattr(self.talker, 'thread', False):
                self.talker.pause(any(s.ready and s.tool is None and s.pending_read_help is None
                                      and s.backlog_frames > self.pause_backlog
                                      for s in live))
            if self.long is not None:
                self.long.after_encode(live)
            # Overload: when the GPU cannot keep up every session's backlog grows without bound. Shed the session
            # furthest behind (outside a tool call, whose frames wait by design) so the others can recover.
            if self.max_backlog > 0:
                worst = overloaded_session(live, self.max_backlog)
                if worst is not None:
                    self.shed += 1
                    self._fail(worst, SessionClosed(f'server overloaded ({worst.backlog_frames} frames behind)'))
            # 3. one prefill chunk (a session given new tools or at its cache limit is first switched to a continued
            # state); a new voice goes in between replies
            if self.long is not None:
                self.long.maybe_update(live)
                self.long.maybe_continue(live)
            self._apply_voices(live)
            self._prefill_one()
            # 4. a step
            ready = [s for s in self.rows if s is not None and s.wants_step()]
            next_due = None
            if ready:
                now = time.time()
                waiting = [s for s in self.rows if s is not None and s.ready and not s.closed and s not in ready
                           and not (s.idle and s.idle.paused) and s.tool is None and not s.prefill_queue]
                oldest = min((s.frame_ready_at[s.f] for s in ready if s.tool is None and s.f < len(s.frame_ready_at)),
                             default=now)
                if any(s.tool is not None for s in ready) or not waiting or now - oldest >= self.coalesce:
                    self.tick_late.append(max(0.0, now - oldest - self.coalesce))
                    self._step(ready)
                else:
                    next_due = oldest + self.coalesce
            # 5. talker output for sessions that did not step
            if self.talker is not None:
                self.talker.collect()
                for s in self.rows:
                    if s is not None and s.ready and not s.closed and self.talker.has_output(s.sid):
                        self._emit(s, s.talker_events())
            self.loop_seconds.append(time.perf_counter() - t0)
            if time.time() - last_stats >= 2.0:
                self._stats()
                last_stats = time.time()

    def _run_idle_task(self) -> None:
        fn, future = self.idle_task
        try:
            future.set_result(fn())
        except Exception as error:
            traceback.print_exc()
            future.set_exception(error)
        finally:
            with self.lock:
                self.idle_task = None

    def _has_work(self) -> bool:
        return any(s is not None and (s.wants_step() or s.prefill_queue or s.due_insert()) for s in self.rows)

    def _drain(self, timeout: float) -> None:
        items = []
        try:
            items.append(self.inbox.get(timeout=timeout) if timeout > 0 else self.inbox.get_nowait())
        except queue.Empty:
            return
        while True:
            try:
                items.append(self.inbox.get_nowait())
            except queue.Empty:
                break
        audio: dict[int, list] = {}
        for item in items:
            kind = item[0]
            if kind == 'wake':
                continue
            s = self.sessions.get(item[1])
            if s is None:
                continue
            try:
                if kind == 'open':
                    self._admit(s)
                elif kind == 'playback.drained':
                    if s.ack_playback(item[2]):
                        self._emit(s, s.release_playback())
                elif kind == 'audio':
                    if s.encoder is None or s.closed:
                        continue
                    pcm = item[2]
                    if s.idle:
                        pcm = s.idle.admit(pcm, listening(s) and not s.encoder.chunk_ready)
                    if not pcm.numel():
                        continue
                    s.observe_voice(pcm)
                    s.encoder.push(pcm)
                    if s.caption_encoder is not None:
                        s.caption_encoder.push(pcm)
                    s.last_audio_at = item[3]
                elif kind in ('insert', 'read_help_result'):
                    inline = kind == 'read_help_result'
                    origin = item[5]
                    progress_cancelled = item[7]
                    if progress_cancelled is not None and progress_cancelled.is_set():
                        self._emit(s, [deferred_result(origin, s.f, 'agent_progress_superseded')])
                        continue
                    if inline:
                        if not s.accept_read_help(origin, time.monotonic()):
                            reason = 'new_user_turn' if s.spoken_turns.supersedes(origin) else 'no_pending_call'
                            self._emit(s, [deferred_result(origin, s.f, reason)])
                            continue
                    else:
                        s.late_read_help = None
                    if item[2] == 'user':
                        s.pending_read_help = None
                        if s.inserts and s.inserts[0][-1]:
                            old = s.inserts.popleft()
                            self._emit(s, [deferred_result(old[6], s.f)])
                    if s.idle:
                        s.idle.inserted()
                    # After the frames whose audio came before it (as the single-session loop runs them first).
                    if not inline and s.encoder is not None and not (s.idle and s.idle.paused):
                        self.encoder.run([s.encoder])
                        self._stamp_frames(s)
                    ids = self.layout.message_ids(item[2], item[3])
                    speech = None
                    if len(item) > 4 and item[4] is not None:
                        speech = self.layout.ids(item[4])
                        controls = {s.im_start, s.im_end, s.tool_open, s.tool_close, s.tok_pad}
                        if any(token in controls for token in speech):
                            raise ValueError('spoken result contains protocol control tokens')
                    final_result = item[2] == 'tool' and item[3].startswith(('result done', 'result failed'))
                    insert = (s.f if inline else s.frames_ready, ids, speech, final_result, item[2], item[3],
                              origin, item[6], progress_cancelled, inline)
                    if inline:
                        # Read the lookup before consuming the audio queued while the browser answered.
                        s.inserts.appendleft(insert)
                    else:
                        s.inserts.append(insert)
                    if origin is None:
                        self._emit(s, [{'type': 'input.read', 'role': item[2], 'frame': s.f}])
                elif kind == 'update':
                    s.late_read_help = None
                    _, _, tools, voice = item
                    if tools is not None and self.long is None:
                        # The prompt is rebuilt by long_session's switch; batched_server always sets engine.long.
                        self._emit(s, [{'type': 'error', 'code': 'session_update_invalid',
                                        'message': 'this server cannot change tools during a call'}])
                    elif tools is not None:
                        s.pending_tools = (tools, s.f)
                    if voice is not None:
                        s.pending_voice = voice
                elif kind == 'close':
                    self._remove(s, s.close_events())
            except Exception as error:
                traceback.print_exc()
                self._fail(s, error)

    def _stamp_frames(self, s: BatchedSession) -> None:
        while len(s.frame_ready_at) < s.frames_ready:
            s.frame_ready_at.append(s.last_audio_at or time.time())

    def _admit(self, s: BatchedSession) -> None:
        r = len(self.rows)
        if r >= self.max_sessions:
            raise RuntimeError('no free row')
        self.rows.append(s)
        s.row = r
        self.thinker.reset_row(r)
        snap = self._best_prefix(s.system_ids)
        if snap is not None:
            self.thinker.restore(r, snap)
            rest = s.system_ids[snap['pos']:]
        else:
            rest = s.system_ids
        for i in range(0, len(rest), self.prefill_chunk):
            s.prefill_queue.append((rest[i:i + self.prefill_chunk], 'prompt', i == 0 and snap is None))
        s.encoder = PooledUserEncoder(self.encoder, user_lag=self.model.user_lag)
        if self.long is not None:
            self.long.attach(s, getattr(s, 'memories', ()))
        if self.idle_pause:
            def wake():
                s.encoder.reset_acoustic_cache()
                if s.caption_encoder is not None:
                    s.caption_encoder.reset_acoustic_cache()
                if self.long is not None and self.long.transcriber is not None:
                    self._emit(s, self.long.transcriber.restart_utterance(s.long.stream))

            s.idle = PostReplyIdle(on_wake=wake)
        if self.talker is not None:
            s.talker = self.talker.open(s.sid, s.voice, tags=getattr(s, 'talker_tags', False))
        if not s.prefill_queue:
            self._ready(s)

    def _ready(self, s: BatchedSession) -> None:
        s.ready = True
        s.emit([{'type': '_ready', 'prompt_tokens': len(s.system_ids)}])

    def _apply_voices(self, sessions) -> None:
        """A session.update's voice, between replies: the session's Talker is reopened on the new reference (a new
        worker: its speaker conditioning is fixed per worker). Nothing is being said or drained then, so no audio is
        cut; the Thinker, the frame clock and the reply numbering go on, and the next reply is in the new voice."""
        for s in sessions:
            if s.pending_voice is None or not s.ready or s.closed or s.reply is not None or s.draining:
                continue
            path, label = s.pending_voice
            s.pending_voice = None
            if self.talker is not None:
                self.talker.close(s.sid)
                s.talker = self.talker.open(s.sid, path, tags=getattr(s, 'talker_tags', False))
            s.voice = path
            self._emit(s, [{'type': 'session.updated', 'voice': label, 'frame': s.f}])

    def _prefill_one(self) -> None:
        """At most ``prefill_chunk`` slots of one session's prompt or insert, round robin over the sessions."""
        pending = [s for s in self.rows if s is not None and not s.closed and (s.prefill_queue or s.due_insert())]
        if not pending:
            return
        self._prefill_rr = (getattr(self, '_prefill_rr', -1) + 1) % len(pending)
        s = pending[self._prefill_rr]
        if not s.prefill_queue:
            at, ids, speech, final_result, role, text, origin, respond, progress_cancelled, _inline = s.inserts.popleft()
            if progress_cancelled is not None and progress_cancelled.is_set():
                self._emit(s, [deferred_result(origin, s.f, 'agent_progress_superseded')])
                return
            if origin is not None:
                if s.spoken_turns.supersedes(origin):
                    self._emit(s, [deferred_result(origin, s.f)])
                    return
                self._emit(s, [{'type': 'input.read', 'role': role, 'frame': s.f, 'tool_call_frame': origin}])
            if role == 'user':
                s.last_reply_start = None
                if respond:
                    s.typed_reply_pending = True
            if self.long is not None:
                self.long.on_insert(s, role, text, at)
            s.native_resume_pending = False
            if final_result and s.result_frames:
                s.result_wait = 0
            s.speech_after_prefill = speech
            for i in range(0, len(ids), self.prefill_chunk):
                s.prefill_queue.append((ids[i:i + self.prefill_chunk], 'insert', False))
        ids, kind, first = s.prefill_queue.popleft()
        try:
            if self.thinker.pos[s.row] + len(ids) >= self.thinker.max_len - 1:
                raise SessionClosed(f'session reached the {self.thinker.max_len - 1}-slot Thinker cache')
            self._prefill_ids(s.row, ids, first=first)
        except Exception as error:
            if not isinstance(error, SessionClosed):
                traceback.print_exc()
            self._fail(s, error)
            return
        if not s.prefill_queue and s.speech_after_prefill is not None:
            header = [] if self.header_tail else self.layout.header_ids[1:]
            s.forced_speech = collections.deque([s.im_start] + header + s.speech_after_prefill + [s.im_end])
            s.speech_after_prefill = None
        if kind == 'prompt' and not s.prefill_queue:
            snap = self.thinker.snapshot(s.row)      # the next session with this prompt starts from it
            snap['ids'] = list(s.system_ids)
            self.snapshots[hashlib.sha256(str(s.system_ids).encode()).hexdigest()] = snap
            while len(self.snapshots) > 8:
                self.snapshots.popitem(last=False)
            self._ready(s)

    def _step(self, ready: list[BatchedSession]) -> None:
        h0 = time.perf_counter()
        rows, kinds = [], []
        for s in ready:
            try:
                if self.thinker.pos[s.row] >= self.thinker.max_len - 2:
                    raise SessionClosed(f'session reached the {self.thinker.max_len - 1}-slot Thinker cache')
                if s.tool is not None:
                    rows.append(s.tool_input())
                    kinds.append((s, 'tool'))
                else:
                    rows.append(s.frame_input())
                    kinds.append((s, 'frame'))
            except Exception as error:
                if not isinstance(error, SessionClosed):
                    traceback.print_exc()
                self._fail(s, error)
        if not rows:
            return
        n_rows = len(self.rows)
        t = time.perf_counter()
        listening_rows = (self.native_listening.prepare(self.thinker, rows, kinds)
                          if self.native_listening is not None else [])
        token, alt, margin, yprob, _ = self.thinker.step(rows, n_rows)
        listening = (self.native_listening.step(self.thinker, listening_rows, n_rows)
                     if self.native_listening is not None else {})
        took = time.perf_counter() - t
        h1 = time.perf_counter()
        self.step_seconds.append(took)
        self.step_rows.append(len(rows))
        for (s, kind) in kinds:
            if s.closed:
                continue
            r = s.row
            try:
                if kind == 'tool':
                    events = s.tool_output(token[r])
                else:
                    replayed = 0
                    if s.consumed and s.replay:
                        frames = [*s.replay, s.recent_users[-1][1]]
                        self.thinker.replay_user_frames(r, s.tok_pad, frames)
                        replayed = len(frames)
                        s.replay = None
                    events = s.frame_output(token[r], alt[r], margin[r], yprob[r], took,
                                            listening=listening.get(r))
                    if replayed and s.trace:
                        s.trace[-1]['replayed'] = replayed
                    if s.lags:
                        self.lags.append(s.lags[-1])
            except Exception as error:
                traceback.print_exc()
                self._fail(s, error)
                continue
            self._emit(s, events)
        self.host_seconds.append((h1 - h0 - took) + (time.perf_counter() - h1))

    def _emit(self, s: BatchedSession, events: list[dict]) -> None:
        if events:
            if s.idle:
                s.idle.observe(events)
            s.emit(events)

    def _fail(self, s: BatchedSession, error: Exception) -> None:
        """Close one session after its error; the others go on."""
        self.closed_with_error += 1
        self.log(f'[engine] session {s.sid} closed after error: {type(error).__name__}: {error}')
        try:
            events = s.close_events()
        except Exception:
            events = []
        self._remove(s, events + [{'type': 'error', 'message': f'{type(error).__name__}: {error}'}])

    def _remove(self, s: BatchedSession, events: list[dict]) -> None:
        if s.closed:
            return
        s.closed = True
        if self.long is not None:
            self.long.detach(s)
        if events:
            s.emit(events)
        if s.encoder is not None:
            s.encoder.close()
        if self.talker is not None:
            self.talker.close(s.sid)
        r = s.row
        if r is not None:
            last = len(self.rows) - 1
            if r != last:
                moved = self.rows[last]
                self.thinker.move_row(last, r)
                if self.native_listening is not None:
                    self.native_listening.move_row(last, r)
                self.rows[r] = moved
                moved.row = r
            self.rows.pop()
            if self.native_listening is not None:
                self.native_listening.invalidate(last)
        with self.lock:
            self.sessions.pop(s.sid, None)
        lag = sorted(s.lags)
        if lag:
            self.log(f'[engine] session {s.sid} closed: {s.f} frames, input lag ms p50 '
                     f'{1000 * lag[len(lag) // 2]:.0f} p99 {1000 * lag[int(len(lag) * .99)]:.0f}')
        s.emit([{'type': '_closed'}])

    def _stats(self) -> None:
        for s in self.rows:
            if s is None or not s.ready or s.closed or not s.frame_seconds:
                continue
            recent = s.frame_seconds[-50:]
            lag = s.lags[-1] if s.lags else 0.0
            s.emit([{'type': 'stats', 'frame': s.f, 'backlog_frames': s.backlog_frames,
                     'idle_paused': bool(s.idle and s.idle.paused),
                     'input_lag_ms': round(1000 * lag), 'frame_ms_p50': round(1000 * statistics.median(recent), 1),
                     'frame_ms_max': round(1000 * max(recent), 1)}])

    # ---------------------------------------------------------------- status

    def status(self) -> dict:
        def pct(values, q):
            v = sorted(values)
            return round(1000 * v[min(len(v) - 1, int(len(v) * q))], 1) if v else None
        steps = list(self.step_seconds)[-500:]
        lags = list(self.lags)[-2000:]
        # Capacity 0 while a swap waits or runs, or while draining for a restart: a gateway sends its callers to
        # another instance (or queues them) instead of trying this one.
        return {'active_sessions': len(self.sessions),
                'capacity': 0 if self.idle_task or self.draining else self.max_sessions, 'draining': self.draining,
                'idle_sessions': sum(1 for s in self.rows if s and s.idle and s.idle.paused),
                'speaking': sum(1 for s in self.rows if s is not None and s.reply is not None),
                'frame_ms_p50': pct(steps, .5), 'frame_ms_p99': pct(steps, .99),
                'input_lag_ms_p50': pct(lags, .5), 'input_lag_ms_p99': pct(lags, .99),
                'rows_per_step_mean': round(statistics.mean(list(self.step_rows)[-500:]), 1) if self.step_rows else None,
                'host_ms_p50': pct(list(self.host_seconds)[-500:], .5),
                'host_ms_p99': pct(list(self.host_seconds)[-500:], .99),
                'encoder_ms_p50': pct(list(self.encoder_seconds)[-500:], .5),
                'encoder_ms_p99': pct(list(self.encoder_seconds)[-500:], .99),
                'tick_late_ms_p99': pct(list(self.tick_late)[-500:], .99),
                'refused': self.refused, 'closed_with_error': self.closed_with_error,
                'rejected_tool_calls': self.rejected_tool_calls, 'shed_overloaded': self.shed,
                'native_listening': self.native_listening.status() if self.native_listening is not None else None,
                'talker': None if self.talker is None else self.talker.status(),
                'long': None if self.long is None else self.long.status()}

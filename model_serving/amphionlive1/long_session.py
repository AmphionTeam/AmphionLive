"""Long calls past the Thinker cache, and the user's words as captions.

A session's Thinker cache holds ``max_slots`` slots: one per 80 ms frame, plus the prompt, inserts and tool calls
(16384 = about 21 minutes). Once a session has used ``continue_at`` of it (90 % by default), the server continues
it in place: at the next quiet point (no reply being spoken, no tool call being written, no insert pending, the user
silent) it resets the session's Thinker state to a fresh session's (the same mode, prompt, memories) and reads a
compact transcript of the call so far into it before the next frame. The WebSocket, the frame clock, the user
encoder, the talker (voice) and the reply numbering go on; the client gets

    {"type": "session.continued", "reason": "context_limit", "frame": f, "context_tokens": n}

and keeps going. If no quiet point comes before ``hard`` slots (the margin left for one tool call), the switch is
forced: a reply being spoken ends with ``reply.done`` reason ``context_limit``; a tool call being written is
finished first.

The transcript (``ConversationLog``) is what the call said, in order of when it started:

- the user's speech, from ``user_asr.UserTranscriber`` (the same captions sent as ``user.text``);
- typed text and backend notices exactly as they were inserted (``input.text``);
- the assistant's replies (``reply.done`` text) and tool calls (raw ``<tool_call>`` text).

It is read in one of two layouts (``fmt``):

- ``typed`` (default): as ``turns``, with the user's speech written as typed text (``[USER TEXT #n]``), the only
  form user text had in training (H20: Chinese then speaks; with plain ``turns`` it stayed silent).
- ``turns``: the system prompt unchanged (its cached state is reused), then the transcript as chat
  messages: user speech as ``user`` messages, inserts verbatim with their own role, replies and tool calls as
  ``assistant`` messages. Inserts and replies are the exact tokens the model already read or wrote in this call; only
  the user's speech as text is new to it.
- ``system``: the transcript as a block at the end of the system message ("Earlier in this call: ...").

Only the newest entries that fit ``budget`` tokens are kept (each entry clipped to ``entry_chars``).

The same switch carries a client's new tools (``session.update`` ``session_tools``, batched engine only), whether or
not ``--continuation`` is on: at the next quiet point the fresh state's prompt has the new tools block, and the client
gets ``session.continued`` reason ``tools_changed`` and ``session.updated``. With no quiet point within
``UPDATE_DEADLINE_FRAMES``, it happens at the first moment no tool call / insert / prefill is in flight; a reply being
spoken then ends with ``reply.done`` reason ``tools_changed``.

``BatchedLongSessions`` hooks this into ``batched_engine.Engine``; ``SingleLongSession`` into ``server.Server``.
"""
from __future__ import annotations

import time
from typing import Callable, Optional

import torch

from amphionlive1.encoder import FRAME_SAMPLES
from amphionlive1.layout import QA_SYSTEM_PROMPT, SessionTools, frontend_system_text
from amphionlive1.live_encoder import BatchedEncoder, LiveUserEncoder, PooledUserEncoder

FORMATS = ('turns', 'system', 'typed', 'none')
METHODS = ('reopen', 'evict')
UPDATE_DEADLINE_FRAMES = 250     # 20 s: a client's new tools wait this long for a quiet point at most
CUT_REASONS = ('yield', 'context_limit', 'tools_changed')    # reply.done reasons of a reply that did not end by itself


class ConversationLog:
    """What a call said, as entries ``{kind, role, text, frame}`` kept in order of the frame each started on."""

    def __init__(self):
        self.entries: list[dict] = []

    def add(self, kind: str, role: str, text: str, frame: int) -> None:
        text = (text or '').strip()
        if text:
            self.entries.append({'kind': kind, 'role': role, 'text': text, 'frame': int(frame)})

    def ordered(self, skip_last_inserts: int = 0) -> list[dict]:
        """Entries by start frame (stable), leaving out the newest ``skip_last_inserts`` inserts (still queued)."""
        entries = list(self.entries)
        if skip_last_inserts:
            drop = set()
            for i in range(len(entries) - 1, -1, -1):
                if len(drop) == skip_last_inserts:
                    break
                if entries[i]['kind'] == 'insert':
                    drop.add(i)
            entries = [e for i, e in enumerate(entries) if i not in drop]
        return sorted(entries, key=lambda e: e['frame'])


def _clip(text: str, chars: int) -> str:
    return text if len(text) <= chars else text[:chars].rstrip() + ' …'


def trim_tail(entries: list[dict]) -> list[dict]:
    """Entries up to the last reply that ended by itself: a cut reply and the user's words after it are left out
    (read last, a continued session answers that question again, out of the blue)."""
    for i in range(len(entries) - 1, -1, -1):
        if entries[i]['kind'] == 'reply' and not entries[i].get('cut'):
            return entries[:i + 1]
    return [e for e in entries if not (e['kind'] == 'reply' and e.get('cut'))]


def _system_line(e: dict) -> str:
    if e['kind'] == 'speech':
        return f"User (spoken): {e['text']}"
    if e['kind'] == 'insert':
        return f"{'User (typed)' if e['role'] == 'user' else 'Agent'}: {e['text']}"
    if e['kind'] == 'tool_call':
        return f"You (tool call): {e['text']}"
    return f"You: {e['text']}" + (' (interrupted)' if e.get('cut') else '')


def build_context(layout, entries: list[dict], *, mode: str, memories=(), system_ids=None, system_text=None, system_tools=None, fmt: str = 'turns',
                  budget: int = 2000, entry_chars: int = 1200) -> tuple[list[int], list[list[int]], int]:
    """(system ids, messages to read after it, transcript tokens) for a continued session. ``system_ids``: the
    session's own prompt (``turns`` keeps it as it is; by default it is rebuilt from mode and memories)."""
    if fmt not in FORMATS:
        raise ValueError(f'fmt must be one of {FORMATS}')
    if getattr(layout, 'memory_disabled', False):
        memories = ()
    base = system_text or (QA_SYSTEM_PROMPT if mode == 'qa' else frontend_system_text(memories))
    tools = mode == 'delegation' if system_tools is None else system_tools
    pieces = []           # newest first: (token count, ids or line)
    used = 0
    typed = sum(1 for e in entries if e['kind'] == 'speech')
    for e in reversed(entries if fmt != 'none' else []):
        e = dict(e, text=_clip(e['text'], entry_chars))
        if fmt in ('turns', 'typed'):
            role = 'user' if e['kind'] == 'speech' else ('assistant' if e['kind'] in ('reply', 'tool_call') else e['role'])
            text = e['text']
            if fmt == 'typed' and e['kind'] == 'speech':      # the form typed text had in training
                text = f'[USER TEXT #{typed}]\n{text}'
                typed -= 1
            item = layout.message_ids(role, text)
            n = len(item)
        else:
            item = _system_line(e)
            n = len(layout.ids(item)) + 1
        if used + n > budget:
            break
        pieces.append(item)
        used += n
    pieces.reverse()
    if fmt in ('turns', 'typed', 'none'):
        return (list(system_ids) if system_ids is not None else layout.system_ids(base, tools=tools)), pieces, used
    if not pieces:
        return layout.system_ids(base, tools=tools), [], 0
    block = ('Earlier in this call (a transcript; the user\'s speech is machine-transcribed, the call goes on from '
             'here):\n' + '\n'.join(pieces))
    return layout.system_ids(f'{base}\n\n{block}', tools=tools), [], used


class LongState:
    """Per session: its transcript, its user-caption stream, voice activity."""

    def __init__(self, stream=None):
        self.log = ConversationLog()
        self.stream = stream               # user_asr.UserStream (None: no transcriber)
        self.asr_pos = 0                   # encoder frames already transcribed
        self.line_frame: Optional[int] = None   # frame the current user line started on
        self.reply_frame: Optional[int] = None
        self.continued = 0
        self.voiced_blocks = 0             # blocks of block_rms already scanned
        self.last_voice_block: Optional[int] = None

    def observe(self, events: list[dict], frame: int) -> None:
        """The session's outgoing events into the transcript."""
        for e in events:
            kind = e.get('type')
            if kind == 'user.text':
                if not e.get('final') and self.line_frame is None:
                    self.line_frame = frame
                if e.get('final'):
                    self.log.add('speech', 'user', e.get('text', ''), self.line_frame if self.line_frame is not None
                                 else frame)
                    self.line_frame = None
            elif kind == 'reply.started':
                self.reply_frame = int(e.get('frame', frame))
            elif kind == 'reply.done':
                self.log.add('reply', 'assistant', e.get('text', ''),
                             self.reply_frame if self.reply_frame is not None else int(e.get('frame', frame)))
                if self.log.entries and self.log.entries[-1]['kind'] == 'reply' and e.get('reason') in CUT_REASONS:
                    self.log.entries[-1]['cut'] = True
                self.reply_frame = None
            elif kind == 'tool_call':
                self.log.add('tool_call', 'assistant', e.get('text', ''), int(e.get('frame', frame)))

    def frames_since_voice(self, block_rms: list[float], voice_rms: float, f: int, user_lag: int, speech=None) -> int:
        """Frames since the microphone last carried speech: ``speech(block)`` (the session's Silero decision, as the
        start-pad bias window measures it), else block energy against ``voice_rms``."""
        for i in range(self.voiced_blocks, len(block_rms)):
            if (speech(i) if speech is not None else block_rms[i] >= voice_rms):
                self.last_voice_block = i
        self.voiced_blocks = len(block_rms)
        if self.last_voice_block is None:
            return 10 ** 9
        return f - (self.last_voice_block + user_lag)


class Policy:
    """When to continue: past ``soft`` slots at a quiet point, at ``hard`` slots whatever happens."""

    def __init__(self, max_len: int, *, continue_at: float = 0.9, fmt: str = 'typed', budget: int = 2000,
                 quiet_frames: int = 6, unanswered_frames: int = 40, entry_chars: int = 1200,
                 method: str = 'reopen', trim: bool = True, evict_window: Optional[int] = None):
        if not 0.0 < continue_at < 1.0:
            raise ValueError('continue_at must be in (0, 1)')
        self.max_len = int(max_len)
        self.soft = int(continue_at * self.max_len)
        # Room left at the hard limit for a tool call being finished (calls are tens of tokens; 512 at most).
        self.hard = max(self.soft, self.max_len - min(600, max(16, (self.max_len - self.soft) // 2)))
        self.fmt, self.entry_chars = fmt, int(entry_chars)
        if method not in METHODS:
            raise ValueError(f'method must be one of {METHODS}')
        self.method, self.trim = method, bool(trim)
        # evict: the recent full-attention window kept (default: 40 % of soft).
        self.evict_window = int(evict_window) if evict_window else int(0.4 * self.soft)
        self.budget = int(budget)
        self.quiet_frames, self.unanswered_frames = int(quiet_frames), int(unanswered_frames)

    def with_overrides(self, o: Optional[dict]) -> 'Policy':
        """A copy with a session's experiment overrides (``batched_server --allow-long-overrides``)."""
        if not o:
            return self
        import copy
        p = copy.copy(self)
        if 'continue_at' in o:
            p.soft = int(float(o['continue_at']) * p.max_len)
            p.hard = max(p.soft, p.max_len - min(600, max(16, (p.max_len - p.soft) // 2)))
            p.evict_window = int(0.4 * p.soft)
        for key, cast in (('fmt', str), ('method', str), ('trim', bool), ('budget', int), ('evict_window', int)):
            if key in o:
                setattr(p, key, cast(o[key]))
        if p.fmt not in FORMATS or p.method not in METHODS:
            raise ValueError(f'bad long-session overrides {o}')
        return p

    def budget_for(self, system_len: int) -> int:
        """Transcript tokens: at most ``budget``, and the continued session starts well below ``soft``."""
        return max(0, min(self.budget, int(0.4 * self.soft) - system_len))

    def decide(self, pos: int, *, busy: bool, speaking: bool, answered: bool, since_voice: int,
               line_open: bool) -> Optional[str]:
        """None, 'quiet' (continue now) or 'force'. ``busy``: a tool call / insert / prefill in flight (never cut)."""
        if pos < self.soft or busy:
            return None
        if pos >= self.hard:
            return 'force'
        if speaking or line_open:
            return None
        if since_voice >= self.unanswered_frames or (answered and since_voice >= self.quiet_frames):
            return 'quiet'
        return None


# ---------------------------------------------------------------------------------------------- batched engine

class BatchedLongSessions:
    """Hooks for ``batched_engine.Engine`` (each called from the engine thread):

    ``attach`` (open), ``after_encode`` (after the batched encoder), ``on_insert``, ``maybe_continue`` (before the
    prefill), ``detach`` (close)."""

    def __init__(self, engine, *, transcriber=None, continuation: bool = True, policy: Optional[Policy] = None,
                 log: Callable[[str], None] = print):
        self.engine, self.transcriber = engine, transcriber
        self.continuation = continuation
        self.policy = policy or Policy(engine.thinker.max_len)
        self.log = log
        self.continued = 0
        self.asr_seconds: list[float] = []
        self.caption_pool = None
        if transcriber is not None and engine.encoder.prime is not None:
            self.caption_pool = BatchedEncoder(engine.model.thinker.encoder, max_rows=engine.max_sessions,
                                               device=engine.device, cuda_graph=engine.encoder.cuda_graph,
                                               use_prime=False)
            # Lazy capture on the engine thread races the Talker's CUDA random draws.
            self.caption_pool.capture_all()

    def attach(self, s, memories=()) -> None:
        stream = self.transcriber.open() if self.transcriber is not None else None
        s.long = LongState(stream)
        if self.caption_pool is not None:
            s.caption_encoder = PooledUserEncoder(self.caption_pool, user_lag=self.engine.model.user_lag)
        s.long.memories = [] if getattr(s.layout, 'memory_disabled', False) else list(memories)
        emit = s.emit

        def observed(events, _s=s, _emit=emit):
            _s.long.observe(events, _s.f)
            _emit(events)
        s.emit = observed

    def detach(self, s) -> None:
        st = getattr(s, 'long', None)
        if st is None or st.stream is None:
            return
        if s.caption_encoder is not None:
            s.caption_encoder.close()
        events = self.transcriber.finalize(st.stream)
        self.transcriber.close(st.stream)
        if events:
            s.emit(events)

    def on_insert(self, s, role: str, text: str, frame: int) -> None:
        st = getattr(s, 'long', None)
        if st is not None:
            st.log.add('insert', role, text, frame)

    def after_encode(self, sessions) -> None:
        if self.transcriber is None:
            return
        if self.caption_pool is not None:
            self.caption_pool.run([s.caption_encoder for s in sessions if s.caption_encoder is not None and not s.closed])
        items = []
        for s in sessions:
            st = getattr(s, 'long', None)
            if st is None or st.stream is None or s.encoder is None or s.closed:
                continue
            if s.caption_encoder is not None:
                frames = s.caption_encoder.frames
                if frames:
                    items.append((s, st, torch.stack(frames)))
                    frames.clear()
                continue
            frames = s.encoder.frames
            if len(frames) > st.asr_pos:
                new = [fr for fr in frames[st.asr_pos:] if fr is not None]
                st.asr_pos = len(frames)
                if new:
                    items.append((s, st, torch.stack(new)))
        if not items:
            return
        t = time.perf_counter()
        out = self.transcriber.run([(st.stream, fr) for _, st, fr in items])
        self.asr_seconds = (self.asr_seconds + [time.perf_counter() - t])[-500:]
        for s, st, _ in items:
            events = out.get(st.stream)
            if events:
                # The line starts at about the encoder frame it was heard on (encoder frames are Thinker frames).
                if st.line_frame is None and any(not e['final'] for e in events):
                    st.line_frame = max(0, s.frames_ready - 2)
                self.engine._emit(s, events)

    def maybe_continue(self, sessions) -> None:
        if not self.continuation:
            return
        th = self.engine.thinker
        for s in sessions:
            st = getattr(s, 'long', None)
            if st is None or not s.ready or s.closed or s.row is None or (s.idle and s.idle.paused):
                continue
            if not hasattr(st, 'policy'):
                st.policy = self.policy.with_overrides(getattr(s, 'long_overrides', None))
            policy = st.policy
            pos = th.pos[s.row]
            if pos < policy.soft:
                continue
            if policy.method == 'evict':
                if not s.prefill_queue:
                    self._evict(s, st)
                continue
            since = st.frames_since_voice(s.block_rms, s.voice_rms, s.f, s.model.user_lag, getattr(s, '_speech', None))
            busy = s.tool is not None or bool(s.prefill_queue) or bool(s.inserts and pos < policy.hard)
            line_open = st.stream is not None and bool(st.stream.ids)
            how = policy.decide(pos, busy=busy, speaking=s.reply is not None, answered=s.answered,
                                     since_voice=since, line_open=line_open)
            if how is not None:
                self._continue(s, st, how)

    def maybe_update(self, sessions) -> None:
        """A client's new tools (``s.pending_tools``: (SessionTools, frame asked on), set by ``Engine.update``) at
        the session's next quiet point: the prompt is rebuilt with them, then the call continues from a fresh state
        and its transcript as at the cache limit. It is the client's request, so it runs without --continuation."""
        for s in sessions:
            pending, st = getattr(s, 'pending_tools', None), getattr(s, 'long', None)
            if pending is None or st is None or not s.ready or s.closed or s.row is None:
                continue
            if not hasattr(st, 'policy'):
                st.policy = self.policy.with_overrides(getattr(s, 'long_overrides', None))
            how = self.update_due(s, st, pending[1])
            if how is None:
                continue
            s.pending_tools = None
            tools = pending[0]
            # As BatchedSession sets it: no tools of its own is the contract's block. build_context keeps a
            # session's base prompt as it is, so the base changes first (later cache-limit switches keep the tools).
            if getattr(s, 'omit_training_memory', False):
                tools = SessionTools(tools, tools.without | {'memory'})
            s.system_tools = tools or True
            if render := getattr(s, 'prompt_for_tools', None):
                s.system_text = render(without_delegate='delegate' in tools.without)
            s.system_ids_base = self.engine.layout.system_ids(s.system_text, tools=s.system_tools)
            self._continue(s, st, how, reason='tools_changed')
            s.emit([{'type': 'session.updated', 'session_tools': [tool['name'] for tool in tools], 'frame': s.f}])

    def update_due(self, s, st, asked: int) -> Optional[str]:
        """None (wait), 'quiet' or 'force'. Never inside a tool call, an insert or a prefill (as ``Policy.decide``).
        Quiet: nothing being said, no user line open and the user silent as ``Policy.decide`` asks (longer while
        their words are unanswered: trim_tail would leave an unanswered request out of the transcript), or the
        session idle-paused (a finished reply, then silence). 'force' once ``UPDATE_DEADLINE_FRAMES`` have passed."""
        if s.tool is not None or s.prefill_queue or s.inserts:
            return None
        if s.idle and s.idle.paused:
            return 'quiet'
        if s.f - asked >= UPDATE_DEADLINE_FRAMES:
            return 'force'
        # A spoken result waiting to be forced into a reply (forced_speech) is about to be said, too.
        if s.reply is not None or s.draining or getattr(s, 'forced_speech', None) or (
                st.stream is not None and bool(st.stream.ids)):
            return None
        since = st.frames_since_voice(s.block_rms, s.voice_rms, s.f, s.model.user_lag, getattr(s, '_speech', None))
        policy = st.policy
        return 'quiet' if since >= policy.unanswered_frames or (s.answered and since >= policy.quiet_frames) else None

    def _evict(self, s, st) -> None:
        th = self.engine.thinker
        if not hasattr(s, 'system_ids_base'):
            s.system_ids_base = list(s.system_ids)
        old = th.pos[s.row]
        drop = th.evict(s.row, len(s.system_ids_base), st.policy.evict_window)
        st.continued += 1
        self.continued += 1
        self.log(f'[long] session {s.sid} evicted at frame {s.f}: {old} slots -> {th.pos[s.row]} '
                 f'({drop} dropped, RoPE offset {int(th.rope_off[s.row])})')
        s.emit([{'type': 'session.continued', 'reason': 'context_limit', 'frame': s.f, 'context_tokens': 0,
                 'method': 'evict'}])

    def _continue(self, s, st, how: str, reason: str = 'context_limit') -> None:
        engine, th = self.engine, self.engine.thinker
        events = []
        if st.stream is not None:
            events += self.transcriber.finalize(st.stream)
        if s.reply is not None:
            events += s._finish_reply(reason)
        if events:
            s.emit(events)
        mode_memories = getattr(st, 'memories', ())
        system_ids = s.system_ids_base if hasattr(s, 'system_ids_base') else s.system_ids
        if not hasattr(s, 'system_ids_base'):
            s.system_ids_base = list(system_ids)
        policy = getattr(st, 'policy', self.policy)
        entries = st.log.ordered()
        if policy.trim:
            entries = trim_tail(entries)
        new_system, messages, used = build_context(
            engine.layout, entries, mode=s.mode, memories=mode_memories, system_ids=system_ids, fmt=policy.fmt,
            system_text=getattr(s, 'system_text', None), system_tools=getattr(s, 'system_tools', None),
            budget=policy.budget_for(len(system_ids)), entry_chars=policy.entry_chars)
        old = th.pos[s.row]
        r = s.row
        th.reset_row(r)
        snap = engine._best_prefix(new_system)
        if snap is not None:
            th.restore(r, snap)
            rest = new_system[snap['pos']:]
        else:
            rest = list(new_system)
        ids = rest + [t for m in messages for t in m]
        chunk = engine.prefill_chunk
        for i in range(0, len(ids), chunk):
            s.prefill_queue.append((ids[i:i + chunk], 'continue', i == 0 and snap is None))
        s.system_ids = new_system
        # A fresh session's decode state; the frame clock, encoder, talker and reply numbering go on.
        s.prev, s.consumed, s.is_open, s.in_header = s.tok_pad, False, False, False
        s.recent = []
        st.continued += 1
        self.continued += 1
        self.log(f'[long] session {s.sid} continued ({reason}, {how}, {policy.fmt}, trim {policy.trim}) at frame {s.f}: '
                 f'{old} slots -> {len(new_system) + len(ids) - len(rest)} ({used} transcript tokens, {len(entries)} entries)')
        s.emit([{'type': 'session.continued', 'reason': reason, 'frame': s.f, 'context_tokens': used}])

    def status(self) -> dict:
        v = sorted(self.asr_seconds)
        return {'continued': self.continued,
                'user_asr_ms_p50': round(1000 * v[len(v) // 2], 2) if v else None,
                'user_asr_ms_p99': round(1000 * v[min(len(v) - 1, int(len(v) * .99))], 2) if v else None}


# ---------------------------------------------------------------------------------------------- single session

class SingleLongSession:
    """The same for ``server.Server`` (one ``engine.LiveDuplexSession`` with a ``GraphedThinker``).

    ``attach`` wraps the session's encoder so new frames are transcribed before they are read; ``after_push`` (after
    each ``push_audio``) returns the caption events and continues the session when due."""

    def __init__(self, session, *, transcriber=None, continuation: bool = True, policy: Optional[Policy] = None,
                 mode: str = 'qa', memories=(), log: Callable[[str], None] = print):
        self.s, self.transcriber, self.log = session, transcriber, log
        self.mode = mode
        self.memories = [] if getattr(session.layout, 'memory_disabled', False) else list(memories)
        thinker = session.thinker
        self.continuation = continuation and thinker is not None
        self.policy = policy or Policy(thinker.max_len if thinker is not None else 1 << 30)
        if self.continuation and self.policy.method != 'reopen':
            log('[long] --continue-method evict is batched-engine only; continuation is off here')
            self.continuation = False
        self.st = LongState(transcriber.open() if transcriber is not None else None)
        self.pending: list[dict] = []
        self.system_ids_base = list(session.system_ids)
        self.inserts_waiting = 0
        self.cold_encoder = None
        if transcriber is not None:
            enc = session.encoder
            push = enc.push

            mic = session.model.thinker.encoder
            cold = (LiveUserEncoder(mic, user_lag=session.model.user_lag, device=enc.device, use_prime=False)
                    if getattr(mic, 'silence_prime', None) is not None else None)
            self.cold_encoder = cold

            def push_and_transcribe(pcm):
                n = push(pcm)
                if cold is None:
                    new = [fr for fr in enc.frames[self.st.asr_pos:n] if fr is not None]
                    self.st.asr_pos = n
                else:
                    cold.push(pcm)
                    new, cold.frames = cold.frames, []
                if new:
                    events = self.transcriber.run([(self.st.stream, torch.stack(new))]).get(self.st.stream, [])
                    if events and self.st.line_frame is None and any(not e['final'] for e in events):
                        self.st.line_frame = max(0, n - 2)
                    self.pending += events
                return n
            enc.push = push_and_transcribe

    def restart_utterance(self) -> None:
        if self.cold_encoder is not None:
            self.cold_encoder.reset_acoustic_cache()
        if self.st.stream is not None:
            self.pending.extend(self.transcriber.restart_utterance(self.st.stream))

    def on_insert(self, role: str, text: str) -> None:
        self.st.log.add('insert', role, text, self.s.f)

    def observe(self, events: list[dict]) -> None:
        self.st.observe(events, self.s.f)

    def take_captions(self) -> list[dict]:
        events, self.pending = self.pending, []
        self.st.observe(events, self.s.f)
        return events

    def after_push(self) -> list[dict]:
        """Caption events, then (when due) the switch's own events."""
        events = self.take_captions()
        s = self.s
        if not self.continuation:
            return events
        pos = s.thinker.pos
        if pos < self.policy.soft:
            return events
        voice_rms = getattr(s, 'voice_rms', 0.02)
        since = self.st.frames_since_voice(s.block_rms, voice_rms, s.f, s.model.user_lag, getattr(s, '_speech', None))
        line_open = self.st.stream is not None and bool(self.st.stream.ids)
        how = self.policy.decide(pos, busy=bool(s.pending), speaking=s.reply is not None, answered=s.answered,
                                 since_voice=since, line_open=line_open)
        if how is not None:
            events += self._continue(how)
        return events

    def _continue(self, how: str) -> list[dict]:
        s = self.s
        events = []
        if self.st.stream is not None:
            events += self.transcriber.finalize(self.st.stream)
            self.st.observe(events, s.f)
        if s.reply is not None:
            done = s._finish_reply('context_limit')
            self.st.observe(done, s.f)
            events += done
        entries = self.st.log.ordered()
        if self.policy.trim:
            entries = trim_tail(entries)
        new_system, messages, used = build_context(
            s.layout, entries, mode=self.mode, memories=self.memories, system_ids=self.system_ids_base,
            fmt=self.policy.fmt, system_text=getattr(s, 'system_text', None), system_tools=getattr(s, 'system_tools', None),
            budget=self.policy.budget_for(len(self.system_ids_base)), entry_chars=self.policy.entry_chars)
        old = s.thinker.pos
        s.thinker.reset()
        s.state = {'z': None, 'cache': None}
        with torch.no_grad(), s._autocast():
            ids = torch.tensor(new_system, device=s.device)
            e = s.embed(ids)[None]
            s._run(e, torch.zeros_like(e), torch.zeros(1, len(new_system), dtype=torch.bool, device=s.device))
        s.system_ids = new_system
        s.pending = list(messages) + list(s.pending)     # read before the next frame
        s.prev, s.consumed, s.is_open, s.in_header = s.tok_pad, False, False, False
        s.recent = []
        self.st.continued += 1
        self.log(f'[long] session continued ({how}) at frame {s.f}: {old} slots -> {s.thinker.pos} + '
                 f'{sum(len(m) for m in messages)} ({used} transcript tokens, {len(entries)} entries)')
        events.append({'type': 'session.continued', 'reason': 'context_limit', 'frame': s.f, 'context_tokens': used})
        return events

    def close(self) -> list[dict]:
        if self.st.stream is None:
            return []
        events = self.transcriber.finalize(self.st.stream)
        self.transcriber.close(self.st.stream)
        return events


def add_long_arguments(ap) -> None:
    """The command-line flags of both servers for user captions and continuation."""
    import argparse
    ap.add_argument('--user-asr', action=argparse.BooleanOptionalAction, default=False,
                    help="off: the server loads no ASR decoder. On: send the user's speech as user.text captions "
                         "from the Nemotron RNNT head; that text is not model input unless --continuation")
    ap.add_argument('--idle-pause', action=argparse.BooleanOptionalAction, default=True,
                    help='suspend model steps after a finished reply and three seconds of microphone silence')
    ap.add_argument('--asr-language', default='auto', help="the RNNT's language prompt (auto, zh-CN, en-US, ...)")
    ap.add_argument('--asr-final-ms', type=int, default=800, help='a caption line ends after this much without words')
    ap.add_argument('--continuation', action=argparse.BooleanOptionalAction, default=False,
                    help='continue a session in place when its Thinker cache fills up (session.continued); off by '
                         'default until docs/LONG-SESSION.md section 4 is resolved')
    ap.add_argument('--continue-at', type=float, default=0.9,
                    help='fraction of --max-slots after which the session continues at the next quiet point')
    ap.add_argument('--continue-format', choices=FORMATS, default='typed',
                    help='how the transcript is read after a continuation (see long_session)')
    ap.add_argument('--continue-budget', type=int, default=2000, help='transcript tokens kept at a continuation')
    ap.add_argument('--continue-trim', action=argparse.BooleanOptionalAction, default=True,
                    help='leave a cut reply and the words after the last finished reply out of the transcript')
    ap.add_argument('--continue-method', choices=METHODS, default='reopen',
                    help='reopen: a fresh state plus the transcript; evict (experiment, batched engine only): drop '
                         'the middle of the full-attention cache, keep the prompt and a recent window')
    ap.add_argument('--evict-window', type=int, default=0, help='evict: slots of recent window kept (0: 40%% of soft)')

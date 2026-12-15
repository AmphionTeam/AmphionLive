"""Backend results wait while the user is talking, and until the user's new turn is answered.

A tool event (``input.text`` role ``tool``: the agent's progress or result) that arrives while the user is still
speaking used to go into the Thinker before the next frame. The model then answered the event and lost the user's
words: a request said over the end of a task was dropped. ``ToolHold`` keeps such events until the user has been
quiet for ``quiet_ms`` (or at most ``max_hold_ms``), so the model reads the user's words first.

A pause is not an answer, though. When the user asks something new after a delegate call was dispatched (interrupting
the acknowledgement, say), the result often came back right after they stopped, and the model read the result out
instead of answering them (FDB v3 interrupted during the call: the new question was answered in 21 of 45 sessions).
With ``until_answered`` a new user turn after a dispatch (``min_turn_ms`` of speech, or a typed message) also holds
backend events until a reply that started after the turn has finished (``reply.done`` other than a barge-in), so the
model answers the user first and then reports the result. If no reply starts, the events come back once the user has
been quiet for ``answer_wait_s`` (the forced reply and forced result delays together), and never later than
``max_answer_wait_s`` after they were held.
"""
from __future__ import annotations

from threading import Event

import numpy as np

from amphionlive1.speech import SpeechBlocks, listening, talking_over

# Marker before a result released after the user's newer turn was answered (--held-result-marker).
EARLIER_REQUEST_MARKER = '(this answers the user\'s earlier request)'


def agent_event(frame) -> tuple[str, str] | None:
    event = frame.get('agent_event')
    if event is None:
        return None
    if frame.get('role') != 'tool' or not isinstance(event, dict):
        raise ValueError('invalid agent_event')
    call_id, kind = event.get('call_id'), event.get('kind')
    if not isinstance(call_id, str) or not call_id or kind not in ('progress', 'result'):
        raise ValueError('invalid agent_event')
    return call_id, kind


def add_tool_hold_argument(parser):
    parser.add_argument('--hold-tool-while-speaking-ms', type=int, default=600,
                        help='hold backend (tool) events until the user has been quiet this long; 0 reads them at '
                             'once (default: %(default)s)')
    parser.add_argument('--hold-result-until-turn-answered', action='store_true', default=True,
                        help='when the user starts a new turn after a tool call was dispatched, hold backend events '
                             'until the model has replied to that turn (default: on)')
    parser.add_argument('--no-hold-result-until-turn-answered', dest='hold_result_until_turn_answered',
                        action='store_false', help='read backend events as soon as the user is quiet (before 2026-12-06)')
    parser.add_argument('--held-result-marker', action='store_true', default=False,
                        help='mark a backend event held for an unanswered turn as answering the earlier request '
                             '(experimental, default: off)')


def hold_for_session(args, decode: dict | None = None) -> 'ToolHold':
    """The session's hold from the server flags; the no-reply wait is the forced reply and forced result delays."""
    decode = decode or {}
    wait = float(decode.get('force_reply_after') or 0) + float(decode.get('force_result_after') or 0)
    return ToolHold(getattr(args, 'hold_tool_while_speaking_ms', 600),
                    until_answered=getattr(args, 'hold_result_until_turn_answered', True),
                    answer_wait_s=wait if wait > 0 else 3.1,
                    marker=getattr(args, 'held_result_marker', False))


def mark_earlier(item):
    """``item`` (role, text, ...) with the earlier-request marker after its status line (``result done``), or first."""
    role, text, *rest = item
    if role != 'tool':
        return item
    head, sep, body = text.partition('\n')
    if head.startswith(('result ', 'progress')):
        text = f'{head}\n{EARLIER_REQUEST_MARKER}' + (f'\n{body}' if sep else '')
    else:
        text = f'{EARLIER_REQUEST_MARKER}\n{text}'
    return (role, text, *rest)


class ToolHold:
    def __init__(self, quiet_ms: int = 600, max_hold_ms: int = 6000, detector=None, until_answered: bool = False,
                 min_turn_ms: int = 320, answer_wait_s: float = 3.1, max_answer_wait_s: float = 20.0,
                 marker: bool = False):
        self.quiet = quiet_ms / 1000
        # Whether a packet carries the user's speech: Silero with an energy floor (speech.py), or ``detector(pcm)``.
        self.detector = detector
        self.speech = None
        self.max_hold = max_hold_ms / 1000
        self.last_voice = None
        self.held: list = []
        self.held_since = None
        self.agent_results: dict[str, Event] = {}
        # Turn rule (until_answered): times are on the caller's clock, like ``now`` everywhere here.
        self.until_answered = until_answered
        self.min_turn = min_turn_ms / 1000
        self.answer_wait = answer_wait_s
        self.max_answer_wait = max_answer_wait_s
        self.marker = marker
        self.dispatched = False      # a tool call went out and its turn rule is armed
        self.voiced_since_call = 0.0
        self.turn_at = None          # the user's unanswered turn began here
        self.reply_active = False    # a reply is playing (any)
        self.answering = False       # a reply that started after turn_at is playing
        self.turn_held = False       # something waits for the turn's answer
        self.answered_by = None
        self.log: list[dict] = []    # session events for the caller to emit (tool.held / tool.released)

    # -- microphone ------------------------------------------------------------------------------------------------
    def audio(self, pcm: np.ndarray, now: float) -> None:
        """One packet of microphone audio (float, -1..1) as it arrives."""
        if (self.quiet <= 0 and not self.until_answered) or not len(pcm):
            return
        if self.detector is not None:
            voiced = self.detector(pcm)
        else:
            if self.speech is None:
                self.speech = SpeechBlocks()
            # Over a playing reply its echo is in the microphone: the stricter floor, as SpokenTurns.
            detect = talking_over if self.reply_active else listening
            voiced = any(detect(p, r) for p, r in self.speech.push(pcm))
        self.audio_block(voiced, len(pcm) / 16000, now)

    def audio_block(self, voiced: bool, duration: float, now: float) -> None:
        """Observe a packet already classified by the session's speech detector."""
        if voiced:
            self.last_voice = now
            if self.until_answered and self.dispatched and self.turn_at is None:
                self.voiced_since_call += duration
                if self.voiced_since_call >= self.min_turn - 1e-9:
                    self.user_turn(now)

    def speaking(self, now: float) -> bool:
        return self.quiet > 0 and self.last_voice is not None and now - self.last_voice < self.quiet

    # -- the model's side (server events) ------------------------------------------------------------------------
    def user_turn(self, now: float) -> None:
        """The user began a new turn (speech after a dispatch, or a typed message)."""
        if self.until_answered and self.dispatched and self.turn_at is None:
            self.turn_at = now
            self.answering = False

    def observe(self, event: dict, now: float) -> None:
        """A server event as it is sent: ``tool_call`` arms the turn rule; replies answer the turn."""
        kind = event.get('type')
        if kind == 'tool_call':
            self.dispatched = True
            if self.turn_at is None:
                self.voiced_since_call = 0.0
        elif kind == 'reply.started':
            self.reply_active = True
            if self.turn_at is not None:
                self.answering = True
        elif kind == 'reply.done':
            self.reply_active = False
            if self.turn_at is not None and self.answering and event.get('reason') != 'yield':
                self._answered(now, 'reply.done')
            elif event.get('reason') == 'yield':
                self.answering = False      # cut off by the user: the turn is still theirs to finish

    def _answered(self, now: float, why: str) -> None:
        self.turn_at, self.answering, self.voiced_since_call = None, False, 0.0
        self.answered_by = why

    def unanswered(self) -> bool:
        return self.until_answered and self.turn_at is not None

    # -- tool events ---------------------------------------------------------------------------------------------
    def accept_agent_event(self, event: tuple[str, str] | None) -> tuple[bool, Event | None]:
        """Accept a result once and invalidate any unread progress for the same call.

        The voice worker also uses the event to check progress that already left this hold.
        """
        if event is None:
            return True, None
        call_id, kind = event
        completed = self.agent_results.get(call_id)
        if completed is None:
            self.agent_results[call_id] = completed = Event()
        if completed.is_set():
            return False, None
        if kind == 'result':
            completed.set()
            return True, None
        return True, completed

    def offer(self, item, now: float, progress_cancelled: Event | None = None) -> bool:
        """True when ``item`` must wait; it then comes back from ``release``."""
        turn = self.unanswered()
        if not self.held and not self.speaking(now) and not turn:
            return False
        if not self.held:
            self.held_since = now
        if turn and not self.turn_held:
            self.turn_held = True
            self.log.append({'type': 'tool.held', 'reason': 'unanswered_turn',
                             'turn_age_s': round(now - self.turn_at, 3)})
        self.held.append((item, progress_cancelled))
        return True

    def release(self, now: float) -> list:
        """The held items, once the user is quiet (or they waited too long) and any new turn is answered."""
        if not self.held:
            return []
        if self.speaking(now) and now - self.held_since < self.max_hold:
            return []
        why = None
        if self.unanswered():
            if not self.turn_held:       # held while the user talked; their words turned out to be a new turn
                self.turn_held = True
                self.log.append({'type': 'tool.held', 'reason': 'unanswered_turn',
                                 'turn_age_s': round(now - self.turn_at, 3)})
            waited = now - self.held_since
            # Quiet since the user's last word, or since a typed turn (no audio) was sent.
            last = self.turn_at if self.last_voice is None else max(self.last_voice, self.turn_at)
            no_reply = not self.reply_active and now - last >= self.answer_wait
            if waited >= self.max_answer_wait:
                why = 'max_wait'
            elif no_reply and not self.answering:
                why = 'no_reply'
            else:
                return []
            self._answered(now, why)
        held, self.held, held_since = self.held, [], self.held_since
        items = [item for item, cancelled in held if cancelled is None or not cancelled.is_set()]
        self.held_since = None
        if self.turn_held:
            self.turn_held = False
            self.log.append({'type': 'tool.released', 'reason': why or self.answered_by or 'reply.done',
                             'held_s': round(now - held_since, 3), 'marked': self.marker})
            if self.marker:
                items = [mark_earlier(item) for item in items]
        return items

    def events(self) -> list[dict]:
        """Session events logged since the last call (tool.held / tool.released)."""
        out, self.log = self.log, []
        return out

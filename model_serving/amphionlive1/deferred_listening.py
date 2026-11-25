"""Causal TEXT-only audio deferral and the shared scalar yield decision."""
from dataclasses import dataclass
from typing import Any
import time

@dataclass(frozen=True)
class CapturedAudio:
    source_frame: int
    payload: Any
    captured_wall: float

class DeferredListening:
    """Retain every captured frame; drain FIFO before the next live listening frame."""
    def __init__(self):
        self.pending = []
        self.total_deferred = 0
        self.total_replayed = 0
        self.max_pending = 0
        self.max_delay_frames = 0

    def receive(self, frame, payload, *, defer, consumed=False):
        # First consume the yield marker before replaying its pending user input.
        hold = defer or (consumed and bool(self.pending))
        if hold:
            self.pending.append(CapturedAudio(int(frame), payload, time.perf_counter()))
            self.total_deferred += 1
            self.max_pending = max(self.max_pending, len(self.pending))
            return [], None
        ready, self.pending = self.pending, []
        self.total_replayed += len(ready)
        if ready:
            self.max_delay_frames = max(self.max_delay_frames, int(frame)-ready[0].source_frame)
        return ready, payload

def speech_grace_frames(value):
    frames = int(value)
    if isinstance(value, bool) or (not isinstance(value, str) and frames != value) or not 0 <= frames <= 20:
        raise ValueError('yield_speech_grace_frames must be an integer from 0 to 20')
    return frames


def advance_yield(state, probability, *, speaking, consumed=False, user_run=0):
    """Same decision for a captured replay frame and a live frame; caller supplies its source VAD."""
    if not consumed and speaking:
        state.recent = (state.recent + [float(probability)])[-state.yield_window:]
    else:
        state.recent = []
    keep = 1.
    for probability in state.recent:
        keep *= 1. - probability
    score = 1. - keep
    fires = bool(state.recent) and score >= state.yield_threshold
    if state.min_user_speech_frames > 0:
        confirmed = user_run >= state.min_user_speech_frames
        grace = getattr(state, 'yield_speech_grace_frames', 0)
        if grace:
            # A short word can end before its native yield score peaks. Keep the
            # acoustic confirmation for this reply only. A fresh score is still required.
            if not speaking or consumed:
                state.last_confirmed_speech = None
            elif confirmed:
                state.last_confirmed_speech = (state.rid, state.f)
            elif fires and state.last_confirmed_speech is not None:
                rid, frame = state.last_confirmed_speech
                confirmed = rid == state.rid and 0 < state.f - frame <= grace
        if not speaking or consumed:
            state.yield_pending = False
        elif fires or state.yield_pending:
            if confirmed:
                fires, state.yield_pending = True, False
            else:
                state.yields_held += int(fires)
                fires = False
                state.yield_pending = user_run > 0
    return fires, score

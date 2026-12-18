"""Decide whether a correlated tool result still belongs on the voice channel."""
from __future__ import annotations

from amphionlive1.speech import listening, talking_over


CONFIRM_BLOCKS = 8  # 640 ms of detected speech
SEPARATE_AFTER_QUIET = 3  # 240 ms between utterances
READ_HELP_TIMEOUT = 1.0  # max time to pause model steps for a browser lookup
READ_HELP_GRACE = 2.0    # accept a correlated receipt during continued silence, without blocking audio


def tool_origin(frame: dict) -> int | None:
    origin = frame.get('tool_call_frame')
    if origin is not None and (frame.get('role') != 'tool' or type(origin) is not int or origin < 0):
        raise ValueError('invalid tool_call_frame')
    return origin


class SpokenTurns:
    """Track the onset of the latest sustained utterance on the model's 80 ms frame clock."""

    def __init__(self):
        self.onset = None
        self.voiced = 0
        self.quiet = 0
        self.latest = -1

    def observe(self, blocks: list[tuple[float, float]], first_frame: int, over_reply: bool) -> None:
        detect = talking_over if over_reply else listening
        for frame, (prob, rms) in enumerate(blocks, first_frame):
            if detect(prob, rms):
                if self.onset is None:
                    self.onset = frame
                self.quiet = 0
                self.voiced += 1
                # A short acknowledgement should still receive the pending answer.
                if self.voiced == CONFIRM_BLOCKS:
                    self.latest = self.onset
            else:
                self.quiet += 1
                if self.quiet == SEPARATE_AFTER_QUIET:
                    self.onset = None
                    self.voiced = 0

    def supersedes(self, origin: int | None) -> bool:
        return origin is not None and self.latest > origin


def deferred_result(origin: int, frame: int, reason: str = 'new_user_turn') -> dict:
    return {'type': 'input.deferred', 'role': 'tool', 'tool_call_frame': origin,
            'frame': frame, 'reason': reason}

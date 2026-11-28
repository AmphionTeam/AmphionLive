"""Backend results wait while the user is talking.

A tool event (``input.text`` role ``tool``: the agent's progress or result) that arrives while the user is still
speaking used to go into the Thinker before the next frame. The model then answered the event and lost the user's
words: a request said over the end of a task was dropped. ``ToolHold`` keeps such events until the user has been
quiet for ``quiet_ms`` (or at most ``max_hold_ms``), so the model reads the user's words first.
"""
from __future__ import annotations

import numpy as np

from amphionlive1.speech import SpeechBlocks, listening



def add_tool_hold_argument(parser):
    parser.add_argument('--hold-tool-while-speaking-ms', type=int, default=600,
                        help='hold backend (tool) events until the user has been quiet this long; 0 reads them at '
                             'once (default: %(default)s)')


class ToolHold:
    def __init__(self, quiet_ms: int = 600, max_hold_ms: int = 6000, detector=None):
        self.quiet = quiet_ms / 1000
        # Whether a packet carries the user's speech: Silero with an energy floor (speech.py), or ``detector(pcm)``.
        self.detector = detector
        self.speech = None
        self.max_hold = max_hold_ms / 1000
        self.last_voice = None
        self.held: list = []
        self.held_since = None

    def audio(self, pcm: np.ndarray, now: float) -> None:
        """One packet of microphone audio (float, -1..1) as it arrives."""
        if self.quiet <= 0 or not len(pcm):
            return
        if self.detector is not None:
            voiced = self.detector(pcm)
        else:
            if self.speech is None:
                self.speech = SpeechBlocks()
            voiced = any(listening(p, r) for p, r in self.speech.push(pcm))
        if voiced:
            self.last_voice = now

    def speaking(self, now: float) -> bool:
        return self.quiet > 0 and self.last_voice is not None and now - self.last_voice < self.quiet

    def offer(self, item, now: float) -> bool:
        """True when ``item`` must wait; it then comes back from ``release``."""
        if not self.held and not self.speaking(now):
            return False
        if not self.held:
            self.held_since = now
        self.held.append(item)
        return True

    def release(self, now: float) -> list:
        """The held items, once the user is quiet (or they waited too long); otherwise none."""
        if not self.held or (self.speaking(now) and now - self.held_since < self.max_hold):
            return []
        items, self.held, self.held_since = self.held, [], None
        return items

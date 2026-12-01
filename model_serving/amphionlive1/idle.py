"""Drop post-reply microphone silence before encoding, on the session's model worker.

The 3 s count starts when an audible reply finishes generating (``reply.done`` eos), and again after each stretch of
user speech once the session has armed: a pause ends with speech, and the next silence can pause it again.
"""
from bisect import bisect_right
from collections import deque

import torch

from amphionlive1.speech import SpeechBlocks, listening as user_talking   # idle.listening is the model's state


SAMPLES = 1280                    # one 80 ms duplex frame at 16 kHz
VAD_SAMPLES = 320                 # 20 ms pieces for a test detector (block_has_speech)
GRACE_SAMPLES = 3 * 16000


def block_has_speech(detector, block) -> bool:
    """Whether an 80 ms block of 16 kHz float audio holds speech: any of its 20 ms pieces, by ``detector``."""
    raw = block.mul(32768).clamp(-32768, 32767).to(torch.int16).numpy().astype('<i2', copy=False).tobytes()
    return any(detector(raw[i:i + 2 * VAD_SAMPLES]) for i in range(0, len(raw) - 2 * VAD_SAMPLES + 1, 2 * VAD_SAMPLES))


class PostReplyIdle:
    def __init__(self, detector=None, *, on_wake=None):
        # Speech: Silero with an energy floor (speech.py ``listening``), over every packet so its stream has no gaps;
        # ``detector`` (a 20 ms frame classifier, tests) replaces it.
        self.speech = detector
        self.blocks = None if detector else SpeechBlocks()
        self.last_decision = (0.0, 0.0)
        self.on_wake = on_wake
        self.quiet = None         # samples of silence counted; None: not counting
        self.armed = False        # an audible reply has finished: from then on, silence after speech counts too
        self.wake = False         # an input (a backend result, typed text) arrived while paused: wake for it
        self.spoke = False
        self.paused = False
        self.tail = torch.empty(0)
        self.preroll = deque(maxlen=2)
        self.captured = 0
        self.accepted = 0
        self.dropped = 0
        self.offsets = []         # compressed model frame -> cumulative omitted frames

    def observe(self, events):
        for event in events:
            kind = event['type']
            if kind == 'reply.started':
                # The last admitted encoder chunk may still open a reply (e.g. burst input).
                # Its Talker needs the audio clock even when the following packets are silent.
                if self.paused:
                    self.tail = torch.cat([*self._resume(), self.tail])
                self.quiet, self.spoke = None, False
            elif kind == 'audio':
                self.spoke = True
            elif kind == 'reply.done':
                self.quiet = None
                if event['reason'] == 'eos' and (self.spoke or event.get('audio_suppressed') == 'repeat'):
                    # From the end of generation, not of playback (the audio still queued on the client).
                    self.quiet, self.armed = 0, True
                self.spoke = False
            if 'frame' in event and self.offsets:
                index = bisect_right(self.offsets, (event['frame'], float('inf'))) - 1
                if index >= 0:
                    event['capture_frame'] = event['frame'] + self.offsets[index][1]

    def _voice(self, block, fresh, index, count) -> bool:
        """Whether ``block`` (the ``index``-th of ``count`` this packet) holds the user's speech."""
        if self.blocks is None:
            return block_has_speech(self.speech, block)
        # The detector's blocks follow the raw stream, ours carry a tail: match them from the end of this packet.
        decision = fresh[max(0, len(fresh) - count + index)] if fresh else self.last_decision
        return user_talking(*decision)

    def _resume(self):
        self.offsets.append((self.accepted // SAMPLES, self.dropped))
        held = list(self.preroll)
        self.preroll.clear()
        self.paused = False
        return held

    def inserted(self):
        """An input for the model: a backend result or typed text. While paused it wakes the session on the next packet
        (a result must not wait for the user to speak); either way nothing counts until the model has answered."""
        if self.paused:
            self.wake = True
        self.quiet = None  # let a newly submitted request complete, even if its response takes time

    def admit(self, pcm, can_pause):
        """Return admitted audio, preserving cache order and at most 160 ms of wake pre-roll."""
        self.captured += pcm.numel()
        fresh = self.blocks.push(pcm) if self.blocks is not None else None
        if fresh:
            self.last_decision = fresh[-1]
        if self.tail.numel():
            pcm = torch.cat((self.tail, pcm))
            self.tail = torch.empty(0)
        if self.paused and self.wake:
            self.wake = False
            if self.on_wake:
                self.on_wake()
            held = self._resume()
            self.accepted += len(held) * SAMPLES + pcm.numel()
            return torch.cat([*held, pcm]) if held else pcm
        if self.quiet is None and not self.paused and not self.armed:
            self.accepted += pcm.numel()
            return pcm
        parts = []
        whole = pcm.numel() // SAMPLES * SAMPLES
        count = whole // SAMPLES
        for offset in range(0, whole, SAMPLES):
            block = pcm[offset:offset + SAMPLES]
            voice = self._voice(block, fresh, offset // SAMPLES, count)
            if voice:
                if self.paused:
                    if self.on_wake:
                        self.on_wake()
                    held = self._resume()
                    parts.extend(held)
                    self.accepted += len(held) * SAMPLES
                # Speech: the count starts over once it ends (re-arming after a wake), if this session armed.
                self.quiet = 0 if self.armed else None
                parts.append(pcm[offset:])
                self.accepted += pcm.numel() - offset
                break
            if self.paused or (self.quiet is not None and self.quiet >= GRACE_SAMPLES and can_pause):
                self.paused = True
                self.dropped += int(len(self.preroll) == self.preroll.maxlen)
                self.preroll.append(block.clone())
            else:
                if self.quiet is not None:   # None: a reply or a newly read input is under way, nothing counts
                    self.quiet += SAMPLES
                parts.append(block)
                self.accepted += SAMPLES
        else:
            self.tail = pcm[whole:].clone()
        return torch.cat(parts) if parts else pcm[:0]


def listening(session):
    """Only a closed listening slot may freeze. Inserts received while asleep wait for speech."""
    return (session.reply is None and not session.is_open and not session.in_header and not session.consumed
            and session.prev == session.tok_pad and not getattr(session, 'tool', None)
            and not getattr(session, 'forced_speech', None) and not getattr(session, 'prefill_queue', None)
            and not getattr(session, 'pending', None) and not getattr(session, 'inserts', None)
            and not session.backlog_frames)

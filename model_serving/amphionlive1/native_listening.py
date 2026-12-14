"""An independent listening cache over the same model, never an ASR/VAD or a second set of weights.

While the reply is speaking, its text carrier can dominate the shared decoder state. This lane keeps
the assistant onset but reads physical audio on closed slots. Its calibrated native yield head may
promote that complete listening state before the normal yield marker is consumed. No audio is replayed.
"""
from __future__ import annotations

import math


class NativeListening:
    def __init__(self, thinker, *, threshold: float, window: int = 3, resume_pad_bias: float = -3.5,
                 settling_frames: int = 4):
        if (not math.isfinite(threshold) or not 0 < threshold < 1 or window < 1
                or not math.isfinite(resume_pad_bias) or not 0 <= settling_frames <= 32):
            raise ValueError('invalid native listening yield calibration')
        self.thinker, self.threshold, self.window = thinker, float(threshold), int(window)
        self.resume_pad_bias = float(resume_pad_bias)
        self.settling_frames = int(settling_frames)
        self.states = {}
        self.promotions = 0

    def invalidate(self, row):
        self.states.pop(row, None)

    def move_row(self, src, dst):
        self.thinker.move_row(src, dst)
        self.invalidate(dst)
        state = self.states.pop(src, None)
        if state is not None:
            self.states[dst] = state

    def prepare(self, main, rows, kinds):
        listening = []
        for row, (session, kind) in zip(rows, kinds):
            reply, r = session.reply, session.row
            speaking = (kind == 'frame' and not session.consumed and reply is not None
                        and not reply.get('playback_drained') and reply['rid'] not in session.yielded_rids
                        and (session.talker is not None or not reply['text_finished']))
            if not speaking:
                self.invalidate(r)
                continue
            key = (session.sid, reply['rid'])
            if self.states.get(r, {}).get('key') != key:
                self.thinker.restore(r, main.snapshot(r))
                self.states[r] = {'key': key, 'recent': [], 'frames': 0}
            listening.append(dict(row, closed=True, yield_in=False, bias=0.0))
        return listening

    def step(self, main, rows, n_rows):
        if not rows:
            return {}
        _, _, _, probabilities, _ = self.thinker.step(rows, n_rows)
        decisions = {}
        for row in rows:
            r = row['row']
            probability = float(probabilities[r])
            if not math.isfinite(probability) or not 0 <= probability <= 1:
                raise ValueError('invalid native listening probability')
            state = self.states[r]
            state['frames'] += 1
            settling = state['frames'] <= self.settling_frames
            # Keep every audio frame in the cache, but do not accumulate reply-onset residuals as a new turn.
            # This finishes before the first normal speech patch; it never waits for an external speech gate.
            state['recent'] = [] if settling else (state['recent'] + [probability])[-self.window:]
            score = 1 - math.prod(1 - p for p in state['recent'])
            fires = score >= self.threshold
            decisions[r] = {'probability': probability, 'score': score, 'fires': fires,
                            'threshold': self.threshold, 'window': self.window, 'settling': settling}
            if fires:
                main.restore(r, self.thinker.snapshot(r))
                self.promotions += 1
                self.invalidate(r)
        return decisions

    def status(self):
        return {'threshold': self.threshold, 'window': self.window, 'promotions': self.promotions,
                'resume_pad_bias': self.resume_pad_bias, 'authoritative': True,
                'settling_frames': self.settling_frames}

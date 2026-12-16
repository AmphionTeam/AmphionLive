"""Native AmphionLive Thinker decoding for the VoiceControl display model.

A single stream owns the causal cache. Incoming audio continues to update the
yield head while a worker writes tokens. No artificial audio slots are inserted.
"""
from __future__ import annotations

import queue
import re
import threading


class Decoder:
    # START vs PAD only. No bias applies to generated text or tool tokens.
    start_margin = 0.0

    def __init__(self, thinker, header, limit):
        self.thinker, self.header, self.limit = thinker, header, limit
        self.embed = thinker.causal.get_input_embeddings()
        model = thinker.model
        self.start, self.end, self.pad = model.im_start, model.im_end, model.pad_id
        self.decision = thinker.causal.lm_head.weight[[self.start, self.pad]]

    def step(self, ids, *, first=False):
        import torch
        tokens = torch.tensor([ids], device=self.thinker.device)
        return self.thinker.prefill(0, self.embed(tokens), first=first)

    def _slot(self, token, audio=None, consumed=False):
        row = dict(row=0, token=token, yield_in=consumed, user=audio, bias=0.0,
                   closed=audio is not None and not consumed and token != self.end)
        tokens, _, margins, _, hidden = self.thinker.step([row], n_rows=1)
        return tokens[0], margins[0], hidden[0]

    def physical(self, audio, previous, consumed):
        # The training target at a frame boundary is binary, even if an unrelated
        # vocabulary token wins the unrestricted argmax. PAD wins a tie.
        best, margin, hidden = self._slot(previous, audio, consumed)
        if consumed or margin >= self.start_margin:
            return hidden, False
        if best == self.start:
            return hidden, True
        import torch
        logits = torch.nn.functional.linear(hidden, self.decision)
        # The best non-PAD token can be unrelated to START. Compare the
        # two actual frame logits before changing a decision.
        return hidden, float(logits[1].float() - logits[0].float()) < self.start_margin

    def replay(self, previous, frames):
        # The first END input is open. Subsequent silence slots are closed.
        # These audio frames have already advanced the independent yield state.
        if previous == self.end and frames:
            self._slot(previous, frames[0])
            frames = frames[1:]
        if len(frames) > 5:
            self.thinker.replay_user_frames(0, self.pad, frames)
        else:
            for audio in frames:
                self._slot(self.pad, audio)

    def generate(self, stop):
        for token in self.header:
            if stop.is_set():
                return
            output = self._slot(token)[0]
        for i in range(self.limit):
            if stop.is_set():
                return
            yield output
            if output == self.end or stop.is_set() or i + 1 == self.limit:
                return
            output = self._slot(output)[0]


class Writer:
    """A cancellable unpaced text/XML stream with a separate physical frame clock."""

    def __init__(self, model, decode, parse, *, threshold=0.5, progress_names=()):
        if model.audio_yield_head is None or model.audio_yield_head.null_hidden is None:
            raise ValueError("VoiceControl needs the learned null yield state")
        if not 0 < threshold < 1:
            raise ValueError("Invalid yield threshold")
        self.model, self.decode, self.parse = model, decode, parse
        self.threshold = threshold
        self.progress_names = frozenset(progress_names) - {"memory"}
        self.events = queue.SimpleQueue()
        self.lock = threading.Lock()
        self.active = self.history = None
        self.frame = 0

    def _score(self, hidden, raw, null):
        import torch
        from amphionlive1.yield_head import yield_logits

        if null:
            hidden = self.model.audio_yield_head.null_hidden
        if hidden is None or hidden.ndim != 1 or raw.ndim != 1:
            raise ValueError("Expected one Thinker state and one encoder frame")
        logits, self.history = yield_logits(self.model, hidden, raw, audio_history=self.history,
                                            drop=torch.tensor(null, device=hidden.device), return_history=True)
        return float(logits.float().sigmoid())

    def audio_frame(self, index, raw, hidden=None, *, only_if_writing=False, generation_boundary=False):
        with self.lock:
            if index != self.frame:
                raise ValueError("Out-of-order audio frame")
            stop = self.active
            if only_if_writing and stop is None:
                return None
            prob = self._score(hidden, raw, stop is not None or generation_boundary)
            self.frame += 1
            if stop is not None and prob >= self.threshold:
                stop.set()
                self.active = None
                self.events.put(dict(type="yield", frame=index, prob=prob))
            return prob

    def start(self, generate):
        with self.lock:
            if self.active is not None:
                raise RuntimeError("Concurrent reply generation")
            self.active = threading.Event()
            worker = threading.Thread(target=self._write, args=(generate, self.active), daemon=True)
            worker.start()
            return worker

    def _send(self, stop, kind, **payload):
        # Parsing or decoding can race a yield. Don't publish stale tokens or actions.
        with self.lock:
            if self.active is not stop or stop.is_set():
                return False
            self.events.put(dict(type=kind, **payload))
            if kind == "reply.done":
                self.active = None
            return True

    def _write(self, generate, stop):
        begin, end = self.model.tool_call_ids
        text, shown, call = [], "", None
        try:
            for token in generate(stop):
                if stop.is_set():
                    return
                if token in (self.model.im_start, self.model.pad_id):
                    raise ValueError("Unexpected boundary in reply")
                if call is not None:
                    if token in (begin, self.model.im_end):
                        raise ValueError("Incomplete tool call")
                    call.append(token)
                    # The first complete, registered function header can light
                    # up the orb. No arguments, call ID or permission to run
                    # exist until the entire call passes the normal parser.
                    if check_header and token != end and 4 <= len(call) <= 24:
                        match = re.match(r"<tool_call>\s*<function=([a-z][a-z0-9_]*)>", self.decode(call))
                        if match:
                            check_header = False
                            if match[1] in self.progress_names and not self._send(stop, "tool_call.started"):
                                return
                    if token == end:
                        parsed = self.parse(self.decode(call))
                        if parsed is not None and not self._send(stop, "tool_call", call=parsed):
                            return
                        call = None
                elif token in (self.model.im_end, begin):
                    if text and self.decode(text) != shown:
                        raise ValueError("Incomplete text")
                    if token == self.model.im_end:
                        self._send(stop, "reply.done", reason="end")
                        return
                    call = [token]
                    check_header = bool(self.progress_names)
                elif token == end:
                    call = [token]
                    raise ValueError("Unexpected tool terminator")
                else:
                    text.append(token)
                    decoded = self.decode(text).rstrip("\ufffd")
                    if not decoded.startswith(shown):
                        raise ValueError("Unstable decoding")
                    if decoded != shown and not self._send(stop, "reply.text", delta=decoded[len(shown):]):
                        return
                    shown = decoded
            raise ValueError("Unterminated reply")
        except Exception as exc:
            if call is not None:
                self._send(stop, "tool_call.rejected", reason=type(exc).__name__)
            self._send(stop, "reply.done", reason="error", error=type(exc).__name__)

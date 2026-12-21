"""CPU replay of the About incident's timing, with a deterministic Thinker and Talker."""
from collections import deque
from queue import Queue
from types import SimpleNamespace
import time

import pytest
import torch

from amphionlive1 import batched_engine
from amphionlive1.batched_engine import BatchedSession, Engine
from amphionlive1.batched_server import BatchedServer
from amphionlive1.tool_hold import ToolHold
from amphionlive1.tool_turn import SpokenTurns


class Replay:
    def __init__(self, monkeypatch, inline):
        self.now = 0.
        monkeypatch.setattr(batched_engine, 'time',
                            SimpleNamespace(monotonic=lambda: self.now, time=time.time))
        monkeypatch.setattr(batched_engine, 'mimo_decode',
                            lambda model, ids, **_: next(item for item in ids if isinstance(item, str)))
        self.events, self.prefilled, self.packets = [], [], []
        self.hold = ToolHold(until_answered=True)
        self.s = s = object.__new__(BatchedSession)
        s.sid, s.row, s.f, s.ready, s.closed = 1, 0, 0, True, False
        s.emit = self._record
        s.idle = s.tool = s.reply = s.speech_after_prefill = None
        s.is_open = s.in_header = s.consumed = False
        s.result_frames, s.result_wait, s.max_tool_tokens = 20, None, 512
        s.prefill_queue, s.inserts = deque(), deque()
        s.prev, s.tok_pad, s.im_start, s.im_end, s.tool_open, s.tool_close = 0, 0, 1, 2, 3, 4
        s.spoken_turns, s.inline_read_help = SpokenTurns(), inline
        s.model = s.layout = s.encoder = SimpleNamespace(frames=[None] * 1500)
        s.frame_ready_at, s.last_audio_at = [], 0
        s.talker = SimpleNamespace(poll=lambda: [self.packets.pop(0)] if self.packets else [],
                                   send=lambda _: None)
        s.playback_edits = True
        s.yielded_rids, s.draining = set(), set()
        self.engine = e = object.__new__(Engine)
        e.sessions, e.rows, e.inbox = {1: s}, [s], Queue()
        e.prefill_chunk, e.header_tail, e.long = 64, True, None
        e.layout = SimpleNamespace(message_ids=lambda role, text: [text])
        e.encoder = SimpleNamespace(run=lambda _: None)
        e.thinker = SimpleNamespace(pos=[0], max_len=3000)
        e._prefill_ids = lambda row, ids, first: self.prefilled.extend(ids)
        self.server = object.__new__(BatchedServer)
        self.server.engine = e
        self.inline = inline

    def _record(self, events):
        for event in events:
            self.events.append(dict(event, t=self.now))
            self.hold.observe(event, self.now)
        self.events.extend(dict(event, t=self.now) for event in self.hold.events())

    def lookup(self, topic, frame, when):
        self.now = when
        s = self.s
        s.f = frame + 1
        text = f'<tool_call><function=read_help><parameter=topic>{topic}</parameter></function></tool_call>'
        s.tool = {'call': [s.tool_open, text], 'last': 45, 'f': frame, 'fires': False, 'tool_only': True}
        self._record(s.tool_output(s.tool_close))
        closed = []
        while s.tool is not None:
            closed.append(s.tool['forced'][0])
            s.tool_output(s.tok_pad)
        if self.inline:
            assert closed == [s.tool_close, s.im_end]
            assert not s.wants_step()

    def receipt(self, text, origin, when, *, inline=True):
        self.now = when
        frame = {'type': 'input.text', 'role': 'tool', 'text': text}
        if inline:
            frame.update(inline_read_help=True, tool_call_frame=origin)
        self._record([dict(frame, type='client.input.text')])
        self.server._input_text(1, frame, self.hold, self.inline, when)
        self._record([])

    def prefill(self):
        self.engine._drain(0)
        self.engine._prefill_one()

    def reply(self, rid, start, end=None):
        """Scripted model output, passed through the worker's real Talker event path."""
        s = self.s
        assert s.wants_step()
        self.now = start
        self._record([{'type': 'reply.started', 'frame': s.f}])
        s.reply = {'rid': rid, 'ids': [self.prefilled[-1] if self.prefilled else 'unanswered'], 'start_f': s.f}
        self.packets.append(('audio', rid, s.f, torch.full((3840,), 0.125)))
        self._record(s.talker_events())
        if end is not None:
            self.now = end
            self.packets.append(('done', rid, 'eos'))
            self._record(s.talker_events())
            for item in self.hold.release(end):
                self.engine.insert(1, *item)
            self._record([])

    def verify(self, replies):
        assert sum(e['type'] == 'reply.started' for e in self.events) == replies
        assert sum(e['type'] == 'audio.segment' for e in self.events) == replies
        track = torch.cat([e['pcm48k'] for e in self.events if e['type'] == 'audio'])
        assert len(track) == replies * 3840
        assert torch.count_nonzero(track) == len(track)
        print(' | '.join(f"{e['t']:.3f} {e['type']}" for e in self.events if e['type'] != 'audio'))


@pytest.mark.parametrize('topic, frame, call_at, receipt_at, first, done, second', [
    ('dataset', 96, 8.078, 8.092, 8.482, 18.366, None),
    ('duplex', 274, 22.328, 22.369, 22.891, 27.163, 28.184),
    ('open_source', 498, 40.239, 40.254, 40.482, 45.414, 46.071),
    ('benchmarks', 981, 80.838, 80.887, 81.057, 85.954, 86.482),
])
@pytest.mark.parametrize('inline', [False, True], ids=['legacy', 'inline'])
def test_recorded_lookup_order(monkeypatch, topic, frame, call_at, receipt_at, first, done, second, inline):
    r = Replay(monkeypatch, inline)
    r.lookup(topic if inline or topic != 'open_source' else 'privacy', frame, call_at)
    if second is not None:
        r.hold.user_turn(call_at - 1)
    r.receipt(topic, frame, receipt_at, inline=inline)
    if not inline:
        r.s.f = r.s.frames_ready
    r.prefill()
    assert r.prefilled == ([topic] if inline or second is None else [])
    r.s.encoder.frames.append(None)
    r.reply(1, first, done)
    if not inline and second is not None:
        r.s.f = r.s.frames_ready
        r.prefill()
        assert r.prefilled == [topic]
        r.s.encoder.frames.append(None)
        r.reply(2, second)
    elif inline:
        r.receipt(topic, frame, done + .1)
        r.prefill()
        assert r.prefilled == [topic]
        assert r.events[-1]['type'] == 'input.deferred'
    r.verify(2 if not inline and second is not None else 1)


def test_interrupted_reproduction_does_not_replay_over_model_specs(monkeypatch):
    r = Replay(monkeypatch, True)
    r.lookup('reproduce', 721, 60.037)
    r.receipt('reproduce', 721, 60.083)
    r.prefill()
    r.reply(1, 60.258)
    r.now = 65.489
    r.s.spoken_turns.observe([(1, .05)] * 8, 790, True)
    r.s.yielded_rids.add(1)
    r._record([{'type': 'yield'}])
    r.packets.append(('audio', 1, 793, torch.ones(3840)))
    r._record(r.s.talker_events())
    r.lookup('models', 825, 68.200)
    r.receipt('reproduce', 721, 68.210)
    r.prefill()
    assert r.events[-1]['reason'] == 'new_user_turn'
    assert not r.s.wants_step()
    r.receipt('AmphionLive-1.0: 0.6B, 1.7B, 4B, 9B', 825, 68.235)
    r.prefill()
    assert r.prefilled == ['reproduce', 'AmphionLive-1.0: 0.6B, 1.7B, 4B, 9B']
    r.reply(2, 68.561, 75.243)
    r.verify(2)


def test_pending_lookup_yields_to_new_user_input_and_times_out(monkeypatch):
    r = Replay(monkeypatch, True)
    r.lookup('reproduce', 40, 1.)
    r.s.spoken_turns.observe([(1, .05)] * 8, 42, True)
    r.s.expire_read_help(1.8)
    assert r.s.wants_step()
    r.receipt('reproduce', 40, 1.85)
    r.prefill()
    assert r.events[-1]['reason'] == 'new_user_turn'

    r.lookup('models', 60, 2.)
    r.receipt('models', 60, 2.1)
    r.server._input_text(1, {'role': 'user', 'text': 'new question', 'respond': True}, r.hold, True, 2.2)
    r.prefill()
    assert not r.prefilled
    assert any(e.get('reason') == 'new_user_turn' and e.get('tool_call_frame') == 60 for e in r.events)

    r.lookup('duplex', 80, 3.)
    r.s.expire_read_help(4.)
    assert r.s.wants_step()
    r.receipt('duplex', 80, 6.001)
    r.prefill()
    assert r.events[-1]['reason'] == 'no_pending_call'


def test_delegation_still_waits_for_the_new_turn(monkeypatch):
    r = Replay(monkeypatch, True)
    r.hold.observe({'type': 'tool_call', 'name': 'delegate'}, 5.)
    r.hold.user_turn(6.)
    r.receipt('result done\nbackground result', None, 6.2, inline=False)
    r.prefill()
    assert r.hold.held and not r.prefilled
    r.reply(1, 6.6, 7.4)
    r.s.f = r.s.frames_ready
    r.prefill()
    assert r.prefilled == ['result done\nbackground result']


def test_same_lookup_can_arrive_after_model_resumes(monkeypatch):
    r = Replay(monkeypatch, True)
    r.lookup('benchmarks', 233, 19.730)
    r.s.expire_read_help(20.731)
    assert r.s.wants_step()  # the microphone and model are no longer held
    r.receipt('wrong frame', 231, 21.)
    r.prefill()
    assert not r.prefilled
    r.receipt('benchmarks', 233, 21.900)
    r.prefill()
    r.receipt('duplicate', 233, 21.901)
    r.prefill()
    assert r.prefilled == ['benchmarks']
    assert r.events[-1]['reason'] == 'no_pending_call'


@pytest.mark.parametrize('changed', ['speech', 'typed', 'reply', 'tool'])
def test_late_lookup_cannot_displace_another_turn(monkeypatch, changed):
    r = Replay(monkeypatch, True)
    r.lookup('benchmarks', 233, 19.730)
    r.s.expire_read_help(20.731)
    if changed == 'speech':
        r.s.spoken_turns.observe([(1, .05)] * 8, 236, False)
    elif changed == 'typed':
        r.server._input_text(1, {'role': 'user', 'text': 'new question', 'respond': True}, r.hold, True, 21.)
    elif changed == 'reply':
        r.reply(1, 21.)
    else:
        r.lookup('models', 242, 21.)
    r.receipt('benchmarks', 233, 21.900)
    r.prefill()
    assert 'benchmarks' not in r.prefilled
    if changed == 'tool':
        r.receipt('models', 242, 21.95)
        r.prefill()
        assert r.prefilled == ['models']

"""Pending tool speech follows the user turn that requested it."""
from collections import deque
from queue import Queue
from types import SimpleNamespace

import pytest

from amphionlive1.batched_engine import BatchedSession, Engine
from amphionlive1.tool_turn import SpokenTurns, tool_origin


def test_follow_up_and_late_results_are_classified_by_the_source_call():
    turns = SpokenTurns()
    turns.observe([(1, .05)] * 10, 42, False)
    turns.observe([(0, 0)] * 43, 52, False)
    turns.observe([(1, .05)] * 5, 95, True)
    turns.observe([(1, .05)] * 11, 100, False)
    assert turns.latest == 95
    assert turns.supersedes(86)
    assert not turns.supersedes(149)
    assert not turns.supersedes(None)
    # The same utterance can continue after the model has already issued its call.
    turns.observe([(1, .05)] * 50, 111, False)
    assert not turns.supersedes(149)


def test_short_acknowledgements_and_quiet_echo_do_not_displace_a_result():
    turns = SpokenTurns()
    turns.observe([(1, .015)] * 12, 90, True)
    turns.observe([(1, .05)] * 4 + [(0, 0)] * 4 + [(1, .05)] * 4, 102, False)
    assert not turns.supersedes(86)


def test_tool_origin_is_optional_and_rejects_invalid_metadata():
    assert tool_origin({'role': 'tool'}) is None
    assert tool_origin({'role': 'tool', 'tool_call_frame': 0}) == 0
    for origin in (-1, True, '86', 1.5):
        with pytest.raises(ValueError):
            tool_origin({'role': 'tool', 'tool_call_frame': origin})
    with pytest.raises(ValueError):
        tool_origin({'role': 'user', 'tool_call_frame': 86})


def test_batched_worker_rechecks_queued_result_before_prefill_and_forced_speech():
    s = object.__new__(BatchedSession)
    s.sid, s.row, s.f = 1, 0, 150
    s.tool = s.encoder = s.idle = s.speech_after_prefill = None
    s.prefill_queue, s.inserts = deque(), deque()
    s.closed, s.result_frames, s.result_wait = False, 20, None
    s.im_start, s.im_end, s.tool_open, s.tool_close, s.tok_pad = range(5)
    s.spoken_turns = SpokenTurns()
    events, history, prefills = [], [], []
    s.emit = events.extend
    engine = object.__new__(Engine)
    engine.sessions, engine.rows, engine.inbox = {1: s}, [s], Queue()
    engine.prefill_chunk, engine.header_tail = 64, True
    engine.layout = SimpleNamespace(message_ids=lambda role, text: [text], ids=lambda text: [text])
    engine.long = SimpleNamespace(on_insert=lambda session, role, text, frame: history.append(text))
    engine.thinker = SimpleNamespace(pos=[0], max_len=1000)
    engine._prefill_ids = lambda row, ids, first: prefills.extend(ids)

    engine.insert(1, 'tool', 'result done\nvoice', 'voice', 86)
    engine._drain(0)
    assert not events
    s.spoken_turns.observe([(1, .05)] * 12, 95, True)
    engine._prefill_one()
    assert [e['type'] for e in events] == ['input.deferred']
    assert events[0]['tool_call_frame'] == 86
    assert not prefills and not history and s.result_wait is None

    engine.insert(1, 'tool', 'result done\nlanguage', 'language', 149)
    engine._drain(0)
    engine._prefill_one()
    assert history == prefills == ['result done\nlanguage']
    assert list(s.forced_speech) == [s.im_start, 'language', s.im_end]
    assert [e['type'] for e in events] == ['input.deferred', 'input.read']
    assert s.result_wait == 0


def test_single_worker_checks_audio_before_reading_a_queued_result():
    import torch
    from amphionlive1.server import Server

    server = object.__new__(Server)
    server.args = SimpleNamespace(hold_tool_while_speaking_ms=0, verbose=False)
    server.recorder = server.long = server.talker = None
    server.send_delays = []
    queue, events, read = Queue(), Queue(), []
    turns = SpokenTurns()
    s = SimpleNamespace(spoken_turns=turns, f=150, idle=None, close=lambda: [],
                        insert=lambda role, text: read.append(text))
    def push_audio(pcm, on_frame, before_frames):
        turns.observe([(1, .05)] * 12, 95, True)
        before_frames()
    s.push_audio = push_audio
    for origin, text in ((86, 'voice'), (149, 'language')):
        queue.put(('insert', 'tool', text, origin, False))
    queue.put(('audio', torch.zeros(1280), 0.0))
    queue.put(('close',))
    loop = SimpleNamespace(call_soon_threadsafe=lambda fn, value: fn(value))
    server._work_inner(s, queue, loop, events)
    decisions = [e for e in events.queue if e['type'].startswith('input.')]
    assert [e['type'] for e in decisions] == ['input.deferred', 'input.read']
    assert read == ['language']


def test_writing_a_tool_call_tells_the_talker_and_passes_its_audio_on():
    class Talker:
        def __init__(self):
            self.sent, self.out = [], []

        def send(self, message):
            self.sent.append(message)

        def poll(self):
            out, self.out = self.out, []
            return out

    s = object.__new__(BatchedSession)
    s.talker = Talker()
    s.tok_pad, s.im_start, s.im_end, s.tool_open, s.tool_close = 0, 1, 2, 3, 4
    s.max_tool_tokens = 512
    s.reply = {'rid': 7, 'ids': [10, 11]}
    s.draining, s.yielded_rids = set(), set()
    s.playback_edits, s.last_audio_rid = False, 7
    s.tool = {'call': [3], 'last': 3, 'f': 40, 'fires': False}
    s.talker.out = [('audio', 7, 42, 'pcm')]
    assert s.tool_output(50) == [{'type': 'audio', 'frame': 42, 'pcm48k': 'pcm'}]
    assert [m[0] for m in s.talker.sent] == ['tool_wait']
    s.talker.out = [('audio', 7, 44, 'pcm2')]
    assert s.tool_output(51) == [{'type': 'audio', 'frame': 44, 'pcm48k': 'pcm2'}]
    assert len(s.talker.sent) == 1          # told once per call

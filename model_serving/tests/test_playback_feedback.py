"""Replay a real run-ahead Talker and the two native yield decisions, without model weights."""
import time
from queue import Queue
from types import SimpleNamespace

import pytest
import torch

from amphionlive1 import engine, talker
from amphionlive1.batched_engine import BatchedSession, Engine
from amphionlive1.playback import finish_samples, spoken_units
from test_reply_overlap import worker
from test_talker_initial_silence import playback_worker
from test_talker_run_ahead import ahead


@pytest.fixture(params=[engine.LiveDuplexSession, BatchedSession])
def playback(monkeypatch, request):
    s = object.__new__(request.param)
    s.playback_feedback = True
    s.sid, s.f, s.rid = 1, 0, 7
    s.model = SimpleNamespace(user_lag=0, mimo_tokenizer=SimpleNamespace(decode=lambda ids, **kw: ''.join(ids)))
    s.reply = {'rid': 7, 'ids': ['A'], 'text_finished': True}
    s.playback_turn = s.last_reply_start = None
    s.draining, s.yielded_rids = set(), set()
    s.reply_overlap = 'queue'
    w, _ = worker(monkeypatch)
    w.run_ahead_frames, w.deferred = 20, []
    s.talker = talker.LocalTalker(w)
    s.poll = s.talker_events if isinstance(s, BatchedSession) else s._talker_events
    s._tell('start', 7, 0)
    s._tell('token', 7, 'A', torch.zeros(2))
    s._tell('frame', 0)
    return s


def synthesize(s, *, due=True):
    s._tell('finished', 7)
    w = s.talker.worker
    s.talker.out.extend(ahead(w))
    s.f = w.deferred[0][0]
    if due:
        s._tell('frame', s.f)
    return s.poll()


def peak(s, monkeypatch, *, opened=False, start=False):
    # A scripted 0.945 yield peak and three qualifying speech blocks, with the real gate and reply lifecycle.
    s.consumed = s.in_header = s.replay_barge_in = False
    s.is_open = opened
    s.trace = s.bias_window = s.tool_open = None
    s.prev = s.tok_pad = s.force_yield_blocks = s.start_pad_bias = 0
    s.im_start, s.im_end, s.header_tail = 1, 2, [3] if start else []
    s.yield_window, s.yield_threshold, s.min_user_speech_frames = 3, .25, 3
    s.recent, s.yield_pending, s.block_rms = [], False, [.1] * (s.f + 1)
    s.frame_seconds = []
    s._force_reply = lambda f: start
    if isinstance(s, BatchedSession):
        s.engine = SimpleNamespace(log=lambda line: None)
        s.frame_ready_at, s.forced_speech = [], []
        return s.frame_output(0, 0, 0, .945, torch.zeros(1), .01)
    s.device, s.embed = torch.device('cpu'), torch.nn.Embedding(1, 1)
    s.pending, s.listening_trace = [], []
    s.model.project_user = lambda x: x
    s._run = lambda *args: torch.zeros(1)
    s._reply_logits = lambda h: torch.ones(1)
    s.yield_audio_history, s.yield_readout, s.yield_null_logit_penalty = None, 'real', 0
    monkeypatch.setattr(engine, 'readout_yield_logits',
                        lambda *a, **kw: (torch.logit(torch.tensor(.945)), None, None, None))
    return s._step(torch.zeros(1))


@pytest.mark.parametrize('due', [True, False])
def test_final_audio_before_or_after_clock_stays_interruptible(playback, monkeypatch, due):
    s = playback
    audio, end = synthesize(s, due=due)
    assert audio['type'] == 'audio'
    assert end == {'type': 'audio.end', 'id': '7', 'samples': 4, 'finish_samples': 4}
    assert s.reply is not None and s.release_playback() == []
    interrupted, done = peak(s, monkeypatch)
    assert interrupted['type'] == 'yield' and interrupted['audio_complete'] is True
    assert done['type'] == 'reply.done' and done['reason'] == 'yield'
    assert not s.consumed and s.replay is None and s.reply is None and not s.ack_playback('7')
    s._tell('frame', s.f + 1)
    assert s.poll() == [] and s.release_playback() == []


def test_confirmed_interruption_wins_over_simultaneous_new_header(playback, monkeypatch):
    s = playback
    synthesize(s)
    s._barge_frames = lambda *args: pytest.fail('already listening')
    events = peak(s, monkeypatch, start=True)
    assert [e['type'] for e in events] == ['yield', 'reply.done']
    assert s.prev == s.tok_pad and not s.consumed and not s.in_header and s.rid == 7


def test_open_reply_still_consumes_yield_slot_and_replays(playback, monkeypatch):
    s = playback
    s.reply['text_finished'] = False
    s.f = 4
    s._barge_frames = lambda *args: ['input']
    events = peak(s, monkeypatch, opened=True)
    assert events[0]['type'] == 'yield' and 'audio_complete' not in events[0]
    assert s.consumed and s.replay == ['input']


def test_early_ack_disarms_before_peak_but_preserves_original_clock(playback, monkeypatch):
    s = playback
    assert not s.ack_playback('7')
    synthesize(s, due=False)
    assert not s.ack_playback(7) and not s.ack_playback('6')
    assert s.ack_playback('7') and not s.ack_playback('7')
    assert s.release_playback() == []
    assert peak(s, monkeypatch) == [{'type': 'reply.done', 'frame': s.f - 1, 'reason': 'eos', 'text': 'A'}]
    assert not s.consumed and s.reply is None


def test_missing_ack_times_out_and_completes_once(playback):
    s = playback
    synthesize(s)
    assert 0 < s.playback_timeout() <= 30
    s.reply['playback_deadline'] = 0
    assert s.release_playback()[0]['reason'] == 'eos'
    assert s.playback_timeout() is None and s.release_playback() == []


def test_replacement_does_not_keep_a_phantom_draining_turn(playback):
    s = playback
    synthesize(s)
    s.recent, s.yield_pending = [.945], True
    assert s._finish_reply('next_reply')[0]['reason'] == 'next_reply'
    s.reply = {'rid': 8, 'ids': ['B'], 'text_finished': False}
    assert not s.ack_playback('7') and not s.draining and s.release_playback() == []
    assert not s.recent and not s.yield_pending


def test_scheduler_receives_ack_without_another_audio_packet():
    s = object.__new__(BatchedSession)
    s.f, s.idle, s.draining = 9, None, set()
    s.reply = {'rid': 7, 'ids': [], 'playback_deadline': time.monotonic() + 30, 'talker_done': True}
    s.model = None
    events = []
    s.emit = events.extend
    scheduler = object.__new__(Engine)
    scheduler.sessions, scheduler.inbox = {1: s}, Queue()
    scheduler.ack_playback(1, '7')
    scheduler._drain(0)
    assert [event['reason'] for event in events] == ['eos'] and s.reply is None


@pytest.mark.parametrize('expired', [True, False])
def test_single_server_receives_ack_between_packets_and_observes_completion(expired):
    from amphionlive1.server import Server

    server = object.__new__(Server)
    server.args = SimpleNamespace(hold_tool_while_speaking_ms=0, verbose=False)
    server.recorder = server.talker = None
    server.send_delays = []
    observed, idle = [], []
    server.long = SimpleNamespace(observe=observed.extend, close=lambda: [])
    s = object.__new__(engine.LiveDuplexSession)
    s.f, s.idle, s.playback_feedback = 9, SimpleNamespace(observe=idle.extend), True
    s.reply = {'rid': 7, 'ids': [], 'playback_deadline': time.monotonic() + 30, 'talker_done': True}
    if expired:
        s.reply['playback_deadline'] = 0
    s.talker = s.model = None
    work, events = Queue(), Queue()
    for marker in (() if expired else ('6', '7', '7')):
        work.put(('playback.drained', marker))
    work.put(('close',))
    loop = SimpleNamespace(call_soon_threadsafe=lambda fn, value: fn(value))
    server._work_inner(s, work, loop, events)
    assert list(events.queue) == observed == idle
    assert [event['reason'] for event in observed] == ['eos'] and s.reply is None


def test_disabled_feedback_keeps_the_old_wire_contract(playback):
    s = playback
    s.playback_feedback = False
    audio, done = synthesize(s)
    assert audio['type'] == 'audio' and done['type'] == 'reply.done' and done['reason'] == 'eos'
    assert s.reply is None and not s.ack_playback('7')


@pytest.mark.parametrize('mode', ['natural', 'retracted', 'repeat', 'cap', 'failed'])
def test_batched_worker_protects_only_a_natural_audible_end(mode):
    w, turn = playback_worker(0, 'A')
    w.deferred = []
    w.reply.update(text_finished=True, playback_feedback=True, pushed=1, mute_repeat=mode == 'repeat',
                   retracted=mode == 'retracted')
    turn.max_patches = 1 if mode == 'cap' else 500
    plan, _ = w.plan_frame(1)
    plan['ahead'] = True
    outputs = [(1, ('plan', plan))]

    def run(items):
        turn.patches += 1
        return [('eos', None if mode == 'failed' else torch.ones(4))]

    talker._flush(SimpleNamespace(run=run), outputs, [0])
    kinds = [item[0] for _, item in talker._expand(outputs)]
    if mode == 'natural':
        assert kinds == ['audio', 'audio_complete']
    else:
        assert 'audio_complete' not in kinds
    assert w.advance_clock(1)[0][:3] == ('done', 7, 'eos')


@pytest.mark.parametrize('spoken,units', [
    ("It’s ready, let's go!", 8),
    ("你好，world", 4),
    ("明天上午九点开会。", 8),
    ("one hundred twenty-five", 8),
    ("two plus two equals four", 10),
    ("…?!", 0),
])
def test_count_the_spoken_words_and_characters(spoken, units):
    assert spoken_units(spoken) == units


def test_three_seconds_of_text_is_not_a_fixed_duration():
    samples = 48000 * 6
    assert finish_samples(samples, spoken_units('word ' * 15)) == samples // 2
    assert finish_samples(samples, spoken_units('字' * 30)) == samples // 2
    assert finish_samples(samples, spoken_units('word ' * 30)) == samples // 4
    assert finish_samples(samples, spoken_units('字' * 15)) == samples
    assert finish_samples(samples, spoken_units('...')) == 0


def test_marker_counts_only_pcm_for_current_reply(playback):
    s = playback
    s.draining.add(6)
    first = torch.cat([torch.full((10,), 1e-8), torch.ones(128)])
    s.talker.out.extend([('audio', 6, 0, torch.ones(720)), ('audio', 7, 1, torch.zeros(9600)),
                         ('audio', 7, 2, first), ('audio', 7, 3, torch.zeros(192)), ('audio_complete', 7, 20)])
    events = s.poll()
    assert events[-1] == {'type': 'audio.end', 'id': '7', 'samples': 320, 'finish_samples': 240}

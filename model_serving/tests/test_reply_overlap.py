"""A reply that starts while the previous one still speaks waits for it (overlap 'queue'), after a short gap."""
import types
from types import SimpleNamespace

import torch

from amphionlive1 import engine as eng
from amphionlive1 import talker as tk
from amphionlive1.layout import DOTS_SR


class FakeTurn:
    """One reply's speech: a patch per step, its end once the text is all pushed (as DotsTurn reports 'eos')."""

    def __init__(self):
        self.done, self.patches, self.tce_pushed = False, 0, False
        self.initial_silence, self.pending, self.chunks = (), [], []
        self.released = self.yielded = False

    def step(self, token, hidden, finished):
        if finished:
            self.done = True
            return 'eos'
        self.patches += 1
        self.chunks.append(torch.ones(4))
        return 'patch'

    def push_yield(self):
        self.yielded = self.done = True

    def _release(self):
        self.released = self.done = True


class CharTokens(dict):
    """One dots token per character, with the offsets the worker pairs to Thinker states."""

    def __init__(self, text):
        super().__init__(offset_mapping=[(i, i + 1) for i in range(len(text))])
        self.input_ids = list(range(len(text)))


def worker(monkeypatch, overlap='queue'):
    monkeypatch.setattr(tk, 'mimo_decode', lambda model, ids: ''.join(ids))
    model = SimpleNamespace(dots=SimpleNamespace(tokenizer=lambda text, **kwargs: CharTokens(text)))
    w = tk.TalkerWorker.__new__(tk.TalkerWorker)
    w.model, w.g_cond, w.eos_threshold, w.number_words, w.batched = model, None, 0.8, False, None
    w.device, w.reply, w.waiting, w.log = torch.device('cpu'), None, [], None
    w.tags = None
    w.overlap, w.gap_samples = overlap, int(DOTS_SR * 0.2)
    turns = []
    def new_turn():
        # A one-session worker has exactly one batched dots LLM row.
        assert all(turn.done for turn in turns), 'dots LLM rows exhausted'
        turn = FakeTurn()
        turns.append(turn)
        return turn

    w._new_turn = new_turn
    return w, turns


def say(w, rid, f, text, *turn):
    for message in [('prepare', rid), ('start', rid, f, *turn), *[('token', rid, c, torch.zeros(2)) for c in text],
                    ('finished', rid)]:
        w.handle(message)


def run(w, frames):
    out = []
    for f in frames:
        out += w.handle(('frame', f))
    return out


def test_a_new_reply_waits_for_the_speaking_one_then_a_gap(monkeypatch):
    w, turns = worker(monkeypatch)
    say(w, 1, 0, 'abc')
    first = run(w, range(0, 6))
    assert [item[1] for item in first if item[0] == 'audio'] == [1, 1]       # reply 1 is speaking
    say(w, 2, 6, 'de')                                                       # a tool result: a second reply
    assert not turns[0].released and [r['rid'] for r in w.waiting] == [2]
    rest = run(w, range(6, 30))
    kinds = [(item[0], item[1]) for item in rest]
    # Reply 1 says its last word and ends; then the gap; then reply 2 speaks and ends.
    assert kinds.index(('done', 1)) < kinds.index(('audio', 2))
    gap = next(item[3] for item in rest if item[0] == 'audio' and item[1] == 2)
    assert gap.shape == (int(DOTS_SR * 0.2),) and not gap.any()
    assert sum(1 for k in kinds if k == ('audio', 1)) == 1                   # 'c': nothing of reply 1 was dropped
    assert ('done', 2) in kinds and w.reply is None and not w.waiting


def test_cut_keeps_the_old_behaviour(monkeypatch):
    w, turns = worker(monkeypatch, overlap='cut')
    say(w, 1, 0, 'abc')
    run(w, range(0, 6))
    say(w, 2, 6, 'de')
    assert turns[0].released and w.reply['rid'] == 2 and not w.waiting
    rest = run(w, range(6, 30))
    assert all(item[1] == 2 for item in rest)
    assert not any(item[0] == 'audio' and not item[3].any() for item in rest)   # no gap


def test_a_barge_in_stops_the_speaking_reply_and_drops_the_waiting_ones(monkeypatch):
    w, turns = worker(monkeypatch)
    say(w, 1, 0, 'abcdef')
    run(w, range(0, 6))
    say(w, 2, 6, 'de')
    dropped = w.handle(('yield', 2))                     # the frame loop yields its current reply: the newest
    assert dropped == [('done', 2, 'yield')] and len(turns) == 1 and not w.waiting
    rest = run(w, range(6, 12))
    assert ('done', 1, 'yield') in rest and turns[0].yielded
    assert not any(item[0] == 'audio' for item in rest)


def test_cancel_waiting_reply_and_close_releases_only_the_speaker(monkeypatch):
    w, turns = worker(monkeypatch)
    say(w, 1, 0, 'abc')
    say(w, 2, 1, 'de')
    say(w, 3, 2, 'fg')
    assert len(turns) == 1
    w.handle(('end', 2))
    assert [r['rid'] for r in w.waiting] == [3]
    w.release_all()
    assert turns[0].released and w.reply is None and not w.waiting
    say(w, 4, 4, 'hi')
    assert len(turns) == 2


def test_a_reply_with_nothing_said_is_not_waited_for(monkeypatch):
    w, turns = worker(monkeypatch)
    w.handle(('prepare', 1))                             # a tool-only turn: prepared, never speaks
    say(w, 2, 4, 'de')
    assert turns[0].released and w.reply['rid'] == 2 and not w.waiting


def session(monkeypatch, overlap='queue'):
    monkeypatch.setattr(eng, 'mimo_decode', lambda model, ids: 'text')
    sent = []
    s = SimpleNamespace(reply={'rid': 1, 'ids': [7], 'start_f': 4}, f=10, model=SimpleNamespace(user_lag=0),
                        reply_overlap=overlap, draining=set(), block_rms=[0.0] * 10,
                        talker=SimpleNamespace(send=sent.append, poll=lambda: s.polled))
    s._tell = lambda *message: sent.append(message)
    for name in ('_finish_reply', '_stop_draining', '_talker_events', '_user_spoke_since'):
        setattr(s, name, types.MethodType(getattr(eng.LiveDuplexSession, name), s))
    return s, sent


def test_the_engine_lets_the_previous_reply_finish_and_forwards_its_audio(monkeypatch):
    s, sent = session(monkeypatch)
    done = s._finish_reply('next_reply')
    assert done[0]['reason'] == 'next_reply' and sent == [('finished', 1)] and s.draining == {1}
    s.reply = {'rid': 2, 'ids': []}
    s.polled = [('audio', 1, 11, 'pcm1'), ('done', 1, 'eos'), ('audio', 2, 12, 'pcm2')]
    events = s._talker_events()
    assert [e['pcm48k'] for e in events] == ['pcm1', 'pcm2']     # no reply.done: reply 1 was already closed
    assert not s.draining and s.reply['rid'] == 2


def test_the_engine_cuts_when_asked_and_on_a_barge_in(monkeypatch):
    s, sent = session(monkeypatch, overlap='cut')
    s._finish_reply('next_reply')
    assert sent == [('end', 1)] and not s.draining
    s, sent = session(monkeypatch)
    s._finish_reply('next_reply')
    s._stop_draining('yield')
    s.reply, s.polled = {'rid': 2, 'ids': [8]}, [('audio', 1, 11, 'late')]
    assert sent[-1] == ('yield', 1) and s._talker_events() == []     # audio still on its way is dropped


def test_the_engine_cuts_a_reply_the_user_talked_over(monkeypatch):
    # The user spoke during reply 1 (frames 6-8): the new reply answers them, so reply 1 is cut, not queued.
    s, sent = session(monkeypatch)
    s.block_rms[6:9] = [0.1, 0.1, 0.1]
    s._finish_reply('next_reply')
    assert sent == [('end', 1)] and not s.draining
    # Speech before reply 1 started does not count.
    s, sent = session(monkeypatch)
    s.block_rms[0:3] = [0.1, 0.1, 0.1]
    s._finish_reply('next_reply')
    assert sent == [('finished', 1)] and s.draining == {1}


def test_batched_session_cuts_the_reply_the_user_talked_over(monkeypatch):
    from amphionlive1 import batched_engine

    monkeypatch.setattr(batched_engine, 'mimo_decode', lambda model, ids: 'text')
    for speech, expected in [(False, 'finished'), (True, 'end')]:
        state, sent = session(monkeypatch)
        state.yielded_rids = set()
        if speech:
            state.block_rms[6:9] = [0.1] * 3
        batched_engine.BatchedSession._finish_reply(state, 'next_reply')
        assert sent == [(expected, 1)]
        assert (1 in state.draining) != speech


def test_repeated_audio_is_silent_only_in_the_same_turn(monkeypatch):
    w, _ = worker(monkeypatch)
    first = '抱歉，我这边没有天气工具，没法查今天的天气。'
    second = first.replace('没法查', '查不了')
    say(w, 1, 0, first, 1)
    first_packets = run(w, range(4))
    say(w, 2, 4, second, 1)  # queued behind the first, like the H20 tool result
    packets = first_packets + run(w, range(4, 160))
    assert [r for kind, r, *_ in packets if kind == 'audio'] == [1] * len(first)
    assert ('done', 2, 'eos', 'repeat') in packets

    say(w, 3, 160, first, 1)  # the third copy is still silent after the queue has drained
    assert run(w, range(160, 235)) == [('done', 3, 'eos', 'repeat')]
    say(w, 4, 235, first, 4)  # a fresh user request can legitimately have the same answer
    packets = run(w, range(235, 390))
    assert sum(item[:2] == ('audio', 4) for item in packets) == len(first)


def test_streaming_prefix_and_yield_have_identical_audio_frames_with_the_guard(monkeypatch):
    def streaming(guard, second, interrupt):
        w, _ = worker(monkeypatch)
        first = '今天是十五度。'
        say(w, 1, 0, first, 1)
        run(w, range(40))
        w.handle(('start', 2, 40, 1 if guard else 2))
        for c in '今天是十':
            w.handle(('token', 2, c, torch.zeros(2)))
        early = run(w, range(40, 50))
        assert any(item[:2] == ('audio', 2) for item in early)
        if interrupt:
            w.handle(('yield', 2))
        else:
            for c in second[4:]:
                w.handle(('token', 2, c, torch.zeros(2)))
            w.handle(('finished', 2))
        events = early + run(w, range(50, 100))
        return [(item[:3], item[3].tolist() if item[0] == 'audio' else item[3:]) for item in events]

    for text, interrupt in [('今天是十六度。', False), ('今天是十五度。', False), ('今天是十五度。', True)]:
        assert streaming(True, text, interrupt) == streaming(False, text, interrupt)


def test_muting_a_known_duplicate_keeps_eos_and_the_next_reply_on_their_frames(monkeypatch):
    def schedule(turn):
        w, _ = worker(monkeypatch)
        say(w, 1, 0, '我确认了。', 1)
        run(w, range(20))
        say(w, 2, 20, '我确认了。', turn)
        say(w, 3, 21, '还需要地址。', turn)
        return [(f, item) for f in range(20, 90) for item in w.handle(('frame', f))]
    baseline, muted = schedule(2), schedule(1)
    assert not any(item[:2] == ('audio', 2) for _, item in muted)
    for kind, rid in [('done', 2), ('audio', 3), ('done', 3)]:
        assert [f for f, item in muted if item[:2] == (kind, rid)] == [
            f for f, item in baseline if item[:2] == (kind, rid)]


def test_playback_turn_follows_the_reply_clock_with_buffered_microphone(monkeypatch):
    from amphionlive1 import batched_engine

    s, sent = session(monkeypatch)
    s.last_reply_start = s.playback_turn = None
    s.block_rms = [0.0] * 30 + [0.1] * 5
    for rid, frame in enumerate((10, 20, 34), 1):
        batched_engine.BatchedSession._tell(s, 'start', rid, frame)
    assert [m[-1] for m in sent] == [1, 1, 3]


def test_silent_copy_keeps_transcript_and_rearms_idle(monkeypatch):
    from amphionlive1 import batched_engine
    from amphionlive1.idle import PostReplyIdle

    s, _ = session(monkeypatch)
    s.yielded_rids = set()
    s.polled = [('done', 1, 'eos', 'repeat')]
    events = batched_engine.BatchedSession.talker_events(s)
    assert events == [{'type': 'reply.done', 'frame': 10, 'reason': 'eos',
                       'text': 'text', 'audio_suppressed': 'repeat'}]
    idle = PostReplyIdle(detector=lambda _: False)
    idle.observe(events)
    assert idle.armed and idle.quiet == 0


def test_complete_duplicate_already_sent_can_be_retracted_only_by_an_opted_in_player(monkeypatch):
    from amphionlive1 import batched_engine

    w, _ = worker(monkeypatch)
    say(w, 1, 0, '确认收到。', 1)
    run(w, range(30))
    w.handle(('start', 2, 30, 1))
    for c in '确认收':
        w.handle(('token', 2, c, torch.zeros(2)))
    early = run(w, range(30, 40))
    assert any(item[:2] == ('audio', 2) for item in early)
    for c in '到。':
        w.handle(('token', 2, c, torch.zeros(2)))
    assert w.handle(('finished', 2)) == [('retract', 2)]
    assert w.handle(('finished', 2)) == []
    assert ('done', 2, 'eos') in run(w, range(40, 80))

    s, _ = session(monkeypatch)
    s.yielded_rids = set()
    s.reply['rid'] = 2
    s.polled = [('audio', 2, 32, 'pcm'), ('audio', 2, 34, 'more'), ('retract', 2)]
    for edits in (False, True):
        s.playback_edits, s.last_audio_rid = edits, None
        events = batched_engine.BatchedSession.talker_events(s)
        assert [e['type'] for e in events] == (['audio.segment', 'audio', 'audio', 'audio.retract']
                                                if edits else ['audio', 'audio'])
        assert [e['pcm48k'] for e in events if e['type'] == 'audio'] == ['pcm', 'more']

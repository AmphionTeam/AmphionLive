"""The talker's voice setup at the reply decision (prepare), ahead of the first word."""
from types import SimpleNamespace

from amphionlive1 import model as dx
from amphionlive1.engine import LiveDuplexSession
from amphionlive1.talker import TalkerWorker


class FakeTurn:
    def __init__(self):
        self.prepared = self.released = self.done = False

    def prepare(self):
        self.prepared = True

    def _release(self):
        self.released = True


def worker():
    w = TalkerWorker.__new__(TalkerWorker)
    w.reply, w.log = None, None
    w._new_turn = FakeTurn
    return w


def test_prepare_sets_up_the_turn_with_no_patch_due():
    w = worker()
    w.handle(('prepare', 7))
    assert w.reply['rid'] == 7 and w.reply['talker'].prepared
    assert w.reply['next_patch'] == float('inf')


def test_start_after_prepare_keeps_the_prepared_turn():
    w = worker()
    w.handle(('prepare', 7))
    turn = w.reply['talker']
    w.handle(('start', 7, 100))
    assert w.reply['talker'] is turn
    assert w.reply['next_patch'] == 101 + dx.SPEECH_DELAY_FRAMES


def test_start_without_prepare_still_prepares():
    w = worker()
    w.handle(('start', 3, 10))
    assert w.reply['talker'].prepared and w.reply['next_patch'] == 11 + dx.SPEECH_DELAY_FRAMES


def test_a_new_reply_releases_a_prepared_one():
    w = worker()
    w.handle(('prepare', 1))
    first = w.reply['talker']
    w.handle(('prepare', 2))
    assert first.released and w.reply['rid'] == 2


def engine_with_talker():
    sent = []
    session = LiveDuplexSession.__new__(LiveDuplexSession)
    session.talker = SimpleNamespace(send=sent.append)
    return session, sent


def test_engine_prepares_at_the_decision_and_holds_the_start():
    session, sent = engine_with_talker()
    session._tell('start', 5, 40)
    assert sent == [('prepare', 5)]
    session._tell('token', 5, 11, None)
    assert sent[1:] == [('start', 5, 40), ('token', 5, 11, None)]


def test_a_tool_only_reply_ends_its_prepared_turn_silently():
    session, sent = engine_with_talker()
    session._tell('start', 5, 40)
    session._tell('finished', 5)
    assert sent == [('prepare', 5), ('end', 5)]


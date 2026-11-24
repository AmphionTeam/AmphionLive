"""Reply allocation at decision must preserve V2 prefix-plus-first-token decoding."""
from types import SimpleNamespace

from amphionlive1 import model as dx
from amphionlive1.engine import LiveDuplexSession
from amphionlive1.talker import TalkerWorker


class FakeTurn:
    def __init__(self):
        self.prepared = self.released = self.done = False

    def prepare(self):
        raise AssertionError("V2 parity: do not prefill the prefix before the first word")

    def _release(self):
        self.released = True


def worker():
    w = TalkerWorker.__new__(TalkerWorker)
    w.reply, w.log = None, None
    w._new_turn = FakeTurn
    return w


def test_prepare_allocates_without_prefilling_or_a_patch_due():
    w = worker()
    w.handle(('prepare', 7))
    assert w.reply['rid'] == 7 and not w.reply['talker'].prepared
    assert w.reply['next_patch'] == float('inf')


def test_start_after_prepare_keeps_the_prepared_turn():
    w = worker()
    w.handle(('prepare', 7))
    turn = w.reply['talker']
    w.handle(('start', 7, 100))
    assert w.reply['talker'] is turn
    assert w.reply['next_patch'] == 101 + dx.SPEECH_DELAY_FRAMES


def test_start_without_prepare_allocates_without_prefilling():
    w = worker()
    w.handle(('start', 3, 10))
    assert not w.reply['talker'].prepared and w.reply['next_patch'] == 11 + dx.SPEECH_DELAY_FRAMES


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


def batched_session(monkeypatch, call_after_reply):
    from amphionlive1 import batched_engine as be
    monkeypatch.setattr(be, 'mimo_decode', lambda model, ids, keep_special=False:
                        '<tool_call>\n<function=delegate>\n<parameter=text>\nx\n</parameter>\n</function>\n</tool_call>')
    sent = []
    s = be.BatchedSession.__new__(be.BatchedSession)
    s.model = SimpleNamespace(call_after_reply=call_after_reply)
    s.layout = SimpleNamespace(delegate_mode='steer')
    s.tool_open, s.tool_close, s.im_end, s.tok_pad, s.im_start = 1, 2, 3, 0, 4
    s.forced_speech, s.max_tool_tokens, s.speech_delay, s.rid = [], 64, 1, 9
    s.reply = {'rid': 9, 'ids': [5, 6], 'text_finished': True, 'sent_chars': 2}
    s.talker = SimpleNamespace(send=sent.append, poll=lambda: [])
    s.tool = {'word_step': True, 'f': 30, 'hidden': None}
    s.in_header = True
    return s, sent


def test_batched_speak_first_call_keeps_the_reply_speaking(monkeypatch):
    s, sent = batched_session(monkeypatch, True)
    s.tool_output(1)                                   # the decision's first token opens a call
    assert s.reply['rid'] == 9 and s.tool['tool_only']
    assert not any(m[0] in ('end', 'start', 'prepare') for m in sent)
    s.tool_output(7)
    events = s.tool_output(2)                          # the call closes
    assert events[0]['type'] == 'tool_call'
    assert events[0]['delegate_mode'] == 'steer'
    assert s.tool == {'forced': [2]} and s.prev == 3   # </tool_call> goes in, <|im_end|> is the next frame's input
    assert s.reply['rid'] == 9


def test_batched_call_first_still_opens_a_new_reply(monkeypatch):
    s, sent = batched_session(monkeypatch, False)
    s.answered = s.replied = s.native_resume_pending = False
    s._finish_reply = lambda reason: []
    s.tool_output(1)
    assert s.reply['rid'] == 10 and not s.tool.get('tool_only')


def test_shared_talker_keeps_engine_sessions_and_pauses_separate():
    from unittest.mock import Mock
    from amphionlive1.talker import SharedTalkers

    pool = Mock()
    shared = SharedTalkers(pool)
    workspace, service = shared.group(), shared.group()
    workspace.open(1, 'workspace')
    service.open(1, 'service')
    assert [c.args[:2] for c in pool.open.call_args_list] == [(1, 'workspace'), (2, 'service')]
    workspace.close(1)
    service.has_output(1)
    pool.close.assert_called_once_with(1)
    pool.has_output.assert_called_once_with(2)
    workspace.pause(True)
    service.pause(False)
    pool.pause.assert_called_with(True)
    workspace.pause(False)
    pool.pause.assert_called_with(False)


def test_tool_body_clocks_only_newly_captured_ack_frames(monkeypatch):
    from amphionlive1 import batched_engine as be
    now = 0.
    monkeypatch.setattr(be.time, 'monotonic', lambda: now)
    session, sent = batched_session(monkeypatch, True)
    session.tool_output(session.tool_open)
    session.row, session.f = 0, 31
    session.encoder = SimpleNamespace(frames=[None] * 34)
    first = session.tool_input()
    assert not any(m[0] == 'tool_frame' for m in sent)  # pre-buffered input cannot play future speech
    now = 0.25
    session.tool_input()
    now = 0.50
    session.encoder.frames.extend([None, None])
    session.tool_input()
    assert [m for m in sent if m[0] == 'tool_frame'] == [('tool_frame', 9, f) for f in range(31, 36)]
    assert session.f == 31 and first['user'] is None and first['token'] == session.tool_open
    session.reply['text_finished'] = False
    session.encoder.frames.append(None)
    session.tool_input()
    assert sent[-1] == ('tool_frame', 9, 35)

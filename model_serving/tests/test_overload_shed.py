"""batched_engine.overloaded_session: which session the engine sheds when it falls behind the audio."""
from types import SimpleNamespace

from amphionlive1.batched_engine import overloaded_session


def session(backlog, tool=None):
    return SimpleNamespace(ready=True, tool=tool, backlog_frames=backlog)


def test_sheds_the_session_furthest_behind_outside_a_tool_call():
    a, b, writing = session(130), session(200), session(400, tool={'call': []})
    assert overloaded_session([a, b, writing], 125) is b
    assert overloaded_session([session(100)], 125) is None


def test_frames_owed_to_a_tool_call_do_not_shed_it_while_it_catches_up():
    s = session(0, tool={'call': []})
    for backlog in (60, 134):  # a 512-token call rejected at the limit: 134 frames behind when it ends
        s.backlog_frames = backlog
        assert overloaded_session([s], 125) is None
    s.tool = None
    for backlog in (134, 90, 40):
        s.backlog_frames = backlog
        assert overloaded_session([s], 125) is None
    s.backlog_frames = 40 + 126  # falling behind again, past what the call left, is overload
    assert overloaded_session([s], 125) is s

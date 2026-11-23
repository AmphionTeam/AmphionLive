"""replay_barge_in: which user frames are fed again after a yield cuts a reply."""
from collections import deque
from types import SimpleNamespace

from amphionlive1.engine import LiveDuplexSession


def session(rms, closed=(), *, on=True, max_frames=25):
    """Frames 0..len(rms)-1, all open slots except ``closed``; ``rms`` per block (user_lag 0)."""
    s = object.__new__(LiveDuplexSession)
    s.model = SimpleNamespace(user_lag=0)
    s.replay_barge_in, s.replay_max_frames = on, max_frames
    s.block_rms = list(rms)
    s.recent_users = deque(((g, g, g in closed) for g in range(len(rms))), maxlen=64)   # the frame number stands in for its audio
    return s


QUIET, SPEECH = 0.001, 0.1


def test_frames_from_the_speech_onset_to_the_yield():
    # The reply started at frame 5; the user spoke over it from frame 10 to 18; the yield fired at frame 20.
    rms = [QUIET] * 10 + [SPEECH] * 9 + [QUIET] * 2
    assert session(rms)._barge_frames(20, {'start_f': 5}) == list(range(10, 21))


def test_short_pauses_belong_to_the_interruption():
    rms = [QUIET] * 8 + [SPEECH] * 3 + [QUIET] * 2 + [SPEECH] * 4 + [QUIET]
    assert session(rms)._barge_frames(17, {'start_f': 0}) == list(range(8, 18))


def test_not_before_the_reply_started():
    rms = [SPEECH] * 20
    assert session(rms)._barge_frames(19, {'start_f': 12}) == list(range(12, 20))


def test_closed_slots_already_carried_the_audio():
    rms = [QUIET] * 10 + [SPEECH] * 10
    assert session(rms, closed={12, 13})._barge_frames(19, {'start_f': 0}) == [10, 11] + list(range(14, 20))


def test_capped_and_off():
    rms = [SPEECH] * 40
    assert session(rms, max_frames=25)._barge_frames(39, {'start_f': 0}) == list(range(15, 40))
    assert session(rms, on=False)._barge_frames(39, {'start_f': 0}) == []
    assert session([QUIET] * 10)._barge_frames(9, {'start_f': 0}) == []

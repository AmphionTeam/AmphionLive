"""ToolHold: a backend event said over the user's words waits until they stop."""
import numpy as np

from amphionlive1.tool_hold import ToolHold

VOICE = np.full(1280, 0.1, dtype=np.float32)
QUIET = np.zeros(1280, dtype=np.float32)


def test_event_passes_when_the_user_is_quiet():
    hold = ToolHold(600)
    hold.audio(QUIET, 0.0)
    assert hold.offer('result', 0.1) is False
    assert hold.release(0.1) == []


def test_event_waits_for_the_user_to_stop_then_comes_back():
    hold = ToolHold(600)
    hold.audio(VOICE, 1.0)
    assert hold.offer('result', 1.1) is True
    assert hold.release(1.3) == []  # still within 0.6 s of speech
    hold.audio(VOICE, 1.5)          # the user goes on
    assert hold.release(1.9) == []
    assert hold.release(2.2) == ['result']
    assert hold.release(2.3) == []


def test_later_events_queue_behind_a_held_one_in_order():
    hold = ToolHold(600)
    hold.audio(VOICE, 1.0)
    assert hold.offer('progress', 1.1) is True
    hold.audio(QUIET, 1.7)
    assert hold.offer('result', 1.7) is True  # behind the held one, even though the user is quiet now
    assert hold.release(1.7) == ['progress', 'result']


def test_a_long_talk_does_not_hold_an_event_forever():
    hold = ToolHold(600, max_hold_ms=6000)
    hold.audio(VOICE, 0.0)
    assert hold.offer('result', 0.1) is True
    for t in np.arange(0.2, 6.2, 0.08):
        hold.audio(VOICE, float(t))
    assert hold.release(6.2) == ['result']


def test_zero_turns_the_hold_off():
    hold = ToolHold(0)
    hold.audio(VOICE, 1.0)
    assert hold.offer('result', 1.1) is False

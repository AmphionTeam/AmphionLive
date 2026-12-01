"""The forced reply start: unanswered user speech followed by enough silence opens a reply."""
import math
from types import SimpleNamespace

from amphionlive1.engine import LiveDuplexSession


def session(voice, *, after=2.5, min_speech=0.4, lag=0):
    """A session with only what ``_force_reply`` reads: per-block VAD decisions and the reply state."""
    s = object.__new__(LiveDuplexSession)
    s.model = SimpleNamespace(user_lag=lag)
    s.force_frames = math.ceil(after / 0.08 - 1e-9) if after else 0
    s.force_min_blocks = max(1, math.ceil(min_speech / 0.08 - 1e-9))
    s.block_voice = list(voice)
    s.force_voice_blocks, s.force_last_voice, s.force_run = 0, None, 0
    s.reply, s.is_open, s.in_header, s.consumed = None, False, False, False
    s.answered = True
    s.block_rms = [0.1 if v else 0.0 for v in voice]
    s.result_frames, s.result_wait = 0, None
    return s


def first_forced(s, frames, start=0):
    for f in range(start, frames):
        if s._force_reply(f):
            return f
    return None


def test_forces_after_silence():
    # 1 s of speech (frames 0-12), then silence: forced 2.5 s (32 frames, rounded up) after the last speech frame.
    s = session([True] * 13 + [False] * 60)
    assert first_forced(s, 73) == 12 + 32


def test_off_when_zero():
    assert first_forced(session([True] * 13 + [False] * 60, after=0), 73) is None


def test_short_noise_does_not_count():
    # 0.24 s of "speech" is below the 0.4 s minimum.
    assert first_forced(session([True] * 3 + [False] * 60), 63) is None


def test_quiet_vad_blocks_are_not_speech():
    # The VAD passes faint noise and echo; under the speech level (RMS 0.02) it is not the user talking.
    s = session([True] * 13 + [False] * 60)
    s.block_rms = [0.012 if v else 0.0 for v in s.block_voice]
    assert first_forced(s, 73) is None


def test_scattered_noise_never_adds_up():
    # One loud-enough VAD block every second over a long silence: no 0.4 s run, so no forced reply.
    voice = [i % 12 == 0 for i in range(200)]
    s = session(voice)
    assert first_forced(s, 200) is None


def test_speech_during_a_reply_is_ignored():
    # The assistant's own voice in the microphone while a reply plays never asks for another reply.
    s = session([True] * 20 + [False] * 60)
    s.reply = {'rid': 1, 'ids': [], 'text_finished': False}
    for f in range(20):
        assert not s._force_reply(f)
    s.reply = None
    assert first_forced(s, 80, start=20) is None


def test_answered_resets():
    s = session([True] * 13 + [False] * 60)
    for f in range(20):
        s._force_reply(f)
    s._mark_answered()
    assert first_forced(s, 73, start=20) is None


def test_not_while_a_reply_is_open():
    s = session([True] * 13 + [False] * 60)
    s.is_open = True
    assert first_forced(s, 73) is None


def result_session(after=1.5, rms=()):
    s = session([False] * 80)
    s.block_rms = list(rms) + [0.0] * (80 - len(rms))
    s.result_frames = math.ceil(after / 0.08 - 1e-9)
    s.pending, s.layout = [], SimpleNamespace(message_ids=lambda role, text: [role, text])
    return s


def test_an_unanswered_result_forces_a_reply():
    s = result_session()
    s.insert('tool', 'result done\nStar 最多的是 Emilia-NV')
    assert first_forced(s, 80) == 18    # 1.5 s: 19 idle frames, counted from frame 0


def test_progress_and_answered_results_do_not_force():
    s = result_session()
    s.insert('tool', 'progress\nreading the page')
    assert first_forced(s, 80) is None
    s.insert('tool', 'result done\nok')
    s._mark_answered()                  # the model answered on its own
    assert first_forced(s, 80) is None


def test_the_wait_restarts_while_the_user_talks_or_a_reply_plays():
    s = result_session(rms=[0.0] * 10 + [0.1] * 10)
    s.insert('tool', 'result failed\nno such page')
    assert first_forced(s, 80) == 20 + 19 - 1    # counted again from frame 20, after the talk
    s = result_session()
    s.insert('tool', 'result done\nok')
    s.reply = {'rid': 1}
    assert first_forced(s, 40) is None


def test_submitted_text_starts_one_reply_on_the_first_available_quiet_frame():
    s = session([True, False, False, False], after=0)
    assert not s._force_reply(0)
    s.typed_reply_pending = True
    assert not s._force_reply(0)
    s.reply = {}
    assert not s._force_reply(1)
    s.reply = None
    assert s._force_reply(2)
    s._mark_answered()
    assert not s._force_reply(3)

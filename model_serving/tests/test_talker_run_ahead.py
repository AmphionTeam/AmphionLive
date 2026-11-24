"""The talker process speaking ahead of the frame clock (--talker-run-ahead-ms) and the trimmed lead silence."""
import torch

from amphionlive1.layout import DOTS_SR
from test_reply_overlap import say, worker


def ahead(w, steps=50):
    out = []
    for _ in range(steps):
        items, stepped = w.run_ahead()
        out += items
        if not stepped:
            break
    return out


def test_off_by_default(monkeypatch):
    w, _ = worker(monkeypatch)
    say(w, 1, 0, 'abcdef')
    w.handle(('frame', 0))
    assert w.run_ahead() == ([], False)


def test_patches_come_before_their_frames_up_to_the_limit(monkeypatch):
    w, turns = worker(monkeypatch)
    w.run_ahead_frames, w.deferred = 6, []
    say(w, 1, 0, 'abcdefghij')
    w.handle(('frame', 0))
    out = ahead(w)
    frames = [item[2] for item in out if item[0] == 'audio']
    assert frames == [3, 5]                  # made now, for the frames up to 6 ahead (a patch every 2 frames)
    assert w.reply['next_patch'] == 7
    w.handle(('frame', 1))
    assert [item[2] for item in ahead(w) if item[0] == 'audio'] == [7]  # one more as the clock moves on


def test_the_end_is_reported_on_its_frame(monkeypatch):
    w, turns = worker(monkeypatch)
    w.run_ahead_frames, w.deferred = 20, []
    say(w, 1, 0, 'ab')
    w.handle(('frame', 0))
    out = ahead(w)
    assert not any(item[0] == 'done' for item in out) and w.deferred
    end = w.deferred[0][0]
    assert not any(item[0] == 'done' for item in w.handle(('frame', end - 1)))
    assert ('done', 1, 'eos') in w.handle(('frame', end))


def test_lead_silence_is_trimmed_once(monkeypatch):
    w, _ = worker(monkeypatch)
    w.trim_lead_samples = int(DOTS_SR * 0.3)
    reply = {}
    silent = torch.zeros(7680)                                         # 160 ms of silence: not sent
    onset = torch.cat([torch.zeros(4800), torch.full((2880,), 0.1)])  # 100 ms silence, then sound
    out = w._trim_lead(reply, [('audio', 1, 3, silent), ('audio', 1, 5, onset)])
    assert len(out) == 1 and out[0][3].numel() == 2880 + DOTS_SR // 50  # 20 ms kept before the sound
    later = torch.zeros(7680)
    assert w._trim_lead(reply, [('audio', 1, 7, later)])[0][3].numel() == 7680   # a pause later is kept


def test_trim_stops_at_its_budget(monkeypatch):
    w, _ = worker(monkeypatch)
    w.trim_lead_samples = int(DOTS_SR * 0.1)
    out = w._trim_lead({}, [('audio', 1, 3, torch.zeros(7680))])
    assert out[0][3].numel() == 7680          # longer than the budget: sent as it is


def test_ack_audio_continues_during_tool_decode_without_repeating_on_catchup(monkeypatch):
    w, _ = worker(monkeypatch)
    w.deferred = []
    say(w, 1, 0, 'abc')
    before = [item for f in range(4) for item in w.handle(('frame', f))]
    assert [item[2] for item in before if item[0] == 'audio'] == [3]
    assert w.handle(('tool_frame', 2, 5)) == []
    during = [item for f in range(4, 10) for item in w.handle(('tool_frame', 1, f))]
    assert [(item[0], item[2]) for item in during] == [('audio', 5), ('audio', 7)]
    assert w.real_f == 3
    assert not [item for f in range(4, 9) for item in w.handle(('frame', f))]
    assert w.handle(('frame', 9)) == [('done', 1, 'eos')]

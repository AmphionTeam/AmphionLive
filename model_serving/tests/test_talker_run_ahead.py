"""The talker process speaking ahead of the frame clock (--talker-run-ahead-ms) and the trimmed lead silence."""
import argparse

import torch

from amphionlive1.talker import add_run_ahead_arguments, reply_overlap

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


def test_default_run_ahead_and_silence_trim():
    parser = argparse.ArgumentParser()
    add_run_ahead_arguments(parser)
    for cfg in ({}, vars(parser.parse_args([]))):
        settings = reply_overlap(cfg)
        assert settings['run_ahead_ms'] == 1000
        assert settings['trim_lead_ms'] == 0   # the release keeps the lead (160 before 2026-12-06)
    settings = reply_overlap(vars(parser.parse_args(['--talker-run-ahead-ms', '0'])))
    assert settings['run_ahead_ms'] == 0
    assert settings['trim_lead_ms'] == 0


def test_explicit_silence_trim_override():
    parser = argparse.ArgumentParser()
    add_run_ahead_arguments(parser)
    for limit in (0, 80):
        args = parser.parse_args(['--talker-trim-lead-ms', str(limit)])
        assert reply_overlap(vars(args))['trim_lead_ms'] == limit


def test_zero_disables_run_ahead(monkeypatch):
    w, _ = worker(monkeypatch)
    w.run_ahead_frames = 0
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


def test_a_tool_call_being_written_lets_the_reply_speak_on_by_wall_time(monkeypatch):
    import time
    w, turns = worker(monkeypatch)
    w.run_ahead_frames, w.deferred = 6, []
    say(w, 1, 0, 'abcdefghijklmnop')
    w.handle(('frame', 0))
    assert [item[2] for item in ahead(w) if item[0] == 'audio'] == [3, 5]
    assert ahead(w) == []                    # at the limit: waits for the frame loop
    w.handle(('tool_wait', time.time() - 0.4))   # the frame loop has been writing a tool call for 400 ms (5 frames)
    assert [item[2] for item in ahead(w) if item[0] == 'audio'] == [7, 9, 11]
    w.handle(('frame', 1))                   # frames again: back to the frame clock
    assert w.held_since is None and w.held_frames() == 0
    assert ahead(w) == []

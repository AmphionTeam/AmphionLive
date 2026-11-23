"""Decode presets per checkpoint family, and the speech gate on the batched server's yields."""
import argparse
from types import SimpleNamespace

import torch

from amphionlive1.batched_engine import BatchedSession
from amphionlive1.decode_presets import (DECODE_KEYS, DECODE_PRESETS, add_decode_preset_argument,
                                         apply_decode_preset, checkpoint_preset)
from amphionlive1.deferred_listening import advance_yield
from amphionlive1.engine import LiveDuplexSession


def save_heads(folder, **config):
    folder.mkdir(parents=True, exist_ok=True)
    torch.save({'audio_yield_head': {}, 'yield_audio_config': dict(dim=8, **config)}, folder / 'heads.pt')
    return folder


def args_for(ckpt, *argv):
    ap = argparse.ArgumentParser()
    add_decode_preset_argument(ap)
    for key in DECODE_KEYS:
        ap.add_argument('--' + key.replace('_', '-'), type=float if 'bias' in key or 'threshold' in key else int,
                        nargs=2 if key == 'bias_window' else None, default=None)
    args = ap.parse_args(list(argv))
    args.checkpoint = str(ckpt)
    return args


def test_null_state_head_picks_v4_1(tmp_path):
    assert checkpoint_preset(save_heads(tmp_path / 'v41', null_hidden=True)) == 'v4.1'
    assert checkpoint_preset(save_heads(tmp_path / 'v3')) == 'v3'
    assert checkpoint_preset(tmp_path / 'missing') == 'v3'


def test_presets_cover_every_decode_flag():
    for preset in DECODE_PRESETS.values():
        assert set(preset) == set(DECODE_KEYS)


def test_preset_fills_only_unset_flags(tmp_path):
    ckpt = save_heads(tmp_path / 'v41', null_hidden=True)
    args = args_for(ckpt, '--yield-threshold', '0.1')
    name, filled = apply_decode_preset(args)
    assert name == 'v4.1' and 'yield_threshold' not in filled
    assert args.yield_threshold == 0.1
    assert args.min_user_speech_frames == 3 and args.bias_window == [10, 38]
    assert args.yield_speech_grace_frames == 3

    strict = args_for(ckpt, '--yield-speech-grace-frames', '0')
    _, filled = apply_decode_preset(strict)
    assert strict.yield_speech_grace_frames == 0
    assert 'yield_speech_grace_frames' not in filled


def test_explicit_preset_overrides_detection(tmp_path):
    args = args_for(save_heads(tmp_path / 'v41', null_hidden=True), '--decode-preset', 'v3')
    assert apply_decode_preset(args)[0] == 'v3'
    assert args.yield_threshold == 0.25 and args.min_user_speech_frames == 0
    assert args.yield_speech_grace_frames == 0


def gated(rms, gate=3):
    return SimpleNamespace(model=SimpleNamespace(user_lag=0), block_rms=rms, voice_rms=0.02,
                           min_user_speech_frames=gate, recent=[], yield_window=3, yield_threshold=0.03,
                           yield_pending=False, yields_held=0)


def test_batched_user_run_matches_engine():
    rms = [0.0, 0.05, 0.05, 0.0, 0.05, 0.0, 0.0, 0.05]
    for f in range(len(rms) + 1):
        state = gated(rms)
        assert BatchedSession._user_run(state, f) == LiveDuplexSession._user_run(state, f)


def test_gate_holds_a_yield_until_the_user_has_spoken():
    state = gated([0.05] * 3)
    fires, _ = advance_yield(state, 0.5, speaking=True, user_run=1)
    assert not fires and state.yield_pending
    fires, _ = advance_yield(state, 0.0, speaking=True, user_run=3)
    assert fires


def test_delayed_score_can_use_confirmed_speech_from_the_same_reply():
    # Five loud blocks, then the head crosses the threshold eight frames after the
    # last confirmed gate. A single new loud block at the peak is insufficient.
    def run(grace, *, next_reply=False, gap=8):
        state = gated([])
        state.yield_speech_grace_frames = grace
        state.last_confirmed_speech = None
        state.rid = 1
        for state.f, run_length in enumerate([1, 2, 3, 3, 3, 3] + [0] * (gap - 1)):
            assert not advance_yield(state, 0.0, speaking=True, user_run=run_length)[0]
        state.f += 1
        state.rid += int(next_reply)
        return advance_yield(state, 0.04, speaking=True, user_run=1)[0]

    preset_grace = DECODE_PRESETS['v4.1']['yield_speech_grace_frames']
    assert run(preset_grace, gap=3)
    assert not run(preset_grace, gap=4)
    assert run(10)
    assert not run(0)
    assert not run(10, gap=11)
    assert not run(10, next_reply=True)


def test_grace_does_not_arm_on_noise_or_survive_a_consumed_yield():
    state = gated([])
    state.yield_speech_grace_frames = 10
    state.last_confirmed_speech = None
    state.f, state.rid = 1, 1
    assert not advance_yield(state, 0.09, speaking=True, user_run=0)[0]
    state.f += 1
    advance_yield(state, 0, speaking=True, user_run=3)
    state.f += 1
    advance_yield(state, 0, speaking=True, consumed=True, user_run=3)
    state.f += 1
    assert not advance_yield(state, 0.09, speaking=True, user_run=0)[0]

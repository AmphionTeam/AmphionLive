"""Startup silence must condition the talker's next patch as well as reach the listener."""
from types import SimpleNamespace
from unittest.mock import Mock

import torch

from amphionlive1.talker import DotsTurn, initial_silence_patches


def test_disabled_silence_needs_no_vocoder():
    assert initial_silence_patches(None, 0) == ()


def test_first_patches_reach_both_acoustic_history_and_playback():
    turn = DotsTurn.__new__(DotsTurn)
    turn.initial_silence = (torch.tensor([0.01]), torch.tensor([0.02]))
    generated = torch.tensor([0.4])
    consume = Mock()
    turn.dots = SimpleNamespace(
        _decode_next_audio=Mock(return_value=generated),
        _consume_audio_patch=consume,
        core=SimpleNamespace(io_helper=SimpleNamespace(denormalize=lambda x: x)),
    )
    turn.state, turn.g_cond, turn.ode = object(), None, ('euler', 10, 1.2)
    turn.patches, turn.chunks, turn.svoc, turn.voc_state = 0, [], None, object()
    turn.tce_pushed = False
    turn.vocoder = SimpleNamespace(stream_step=lambda patch, state, **kwargs: patch)

    for _ in range(3):
        turn._patch()

    expected = torch.tensor([0.01, 0.02, 0.4])
    torch.testing.assert_close(torch.cat(turn.chunks), expected)
    torch.testing.assert_close(torch.cat([c.kwargs['audio_patch'] for c in consume.call_args_list]), expected)

    # A one-token reply can reach its text end before both silent patches have been used.
    turn.patches, turn.tce_pushed = 1, True
    turn._patch()
    torch.testing.assert_close(turn.chunks[-1], generated)


def test_batched_turn_feeds_its_selected_patch_to_history_encoder_and_vocoder():
    from amphionlive1.batched_dots import BatchedTurn

    turn = BatchedTurn.__new__(BatchedTurn)
    turn.initial_silence = (torch.tensor([0.01]), torch.tensor([0.02]))
    turn.state, turn.pending = object(), []
    turn.dots = Mock()
    turn.dots._prepare_patch_encoder_input.side_effect = lambda x, **kwargs: x
    turn.dots.core.io_helper.denormalize.side_effect = lambda x: x
    turn.svoc = SimpleNamespace(front=lambda x: x)
    generated = torch.tensor([0.4])

    for index, finished, expected in [(0, False, 0.01), (1, False, 0.02), (1, True, 0.4), (2, False, 0.4)]:
        turn.patches, turn.tce_pushed = index, finished
        encoded = turn.consume_front(generated)
        torch.testing.assert_close(encoded, torch.tensor([expected]))
        assert turn.dots._append_history_chunk.call_args.args[1] is encoded
        assert turn.pending.pop() is encoded


def test_startup_silence_defaults_to_two_and_allows_a_shorter_start():
    import argparse
    from amphionlive1.talker import add_initial_silence_argument

    parser = argparse.ArgumentParser()
    add_initial_silence_argument(parser)
    assert parser.parse_args([]).talker_initial_silence_patches == 2
    for count in (0, 1, 2):
        assert parser.parse_args(['--talker-initial-silence-patches', str(count)]).talker_initial_silence_patches == count

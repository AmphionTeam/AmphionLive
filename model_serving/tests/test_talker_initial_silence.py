"""Startup silence conditions the talker and vocoder without delaying playback."""
from types import SimpleNamespace
from unittest.mock import Mock

import torch

from amphionlive1.talker import DotsTurn, initial_silence_patches


def test_disabled_silence_needs_no_vocoder():
    assert initial_silence_patches(None, 0) == ()


def test_first_patches_reach_both_acoustic_history_and_vocoder():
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


def test_batched_dit_skips_only_all_forced_first_patches():
    from amphionlive1.batched_dots import BatchedDotsStep

    noise = torch.tensor([0.5], dtype=torch.bfloat16)
    silence = torch.tensor([0.01])
    turns = [
        SimpleNamespace(patches=0, tce_pushed=False, initial_silence=(silence,),
                        dit_request=Mock(return_value=(row, noise)),
                        consume_front=lambda patch: patch, enc_request=lambda: None,
                        encode_alone=lambda x: x)
        for row in range(2)
    ]
    dit = Mock()
    dit.decode.return_value = torch.tensor([0.4, 0.6])
    step = BatchedDotsStep(None, dit=dit)
    for patch in step._patches(turns):
        torch.testing.assert_close(patch, silence.to(noise))
    dit.decode.assert_not_called()
    for turn in turns:
        turn.dit_request.assert_called_once()  # row reservation and normal RNG draw

    for index, end, fixed in [(1, False, (silence,)), (0, True, (silence,)), (0, False, ())]:
        turns[1].patches, turns[1].tce_pushed, turns[1].initial_silence = index, end, fixed
        step._patches(turns)
        assert [row for row, _ in dit.decode.call_args.args[0]] == [0, 1]
        dit.decode.reset_mock()


def test_cached_text_prefix_survives_row_reuse_and_scratch_writes(monkeypatch):
    from amphionlive1.batched_dots import BatchedDotsLLM

    embedding = torch.nn.Embedding(8, 4)
    cfg = SimpleNamespace(num_attention_heads=2, num_key_value_heads=1, hidden_size=4, num_hidden_layers=1)
    lm = SimpleNamespace(config=cfg, get_input_embeddings=lambda: embedding)
    core = SimpleNamespace(llm=lm, _llm_base_model=lambda: None)

    def prefill(llm, row, x):
        llm.K[:, row, :, :x.shape[1]].fill_(3)
        llm.V[:, row, :, :x.shape[1]].fill_(5)

    monkeypatch.setattr(BatchedDotsLLM, 'prefill', prefill)
    llm = BatchedDotsLLM(core, max_rows=2, max_len=8, prefix_ids=[1, 2, 3])
    llm.K[:, llm.scratch].zero_()
    llm.V[:, llm.scratch].zero_()
    a, b = llm.alloc(), llm.alloc()
    llm.pos[a] = 7
    llm.release(a)
    assert llm.alloc() == a
    for row in (a, b):
        assert llm.pos[row] == 3
        assert torch.all(llm.K[:, row, :, :3] == 3)
        assert torch.all(llm.V[:, row, :, :3] == 5)


class PlaybackTurn:
    """A deterministic patch producer for exercising the real worker and pool clocks."""

    def __init__(self, count, deferred=False):
        self.initial_silence = tuple(range(count))
        self.patches = 0
        self.done = self.tce_pushed = False
        self.pending, self.chunks, self.tokens = [], [], []
        self.svoc, self.deferred = self, deferred

    def push_yield(self):
        self.done = True

    def step(self, token, hidden, finished):
        if token is None and not finished:
            return 'stall'
        self.tce_pushed = finished
        self.tokens.append(token)
        self.patches += 1
        (self.pending if self.deferred else self.chunks).append(torch.tensor([self.patches]))
        self.done = finished
        return 'eos' if finished else 'patch'


def playback_worker(count, text='A B C ', deferred=False):
    from amphionlive1.talker import TalkerWorker
    worker = TalkerWorker.__new__(TalkerWorker)
    turn = PlaybackTurn(count, deferred)
    worker.reply, worker.log = None, None
    worker._new_turn = lambda: turn
    worker.handle(('prepare', 7))
    worker.handle(('next_patch', 7, 1))
    ends = [i + 1 for i, c in enumerate(text) if c.isalpha()]
    worker.reply.update(dots=(list(range(len(ends))), ends, text, None, True),
                        text=text, mimo_ends=ends, hidden=ends)
    return worker, turn


def test_buffered_preroll_uses_one_frame_and_preserves_the_vocoder_sequence():
    from amphionlive1.talker import _expand, _run_batch_vocoder
    for count in (0, 1, 2):
        for deferred in (False, True):
            worker, turn = playback_worker(count, deferred=deferred)
            assert worker.handle(('frame', 0)) == []
            items = [(1, item) for item in worker.handle(('frame', 1))]
            if deferred:
                calls = []

                def decode(inputs):
                    calls.extend(x.item() for _, x in inputs)
                    return [x for _, x in inputs]
                _run_batch_vocoder(SimpleNamespace(run=decode), items)
                assert calls == list(range(1, count + 2))
                assert turn.pending == []
            [(_, (kind, rid, frame, chunk))] = list(_expand(items))
            assert (kind, rid, frame, chunk.item()) == ('audio', 7, 1, count + 1)
            assert turn.tokens == list(range(count + 1))
            assert worker.reply['next_patch'] == 3
            assert worker.handle(('frame', 2)) == []


def test_preroll_waits_for_a_stable_word_and_preserves_short_reply_audio():
    worker, turn = playback_worker(2, 'A')
    assert worker.handle(('frame', 1)) == []
    assert turn.patches == 0
    worker.reply['text_finished'] = True
    events = worker.handle(('frame', 2))
    assert [e[:3] for e in events] == [('audio', 7, 2), ('done', 7, 'eos')]
    assert events[0][3].item() == 2
    assert turn.tokens == [0, None]


def test_batched_preroll_advances_only_rows_with_ready_text():
    from amphionlive1.talker import _expand, _flush
    long, long_turn = playback_worker(2)
    short, short_turn = playback_worker(2, 'A')
    short.reply['text_finished'] = True
    plain, _ = playback_worker(0)
    outputs = []
    for sid, worker in enumerate((long, short, plain)):
        plan, _ = worker.plan_frame(1)
        outputs.append((sid, ('plan', plan)))
    sizes = []

    def run(items):
        sizes.append(len(items))
        result = []
        for turn, *args in items:
            status = turn.step(*args)
            result.append((status, turn.chunks.pop() if turn.chunks else None))
        return result
    _flush(SimpleNamespace(run=run), outputs, list(range(3)))
    assert sizes == [3, 2, 1]
    assert long_turn.tokens == [0, 1, 2] and short_turn.tokens == [0, None]
    assert [(sid, e[0], e[2], e[3].item() if e[0] == 'audio' else None)
            for sid, e in _expand(outputs)] == [
                (0, 'audio', 1, 3), (1, 'audio', 1, 2), (1, 'done', 'eos', None), (2, 'audio', 1, 1)]


def test_yield_between_preroll_steps_sends_no_audio():
    worker, turn = playback_worker(2, 'A B')
    assert worker.handle(('frame', 1)) == []
    assert turn.tokens == [0]
    worker.handle(('yield', 7))
    assert worker.handle(('frame', 2)) == [('done', 7, 'yield')]
    assert worker.handle(('frame', 3)) == []

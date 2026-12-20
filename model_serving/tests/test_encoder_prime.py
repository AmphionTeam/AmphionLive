"""Real-encoder parity at connection, across independent calls and upon pooled row reuse."""
import os
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
import torch

from amphionlive1.encoder import FRAME_SAMPLES, NemotronStreamingEncoder
from amphionlive1.long_session import BatchedLongSessions, SingleLongSession
from amphionlive1.live_encoder import BatchedEncoder, LiveUserEncoder, PooledUserEncoder, build_silence_prime


def test_prime_requires_whole_chunks():
    assert build_silence_prime(None, 0) is None
    for value in (-2, 1, 2.5, True):
        with pytest.raises(ValueError):
            build_silence_prime(None, value)


@pytest.fixture(scope='module')
def encoder():
    path = os.environ.get('AMPHION_TEST_NEMOTRON')
    if not path or not torch.cuda.is_available():
        pytest.skip('set AMPHION_TEST_NEMOTRON to a .nemo file and provide a CUDA device')
    model = NemotronStreamingEncoder(path, [56, 1]).cuda().eval()
    model.silence_prime = build_silence_prime(model, 76)
    return model


@pytest.mark.parametrize('lag', [0, 1])
@torch.inference_mode()
def test_session_frames_match_explicit_prefix(encoder, lag):
    prefix = encoder.silence_prime.frames
    pool = BatchedEncoder(encoder, max_rows=2)
    generator = torch.Generator().manual_seed(73)
    # Alternate two dissimilar microphones, then reopen a closed pool row.
    for batch in range(2):
        references = [LiveUserEncoder(encoder, user_lag=lag, cuda_graph=False, use_prime=False) for _ in range(2)]
        cold = LiveUserEncoder(encoder, user_lag=lag, cuda_graph=False, use_prime=False)
        single = [LiveUserEncoder(encoder, user_lag=lag) for _ in range(2)]
        pooled = [PooledUserEncoder(pool, user_lag=lag) for _ in range(2)]
        for reference in references:
            assert reference.push(torch.zeros(prefix * FRAME_SAMPLES)) == prefix
        for packet in range(26):
            for row in range(2):
                x = .08 * torch.randn(320, generator=generator) if row == batch else torch.zeros(320)
                if row == 0:
                    cold.push(x)
                references[row].push(x)
                single[row].push(x)
                pooled[row].push(x)
            pool.run(pooled)
            assert len(cold.frames) == len(pooled[0].frames)
            for ref, stream, session in zip(references, single, pooled):
                expected = ref.frames[prefix:]
                assert len(expected) == len(stream.frames) == len(session.frames)
                if expected:
                    torch.testing.assert_close(torch.stack(stream.frames), torch.stack(expected), rtol=.002, atol=.001)
                    torch.testing.assert_close(torch.stack(session.frames), torch.stack(expected), rtol=.002, atol=.001)
        for session in pooled:
            session.close()
    pool.close()


@torch.inference_mode()
def test_whole_file_preserves_lengths(encoder):
    prime = encoder.silence_prime
    x = torch.randn(2, FRAME_SAMPLES * 12 + 115, device='cuda')
    lengths = torch.tensor([x.shape[1], FRAME_SAMPLES * 6], device='cuda')
    x[1, lengths[1]:] = 0
    out, n = encoder(x, lengths)
    prefix = prime.frames * FRAME_SAMPLES
    encoder.silence_prime = None
    try:
        reference, counts = encoder(torch.nn.functional.pad(x, (prefix, 0)), lengths + prefix)
    finally:
        encoder.silence_prime = prime
    torch.testing.assert_close(n, counts - prime.frames)
    for row, count in enumerate(n.tolist()):
        torch.testing.assert_close(out[row, :count], reference[row, prime.frames:prime.frames + count])


@torch.inference_mode()
def test_caption_sessions_keep_cold_features(encoder):
    model = SimpleNamespace(thinker=SimpleNamespace(encoder=encoder), user_lag=1)
    device = next(encoder.parameters()).device
    pool = BatchedEncoder(encoder, max_rows=2)
    engine = SimpleNamespace(model=model, encoder=pool, max_sessions=2, device=device,
                             thinker=SimpleNamespace(max_len=2048))
    transcriber = Mock()
    transcriber.run.return_value = {}
    transcriber.finalize.return_value = []
    long = BatchedLongSessions(engine, transcriber=transcriber)
    assert set(long.caption_pool.graphs) == set(long.caption_pool.row_buckets)
    pcm = torch.randn(1280 * 7, generator=torch.Generator().manual_seed(92)) * .1
    reference = LiveUserEncoder(encoder, user_lag=1, use_prime=False)
    reference.push(pcm)
    expected = torch.stack(reference.frames)
    for mode in ('single', 'batched', 'batched'):
        transcriber.run.reset_mock()
        mic = LiveUserEncoder(encoder) if mode == 'single' else PooledUserEncoder(pool)
        session = SimpleNamespace(encoder=mic, model=model, thinker=None, system_ids=[], emit=lambda _: None,
                                  caption_encoder=None, closed=False, layout=SimpleNamespace(memory_disabled=False))
        if mode == 'single':
            listener = SingleLongSession(session, transcriber=transcriber)
        else:
            long.attach(session)
        for packet in pcm.split(320):
            mic.push(packet)
            if mode == 'batched':
                session.caption_encoder.push(packet)
                pool.run([mic])
                long.after_encode([session])
        observed = torch.cat([call.args[0][0][1] for call in transcriber.run.call_args_list])
        torch.testing.assert_close(observed, expected, rtol=.002, atol=.001)
        assert not torch.allclose(torch.stack(mic.frames), observed, rtol=.002, atol=.001)
        if mode == 'single':
            listener.close()
        else:
            long.detach(session)
            mic.close()
            assert len(long.caption_pool.free) == 2
    pool.close()
    long.caption_pool.close()

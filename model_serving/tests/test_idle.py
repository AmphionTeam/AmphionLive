from types import SimpleNamespace

import torch

from amphionlive1.idle import PostReplyIdle, SAMPLES, listening


def finished(gate):
    gate.observe([{'type': 'reply.started'}, {'type': 'audio', 'pcm48k': torch.empty(0)}, {'type': 'reply.done', 'reason': 'eos'}])


def gate():
    # Deterministic speech classifier; positive PCM samples mean voice in these tests.
    return PostReplyIdle(detector=lambda frame: any(frame))


def test_only_silence_after_a_spoken_reply_sleeps_and_resume_keeps_onset():
    state = gate()
    silent = torch.zeros(16000 * 6)
    assert torch.equal(state.admit(silent, True), silent)
    state.observe([{'type': 'reply.started'}, {'type': 'reply.text'}])
    assert torch.equal(state.admit(silent, False), silent)
    finished(state)
    assert len(state.admit(silent, True)) == 38 * SAMPLES
    assert state.paused
    previous = state.accepted
    assert state.admit(silent, True).numel() == 0
    assert state.accepted == previous
    voice = torch.ones(SAMPLES)
    assert not state.admit(voice[:319], True).numel()
    audio = state.admit(voice[319:], True)
    assert torch.equal(audio, torch.cat([torch.zeros(2 * SAMPLES), voice]))
    assert not state.paused
    event = {'type': 'reply.text', 'frame': state.accepted // SAMPLES}
    state.observe([event])
    assert event['capture_frame'] * SAMPLES == 4 * len(silent) + SAMPLES


def test_tool_only_and_yield_do_not_arm_sleep_or_block_a_delayed_reply():
    state = gate()
    silence = torch.zeros(4 * 16000)
    for events in ([{'type': 'reply.done', 'reason': 'eos'}],
                   [{'type': 'audio', 'pcm48k': torch.empty(0)}, {'type': 'reply.done', 'reason': 'yield'}]):
        state.observe(events)
        assert len(state.admit(silence, True)) == len(silence)
    finished(state)
    assert len(state.admit(silence, False)) == len(silence)
    voice = torch.ones(SAMPLES)
    assert torch.equal(state.admit(voice, True), voice)
    # Speech restarts the count (the session armed): 3 s of silence after it sleep again.
    assert len(state.admit(silence, True)) == 38 * SAMPLES
    assert state.paused


def test_model_must_have_returned_to_a_closed_listening_slot():
    state = SimpleNamespace(reply=None, is_open=False, in_header=False, consumed=False,
                            prev=1, tok_pad=1, backlog_frames=0)
    assert listening(state)
    for key, value in dict(reply={'rid': 1}, tool={'call': [1]}, forced_speech=[3], pending=[1],
                           prev=3, in_header=True, is_open=True, consumed=True, inserts=[1],
                           prefill_queue=[1], backlog_frames=1).items():
        assert not listening(SimpleNamespace(**{**vars(state), key: value}))


def test_single_worker_skips_encoder_and_queued_insert_on_idle_packets():
    from amphionlive1.server import Server

    state = SimpleNamespace(idle=gate(), reply=None, prev=1, tok_pad=1, is_open=False, in_header=False,
                            consumed=False, backlog_frames=0, pending=[])
    wakes = []
    state.idle.on_wake = lambda: wakes.append(True)
    server = SimpleNamespace(long=None, args=SimpleNamespace(verbose=False))
    calls = []
    state.push_audio = lambda pcm, on_frame, before_frames=None: calls.append((pcm.clone(), state.pending.copy()))
    finished(state.idle)
    Server._push(server, state, torch.zeros(4 * 16000), lambda e: None)
    assert sum(len(audio) for audio, _ in calls) == 38 * SAMPLES and state.idle.paused
    # A backend result read while asleep wakes the session on the next packet: it is answered without the user
    # speaking, the held pre-roll first, and nothing counts toward sleep until the model has answered.
    state.idle.inserted()
    state.pending.append('tool result')
    before = len(calls)
    Server._push(server, state, torch.zeros(8 * 16000), lambda e: None)
    assert wakes == [True] and not state.idle.paused
    assert calls[before][1] == ['tool result']
    assert sum(len(audio) for audio, _ in calls[before:]) == 2 * SAMPLES + 8 * 16000


def test_batched_admission_freezes_one_row_and_preserves_insert_order_until_wake():
    import queue
    from amphionlive1.batched_engine import BatchedSession, Engine

    def session(sid):
        state = object.__new__(BatchedSession)
        pushed = []
        state.encoder = SimpleNamespace(frames=[], chunk_ready=False,
                                        push=lambda pcm: pushed.append(len(pcm)))
        state.observe_voice = lambda pcm: None
        state.caption_encoder = None
        state.sid, state.f, state.idle = sid, 0, gate()
        state.reply, state.tool, state.prev, state.tok_pad = None, None, 1, 1
        state.closed = state.is_open = state.in_header = state.consumed = False
        state.inserts, state.prefill_queue, state.forced_speech = [], [], []
        state.ready, state.emit = True, lambda events: None
        return state, pushed

    engine = object.__new__(Engine)
    engine.inbox, engine.long = queue.SimpleQueue(), None
    engine.layout = SimpleNamespace(message_ids=lambda role, text: [role, text])
    a, a_pcm = session(1)
    b, b_pcm = session(2)
    engine.sessions = {1: a, 2: b}
    finished(a.idle)
    engine.audio(1, torch.zeros(4 * 16000))
    engine.audio(2, torch.ones(4 * 16000))
    engine._drain(0)
    engine.insert(1, 'tool', 'result done')
    engine.audio(1, torch.zeros(5 * 16000))
    engine.audio(2, torch.ones(16000))
    engine._drain(0)
    # The result read while row 1 slept wakes it on its next packet (held pre-roll first); row 2 is unaffected.
    assert a_pcm == [38 * SAMPLES, 2 * SAMPLES + 5 * 16000] and b_pcm == [64000, 16000]
    assert a.due_insert() and a.inserts[0][1] == ['tool', 'result done']


def test_timer_starts_when_the_reply_finishes_generating():
    # 1 s of audio still queued for playback does not delay the count: 3 s from reply.done.
    state = gate()
    state.observe([{'type': 'audio', 'pcm48k': torch.zeros(48000)}, {'type': 'reply.done', 'reason': 'eos'}])
    assert len(state.admit(torch.zeros(6 * 16000), True)) == 38 * SAMPLES
    assert state.paused


def test_rearms_after_a_wake_and_after_talking_over_a_reply():
    state = gate()
    finished(state)
    silence, voice = torch.zeros(5 * 16000), torch.ones(SAMPLES)
    state.admit(silence, True)
    assert state.paused
    state.admit(voice, True)                       # wakes
    assert not state.paused
    assert len(state.admit(silence, True)) == 38 * SAMPLES and state.paused   # and sleeps again 3 s later
    # Talking over a reply that then yields: the count restarts after the user's speech.
    state.admit(voice, True)
    state.observe([{'type': 'reply.started'}, {'type': 'audio', 'pcm48k': torch.empty(0)}])
    state.admit(voice, False)
    state.observe([{'type': 'reply.done', 'reason': 'yield'}])
    state.admit(voice, True)
    assert len(state.admit(silence, True)) == 38 * SAMPLES and state.paused


def test_nothing_counts_before_the_first_audible_reply():
    state = gate()
    voice, silence = torch.ones(SAMPLES), torch.zeros(10 * 16000)
    assert torch.equal(state.admit(voice, True), voice)
    assert len(state.admit(silence, True)) == len(silence) and not state.paused


def test_acoustic_cache_reset_preserves_the_frame_clock_and_other_pooled_rows():
    from amphionlive1.live_encoder import BatchedEncoder, LiveUserEncoder, PooledUserEncoder

    acoustic = SimpleNamespace(get_initial_cache_state=lambda **kwargs: [torch.zeros(1, 1, 2), torch.zeros(1)])
    stream = SimpleNamespace(enc=acoustic, device='cpu', prime=None, cache=[torch.ones(1, 1, 2), torch.ones(1)],
                             frames=[object()], mel_used=41)
    LiveUserEncoder.reset_acoustic_cache(stream)
    assert all(torch.count_nonzero(c) == 0 for c in stream.cache)
    assert len(stream.frames) == 1 and stream.mel_used == 41
    stream.prime = SimpleNamespace(cache=[torch.full((1, 1, 2), 3.0), torch.full((1,), 76.0)])
    LiveUserEncoder.reset_acoustic_cache(stream)
    assert torch.equal(stream.cache[0], stream.prime.cache[0])
    assert torch.equal(stream.cache[1], stream.prime.cache[1])
    assert len(stream.frames) == 1 and stream.mel_used == 41
    pool = object.__new__(BatchedEncoder)
    pool.cache = [torch.ones(1, 2, 2), torch.ones(2)]
    pool.initial = acoustic.get_initial_cache_state()
    PooledUserEncoder.reset_acoustic_cache(SimpleNamespace(pool=pool, row=1))
    assert torch.equal(pool.cache[0], torch.tensor([[[1., 1.], [0., 0.]]]))
    assert torch.equal(pool.cache[1], torch.tensor([1., 0.]))


def test_wake_finalizes_any_previous_caption_and_resets_only_its_rnnt_row():
    from amphionlive1.user_asr import UserStream, UserTranscriber

    decoder = object.__new__(UserTranscriber)
    decoder.h, decoder.c, decoder.g = torch.ones(1, 2, 2), torch.ones(1, 2, 2), torch.ones(2, 2)
    decoder.h0, decoder.c0, decoder.g0 = torch.zeros(1, 1, 2), torch.zeros(1, 1, 2), torch.zeros(1, 2)
    decoder.text = SimpleNamespace(decode=lambda ids: 'prior turn')
    stream = UserStream(1)
    stream.ids, stream.idle = [1], 11
    assert decoder.restart_utterance(stream)[0]['text'] == 'prior turn'
    assert stream.lines == ['prior turn'] and not stream.ids and stream.idle == 0
    assert torch.equal(decoder.h, torch.tensor([[[1., 1.], [0., 0.]]]))
    assert torch.equal(decoder.c, decoder.h) and torch.equal(decoder.g, decoder.h[0])


def test_the_default_detector_path_wakes_and_sleeps():
    # PostReplyIdle without an injected detector: speech.py's (here the conftest energy stand-in for Silero).
    state = PostReplyIdle()
    finished(state)
    silence, voice = torch.zeros(5 * 16000), torch.full((3 * SAMPLES,), 0.1)
    assert len(state.admit(silence, True)) == 38 * SAMPLES and state.paused
    state.admit(voice, True)
    assert not state.paused

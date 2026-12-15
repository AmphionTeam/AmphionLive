"""Live playback extends the interruption window without changing offline completion."""

from __future__ import annotations

import importlib.util
import json
import math
import sys
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import mlx.core as mx
import numpy as np
import pytest

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.engine import AmphionLiveMLXEngine, DuplexFrameOutput, DuplexSession
from amphionlive_mlx.spec import FRAME_SAMPLES, AmphionLiveSpec
from amphionlive_mlx.talker import TalkerStepOutput
from amphionlive_mlx.thinker import ActiveReplyState, MLXThinkerStage, ThinkerSessionState
from amphionlive_mlx.yield_diagnostics import YieldSnapshot


@pytest.fixture
def player():
    spec = AmphionLiveSpec(model_dir=MAC_DIR, pad_token_id=0, im_start_token_id=1, im_end_token_id=2, header_frames=0)
    heads = Mock()
    heads.audio_proj.norm.weight = mx.zeros((1,))
    heads.project_user.side_effect = lambda frame: frame
    heads.fusion.side_effect = lambda text, user, mask, history: (text, user)
    stage = MLXThinkerStage(spec, Mock(), Mock(), heads, SimpleNamespace(header_ids=[1, 3]))
    stage._embed_ids = Mock(return_value=mx.zeros((1, 1, 1)))
    stage._decode_text = lambda ids, **kwargs: "old" if ids == [4] else "new"
    state = ThinkerSessionState(
        mode="qa", decode_preset=spec.decode_preset, system_ids=[], prev_token_id=0, kv_cache=[],
        position_count=5, frame_index=3, block_listening=[True] * 3, block_talking_over=[True] * 3,
        block_rms=[0.03] * 3, reply_counter=1,
        active_reply=ActiveReplyState(1, 0, token_ids=[4], speech_pending=False, text_finished=True),
    )
    engine = SimpleNamespace(thinker=stage, perception=Mock(), talker=Mock(), output_sample_rate_hz=48000)
    engine.perception.step_block.return_value = SimpleNamespace(
        encoder_frame=mx.zeros((1,)), block_rms=0.03, speech_probability=1.0,
        is_listening_speech=True, is_talking_over_speech=True, total_ms=0,
    )
    session = DuplexSession("test", "qa", "en", "serena", Mock(), state, {})

    def step(queued=False, *, peak=False, end=False, patch=b"", new=False, spoken="old", rid=1):
        logits = mx.eye(4)
        stage._forward_last = Mock(side_effect=[(None, logits[t]) for t in ([1, 3] if new else [0])])
        heads.readout_yield_logits.return_value = SimpleNamespace(
            selected_logits=mx.array(math.log(0.945 / 0.055) if peak else -100.0), audio_history=None,
        )
        engine.talker.step_frame.return_value = TalkerStepOutput(
            reply_done_reason="eos" if end else None, pcm_patches=[patch] if patch else [],
            audio_reply_id=rid, spoken_text=spoken if end else "",
        )
        return AmphionLiveMLXEngine.step_float32_frame(engine, session, np.zeros(FRAME_SAMPLES), playback_pending=queued)

    return session, step


@pytest.mark.parametrize("queued,patch", [(False, bytes(7680)), (True, b"")])
def test_queued_tail_is_interruptible_without_a_second_completion(player, queued, patch):
    session, step = player
    last = step(queued, end=True, patch=patch)
    assert not last.reply_finished and last.reply_done_reason is None
    assert session.draining_reply_id == 1
    cut = step(True, peak=True)
    assert cut.yield_fired and cut.yield_prob == pytest.approx(0.945)
    assert cut.reply_finished and cut.reply_done_reason == "yield" and cut.reply_text == "old"
    assert session.draining_reply_id is None and not session.thinker.yield_consumed
    assert not step().reply_finished


def test_empty_queue_disarms_before_peak_and_completes_once(player):
    session, step = player
    assert not step(end=True, patch=bytes(7680)).reply_finished
    before = YieldSnapshot.before_step(session.thinker, 0, draining_reply_id=session.draining_reply_id)
    done = step(False, peak=True)
    assert not done.yield_fired
    record = before.record(
        session.thinker, done, user_frame_lag=1, queued_ms=0, zero_fill_ms=0, mic_backlog_ms=0,
    )
    assert record["decision"] == "playback_drained"
    assert done.reply_finished and done.reply_done_reason == "eos" and done.reply_text == "old"
    assert not step().reply_finished


@pytest.mark.parametrize("queued", [False, True])
def test_replacement_preserves_new_reply_and_its_audio(player, queued):
    session, step = player
    assert not step(end=True, patch=bytes(7680)).reply_finished
    replacement = step(queued, new=True, patch=b"new audio")
    assert replacement.previous_reply_finished and replacement.previous_reply_text == "old"
    assert replacement.previous_reply_done_reason == ("next_reply" if queued else "eos")
    assert replacement.reply_started and not replacement.reply_finished
    assert replacement.reply_id == 2 and replacement.text_delta == "new"
    assert replacement.pcm_patches == [b"new audio"] and session.draining_reply_id is None
    assert not step().reply_finished
    assert session.thinker.active_reply.reply_id == 2


def test_no_player_feedback_preserves_immediate_completion(player):
    session, step = player
    out = step(None, end=True, patch=bytes(7680))
    assert out.reply_finished and out.reply_text == "old" and out.reply_done_reason == "eos"
    assert session.draining_reply_id is None and session.thinker.active_reply is None


def test_only_the_current_audio_turn_can_decide_the_allowance(player):
    session, step = player
    old = step(True, end=True, patch=bytes(48000), rid=0)
    assert not old.reply_finished and old.reply_done_reason is None
    assert session.draining_reply_id is None and session.thinker.active_reply.reply_id == 1
    step(True, patch=bytes(19200))  # gap before the first sound
    step(True, patch=bytes(12) + b"\x00\x40" * 400)
    step(True, end=True, patch=bytes(1200), spoken="word " * 15)
    assert session.draining_reply_id == 1
    assert (session.audio_samples, session.finish_samples) == (1000, 500)


@pytest.mark.parametrize("spoken,remaining,finished,played,late,decision,kept", [
    ("word " * 15, 48000, True, 48000, False, "finishing_tail", True),
    ("word " * 16, 48000, True, 48000, False, "fired", False),
    ("字" * 30, 48000, True, 48000, False, "finishing_tail", True),
    ("字" * 30, 48001, True, 47999, False, "fired", False),
    ("字" * 30, 48001, True, 47999, True, "fired", True),  # crossed during inference
    ("Just one more.", 160000, True, 960, False, "finishing_tail", True),
    ("", 960, True, 960, False, "fired", False),            # unknown text
    ("Yes", 960, False, 960, False, "fired", False),        # synthesis still pending
    ("Yes", 960, True, 0, False, "fired", False),            # playback has not begun
    ("Yes", 0, True, 960, False, "playback_drained", False),
])
def test_live_finishes_only_short_terminal_audio(
    player, monkeypatch, tmp_path, spoken, remaining, finished, played, late, decision, kept
):
    session, step = player
    sd = Mock()
    sd.InputStream.return_value = sd.OutputStream.return_value = nullcontext()
    monkeypatch.setitem(sys.modules, "sounddevice", sd)
    spec = importlib.util.spec_from_file_location("live_cli", MAC_DIR / "live.py")
    live = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(live)
    trace = tmp_path / "trace.jsonl"
    monkeypatch.setattr(sys, "argv", ["live.py", "--no-aec", "--yield-trace", str(trace)])

    def play(n):
        out = np.empty((n, 1), dtype=np.float32)
        sd.OutputStream.call_args.kwargs["callback"](out, n, None, None)
        return out[:, 0]

    def microphone():
        block = np.zeros(320, dtype=np.float32)
        yield from [block] * 4
        if played:
            assert np.all(play(played) == 0.5)
        yield from [block] * 4
        if decision == "finishing_tail":
            yield from [block] * 8

    mic = Mock()
    mic.get.side_effect = microphone()
    mic.qsize.return_value = 0
    queues = iter([live.queue.Queue(), mic])
    live.queue = SimpleNamespace(Queue=lambda **kw: next(queues))
    engine = Mock()
    engine.open_session.return_value = session
    engine.spec.user_frame_lag = 1
    monkeypatch.setattr(live, "AmphionLiveMLXEngine", lambda *args, **kwargs: engine)

    def advance(_session, _frame, *, playback_pending):
        if engine.step_float32_frame.call_count == 1:
            patch = b"\x00\x40" * (remaining + played)
            return step(playback_pending, end=finished, patch=patch, spoken=spoken)
        if engine.step_float32_frame.call_count == 3:
            # A new reply starts while the last word of the old one is still playing.
            assert not playback_pending
            return step(playback_pending, new=True, patch=b"\x00\xc0" * 960)
        if late:
            assert np.all(play(960) == 0.5)
        return step(playback_pending, peak=True)

    engine.step_float32_frame.side_effect = advance
    with pytest.raises(StopIteration):
        live.main()
    rows = [json.loads(line) for line in trace.read_text().splitlines()]
    assert rows[1]["decision"] == decision
    assert rows[1]["queued_before_ms"] == 1000 * remaining / 48000
    if decision == "finishing_tail":
        assert rows[3]["yield_fired"]  # only the new audio should be cleared
    expected = remaining - (960 if late else 0) if kept else 0
    output = play(expected + 1)
    assert np.all(output[:expected] == 0.5) and output[-1] == 0


@pytest.mark.parametrize("during_tool", [False, True])
@pytest.mark.parametrize("backend,reason,first_sample", [
    ("mlx-audio", "next_reply", -1),
    ("mlx-audio", "yield", 0),
    ("mlx-audio", "eos", 1),
    ("dots", "next_reply", 1),
])
def test_live_callback_clears_only_interrupted_or_superseded_audio(monkeypatch, backend, reason, first_sample, during_tool):
    # Use the real live loop and its output callback without opening a physical device.
    sd = Mock()
    sd.InputStream.return_value = sd.OutputStream.return_value = nullcontext()
    monkeypatch.setitem(sys.modules, "sounddevice", sd)
    spec = importlib.util.spec_from_file_location("live_cli", MAC_DIR / "live.py")
    live = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(live)
    monkeypatch.setattr(sys, "argv", ["live.py", "--no-aec", "--talker-backend", backend])

    def feed(**kwargs):
        for _ in range(12):
            kwargs["callback"](np.zeros((320, 1), dtype=np.float32), 320, None, None)
        return nullcontext()

    sd.InputStream.side_effect = feed
    engine = Mock()
    monkeypatch.setattr(live, "AmphionLiveMLXEngine", lambda *args, **kwargs: engine)
    yielded = reason == "yield"
    outputs = iter([
        DuplexFrameOutput(frame_index=0, output_sample_rate_hz=16000, pcm_patches=[b"\x00\x40" * 320]),
        DuplexFrameOutput(
            frame_index=1, output_sample_rate_hz=16000, yield_fired=yielded,
            reply_started=not yielded, previous_reply_finished=not yielded,
            previous_reply_done_reason=None if yielded else reason,
            pcm_patches=[] if yielded else [b"\x00\xc0" * 320],
        ),
    ])

    def advance(session, _frame, *, playback_pending):
        output = next(outputs)
        if during_tool and output.frame_index == 0:
            # A patch sent before the frame returns belongs to the same interruptible queue.
            session.on_audio(output.pcm_patches.pop())
        return output

    engine.step_float32_frame.side_effect = advance
    with pytest.raises(StopIteration):
        live.main()
    assert [c.kwargs["playback_pending"] for c in engine.step_float32_frame.call_args_list] == [
        False, True, not yielded,
    ]
    out = np.empty((320, 1), dtype=np.float32)
    sd.OutputStream.call_args.kwargs["callback"](out, len(out), None, None)
    assert np.all(np.sign(out) == first_sample)


def test_live_plays_engine_audio_at_48k_without_resampling(monkeypatch):
    sd = Mock()
    sd.InputStream.return_value = sd.OutputStream.return_value = nullcontext()
    monkeypatch.setitem(sys.modules, "sounddevice", sd)
    spec = importlib.util.spec_from_file_location("live_cli", MAC_DIR / "live.py")
    live = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(live)
    monkeypatch.setattr(sys, "argv", ["live.py", "--no-aec", "--talker-backend", "mlx-audio"])

    def feed(**kwargs):
        for _ in range(8):
            kwargs["callback"](np.zeros((320, 1), dtype=np.float32), 320, None, None)
        return nullcontext()

    sd.InputStream.side_effect = feed
    engine = Mock()
    monkeypatch.setattr(live, "AmphionLiveMLXEngine", lambda *args, **kwargs: engine)
    patch = (np.arange(7680) % 200 - 100).astype("<i2")
    engine.step_float32_frame.side_effect = [
        DuplexFrameOutput(frame_index=0, output_sample_rate_hz=48000, pcm_patches=[patch.tobytes()]),
        StopIteration(),
    ]
    with pytest.raises(StopIteration):
        live.main()
    assert engine.open_session.call_args.kwargs["voice"] == "ryan"
    kwargs = sd.OutputStream.call_args.kwargs
    assert kwargs["samplerate"] == 48000 and kwargs["blocksize"] == 960
    out = np.empty((960, 1), dtype=np.float32)
    kwargs["callback"](out, len(out), None, None)
    np.testing.assert_allclose(out[:, 0], patch[:960] / 32768, atol=1e-6)


@pytest.fixture
def render_live(monkeypatch):
    """Step the real callback with mock input. The filter must receive exactly what the speaker played."""
    sd = Mock()
    sd.InputStream.return_value = sd.OutputStream.return_value = nullcontext()
    monkeypatch.setitem(sys.modules, "sounddevice", sd)
    spec = importlib.util.spec_from_file_location("live_cli", MAC_DIR / "live.py")
    live = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(live)
    monkeypatch.setattr(sys, "argv", ["live.py", "--no-aec"])
    filtered = []
    original_filter = live.lfilter

    def spy(taps, denominator, audio, zi):
        filtered.append(audio.copy())
        return original_filter(taps, denominator, audio, zi=zi)

    monkeypatch.setattr(live, "lfilter", spy)
    engine = Mock()
    engine.open_session.return_value.draining_reply_id = None
    monkeypatch.setattr(live, "AmphionLiveMLXEngine", lambda *args, **kwargs: engine)

    def render(steps):
        blocks = []

        def mic():
            block = np.zeros(320, dtype=np.float32)
            for _, count in steps:
                yield from [block] * 4
                for _ in range(count):
                    out = np.empty((960, 1), dtype=np.float32)
                    sd.OutputStream.call_args.kwargs["callback"](out, 960, None, None)
                    blocks.append(out[:, 0])

        inputs = Mock()
        inputs.get.side_effect = mic()
        queues = iter([live.queue.Queue(), inputs])
        live.queue = SimpleNamespace(Queue=lambda **kw: next(queues))
        engine.step_float32_frame.side_effect = [message for message, _ in steps]
        with pytest.raises(StopIteration):
            live.main()
        np.testing.assert_array_equal(filtered, blocks)
        return np.concatenate(blocks)

    return render


@pytest.mark.parametrize("available", [610, 960, 992])
def test_live_fades_only_when_pcm_runs_out_and_resumes(render_live, available):
    # A 20 ms callback has 960 samples. Run dry within a callback, exactly at
    # the boundary or just after it. Resume on a final patch after two silent blocks.
    before = DuplexFrameOutput(frame_index=0, pcm_patches=[b"\x00\x40" * available])
    after = DuplexFrameOutput(frame_index=1, pcm_patches=[b"\x00\xc0" * 660], reply_finished=True)
    audio = render_live([(before, 4), (after, 1)])
    edge = 370 if available == 610 else 960
    assert np.all(audio[:edge] == .5)
    np.testing.assert_allclose(audio[edge:edge + 240], np.linspace(.5, 0, 240), atol=1e-7)
    assert np.all(audio[edge + 240:3840] == 0)
    np.testing.assert_allclose(audio[3840:4080], np.linspace(0, -.5, 240), atol=1e-7)
    assert np.all(audio[4080:4500] == -.5) and np.all(audio[4500:] == 0)


def test_live_never_dips_between_on_time_patches_or_after_a_hard_cut(render_live):
    first = DuplexFrameOutput(frame_index=0, pcm_patches=[b"\x00\x40" * 960])
    next_patch = DuplexFrameOutput(frame_index=1, pcm_patches=[b"\x00\x40" * 960])
    cut = DuplexFrameOutput(frame_index=2, yield_fired=True, reply_finished=True)
    fresh = DuplexFrameOutput(frame_index=3, reply_started=True, pcm_patches=[b"\x00\xc0" * 960])
    audio = render_live([(first, 1), (next_patch, 2), (cut, 1), (fresh, 1)])
    assert np.all(audio[:1920] == .5)
    assert np.all(audio[2160:3840] == 0)
    assert np.all(audio[3840:] == -.5)

"""Exercise the live mic loop with finite input queues and no audio devices."""

from __future__ import annotations

import importlib.util
import json
import queue
import sys
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.engine import DuplexFrameOutput
from amphionlive_mlx.spec import FRAME_SAMPLES, AmphionLiveSpec
from amphionlive_mlx.thinker import ThinkerSessionState


class _FiniteQueue(queue.Queue):
    def get(self, block=True, timeout=None):
        if block and self.empty():
            if timeout is not None:
                pytest.fail("waited for a future echo reference")
            raise StopIteration
        return super().get(block=False)


@pytest.mark.parametrize("mode", ["backlog", "disabled", "late_reference"])
def test_live_queued_pcm_preserves_frame_order_and_backlog(monkeypatch, tmp_path, mode):
    sd = Mock()
    sd.InputStream.return_value = sd.OutputStream.return_value = nullcontext()
    sd.InputStream.return_value.latency = 0.0
    monkeypatch.setitem(sys.modules, "sounddevice", sd)
    module = importlib.util.spec_from_file_location("live_cli", MAC_DIR / "live.py")
    live = importlib.util.module_from_spec(module)
    module.loader.exec_module(live)
    trace = tmp_path / "trace.jsonl"
    args = ["live.py", "--pair-listening", "--yield-trace", str(trace)]
    if mode != "late_reference":
        args.append("--no-aec")
    monkeypatch.setattr(sys, "argv", args)

    # Nine full frames and a partial frame exercise the eight-frame bound.
    played, mic = _FiniteQueue(), _FiniteQueue()
    queues = iter([played, mic])
    live.queue = SimpleNamespace(Queue=lambda **kw: next(queues), Empty=queue.Empty)
    chunks = [np.full(320, i, dtype=np.float32) for i in range(12 if mode == "late_reference" else 38)]
    for chunk in chunks:
        mic.put(chunk)
    aec = Mock(enabled=True)
    aec.process.side_effect = lambda near, far: near + far
    live.EchoCanceller = Mock(return_value=aec)
    if mode == "late_reference":
        for chunk in chunks[:6]:
            played.put(chunk + 10)

    spec = AmphionLiveSpec(model_dir=MAC_DIR)
    state = ThinkerSessionState(mode="qa", decode_preset=spec.decode_preset, system_ids=[], prev_token_id=0, kv_cache=[])
    engine = Mock(pair_listening=mode != "disabled")
    engine.spec = spec
    engine.open_session.return_value = SimpleNamespace(thinker=state, draining_reply_id=None)
    live.AmphionLiveMLXEngine = Mock(return_value=engine)

    def advance(_session, frame, *, playback_pending, **kwargs):
        index = engine.step_float32_frame.call_count - 1
        if mode == "late_reference" and index == 0:
            # No complete future frame has echo references yet.
            assert not kwargs
            for chunk in chunks[6:]:
                played.put(chunk + 10)
        return DuplexFrameOutput(frame_index=index)

    engine.step_float32_frame.side_effect = advance
    with pytest.raises(StopIteration):
        live.main()

    expected = np.concatenate(chunks)
    if mode == "late_reference":
        assert aec.process.call_count == len(chunks)
        expected = 2 * expected + 10
    calls = engine.step_float32_frame.call_args_list
    assert len(calls) == len(chunks) // 4
    lengths = []
    for i, call in enumerate(calls):
        start = i * FRAME_SAMPLES
        np.testing.assert_array_equal(call.args[1], expected[start:start + FRAME_SAMPLES])
        if "queued_pcm" not in call.kwargs:
            lengths.append(0)
            continue
        queued = call.kwargs["queued_pcm"]
        assert queued.dtype == np.float32 and queued.flags.c_contiguous
        assert queued.size > 0 and queued.size % FRAME_SAMPLES == 0
        lengths.append(queued.size // FRAME_SAMPLES)
        start += FRAME_SAMPLES
        np.testing.assert_array_equal(queued, expected[start:start + queued.size])
    assert lengths == {
        "backlog": [7, 6, 5, 4, 3, 2, 1, 0, 0],
        "disabled": [0] * 9,
        "late_reference": [0, 1, 0],
    }[mode]
    backlog = [json.loads(row)["mic_backlog_ms"] for row in trace.read_text().splitlines()]
    assert backlog == [20 * (len(chunks) - 4 * (i + 1)) for i in range(len(calls))]

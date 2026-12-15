"""Exercise the shared Colab entry points and offline audio path without model weights."""
from io import StringIO
from pathlib import Path
import re
import shutil
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest
import soundfile as sf
import torch

from colab import notebook, offline

ROOT = Path(__file__).resolve().parents[2]


def test_shared_notebook_links_match_across_entry_points():
    links = {}
    for entry in ("README.md", "README.zh-CN.md", "harness/hosts/web/index.html"):
        rows = [line for line in (ROOT / entry).read_text().splitlines() if "colab.research.google.com/" in line]
        assert len(rows) == 4
        for size in ("0.6B", "1.7B", "4B", "9B"):
            # The description after the link can compare the model with another size.
            row, = [line for line in rows if size in line.partition("https://colab.research.google.com/")[0]]
            url, = re.findall(r"https://colab[.]research[.]google[.]com/drive/[A-Za-z0-9_-]+", row)
            assert links.setdefault(size, url) == url
    assert len(set(links.values())) == 4


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="decoding the Colab examples needs ffmpeg")
def test_examples_keep_only_user_speech_and_preserve_the_gap(tmp_path):
    clips = {}
    for source in ("Short question", *notebook.EXAMPLES):
        folder = tmp_path / source
        folder.mkdir()
        clip, rate = sf.read(notebook.prepare(source, folder))
        assert rate == 16000 and clip.ndim == 1
        clips[source] = clip
    full = clips["Two turns"]
    assert len(full) == 21.2 * rate
    assert np.array_equal(full[:46400], clips["Greeting"])
    assert np.array_equal(full[174400:], clips["Coding question"])
    assert np.max(np.abs(full[3 * rate:10 * rate])) < 0.001  # no assistant from the stereo source
    assert all(np.max(np.abs(audio)) > 0.1 for audio in clips.values())


def test_cancel_releases_the_cell_without_starting_inference(tmp_path, monkeypatch):
    output = Mock()
    output.eval_js.return_value = None
    monkeypatch.setitem(sys.modules, "google.colab", SimpleNamespace(files=None, output=output))
    assert notebook.prepare("Record", tmp_path) is None
    assert "MediaRecorder" in output.eval_js.call_args.args[0]
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize("size,fp16,nf4", [
    ("0.6B", True, False), ("1.7B", True, False), ("4B", True, True),
    ("4B", False, False), ("9B", False, False),
])
def test_generate_runs_offline_in_the_isolated_environment(size, fp16, nf4, monkeypatch, tmp_path):
    proc = Mock(stdin=StringIO(), stdout=iter(["loading\n", f"ready {tmp_path}/a\n", f"ready {tmp_path}/b\n"]))
    proc.poll.return_value = None
    start = Mock(return_value=proc)
    monkeypatch.setattr(subprocess, "Popen", start)
    demo = notebook.Demo(size, fp16, nf4)
    for folder in (tmp_path / "a", tmp_path / "b"):
        assert demo.generate(folder) == folder / "output"
    assert proc.stdin.getvalue().splitlines() == [str(tmp_path / "a"), str(tmp_path / "b")]
    demo.close()
    proc.kill.assert_called_once()
    proc.wait.assert_called_once()
    start.assert_called_once()
    args, = start.call_args.args
    assert args[-2:] == ["colab.offline", f"/content/amphionlive-weights/{size}"]
    assert start.call_args.kwargs["cwd"] == ROOT / "model_serving"
    env = start.call_args.kwargs["env"]
    assert env["AMPHIONLIVE_CUDA_DTYPE"] == ("float16" if fp16 else "bfloat16")
    assert env["AMPHIONLIVE_THINKER_NF4"] == str(int(nf4))


def test_worker_reports_failure_and_cannot_reuse_stale_output(monkeypatch, tmp_path):
    proc = Mock(stdin=StringIO(), stdout=iter(["no GPU available\n"]))
    monkeypatch.setattr(subprocess, "Popen", Mock(return_value=proc))
    demo = notebook.Demo("9B", False, False)
    with pytest.raises(RuntimeError, match="no GPU available"):
        demo.generate(tmp_path)
    assert demo.process is None


def test_worker_starts_a_clean_session_per_clip(tmp_path, monkeypatch):
    factory = Mock()
    load = Mock(return_value=factory)
    monkeypatch.setattr(offline, "load_model_once", load)
    sessions = []

    def capture(session, samples, destination):
        sessions.append(session)
        assert samples.tolist() == [42] and destination.name == "output"

    monkeypatch.setattr(offline, "render", capture)
    factory.side_effect = [object(), object()]
    paths = [tmp_path / name for name in ("first", "second")]
    for folder in paths:
        folder.mkdir()
        sf.write(folder / "input.wav", np.array([42], dtype=np.int16), 16000)
    monkeypatch.setattr(sys, "stdin", StringIO("".join(f"{path}\n" for path in paths)))
    offline.run(tmp_path)
    load.assert_called_once_with(tmp_path)
    assert len(sessions) == 2 and sessions[0] is not sessions[1]


def test_offline_session_preserves_user_timing_and_finishes_late_audio(tmp_path):
    session = Mock(reply=None, draining=set())
    samples = np.zeros(2 * offline.FRAME + 1, dtype=np.int16)
    samples[0], samples[-1] = 16384, -16384

    def push(block):
        index = session.push_audio.call_count
        if index == 30:
            session.reply = {"rid": 1}
        if index == 33:
            return [{"type": "audio", "frame": 32, "pcm48k": torch.full((7680,), 0.25)}]
        if index == 37:
            session.reply = None
            session.draining.add(1)
        if index == 60:
            session.draining.clear()
            return [{"type": "audio", "frame": 58, "pcm48k": torch.full((7680,), -0.25)}]
        return []

    session.push_audio.side_effect = push
    session.close.return_value = []
    offline.render(session, samples, tmp_path / "out")
    session.close.assert_called_once()
    frames = torch.cat([args.args[0] for args in session.push_audio.call_args_list])
    np.testing.assert_array_equal(frames[:len(samples)].numpy(), samples / 32768)
    assert not frames[len(samples):].any()
    stereo, rate = sf.read(tmp_path / "out/stereo_48k.wav")
    assert rate == 48000 and stereo.shape == (60 * 3840, 2)
    np.testing.assert_array_equal(stereo[:len(samples) * 3:3, 0], samples / 32768)
    assert not stereo[len(samples) * 3:, 0].any()
    assert not stereo[:32 * 3840, 1].any()
    assert np.all(stereo[32 * 3840:34 * 3840, 1] == 0.25)
    assert not stereo[34 * 3840:58 * 3840, 1].any()
    assert np.all(stereo[58 * 3840:, 1] == -0.25)


def test_silent_model_is_reported_and_session_is_closed(tmp_path):
    session = Mock(reply=None, draining=set())
    session.push_audio.return_value = session.close.return_value = []
    with pytest.raises(RuntimeError, match="No speech"):
        offline.render(session, np.ones(200, dtype=np.int16), tmp_path / "out")
    session.close.assert_called_once()
    assert session.push_audio.call_count < 100

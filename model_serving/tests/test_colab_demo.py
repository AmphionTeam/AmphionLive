"""Check that a notebook and its serving profile agree before downloading weights."""
import io
import json
from pathlib import Path
import runpy
import subprocess
from unittest.mock import Mock

import pytest


DEMO = Path(__file__).resolve().parents[2] / "examples" / "colab"


@pytest.mark.parametrize("name,memory,capability,size,slots,patches,precision", [
    ("Free-T4", 14913, "7.5", "1.7B", "2048", "32", "float16"),
    ("Paid-GPU", 22500, "8.9", "4B", "4096", "64", "bfloat16"),
])
def test_notebook_launches_a_single_local_voice_session(
        name, memory, capability, size, slots, patches, precision, monkeypatch, tmp_path):
    notebook = json.loads((DEMO / f"AmphionLive-{name}.ipynb").read_text())
    preflight = next(cell for cell in notebook["cells"] if cell["cell_type"] == "code")
    monkeypatch.setattr("shutil.which", lambda name: f"/usr/bin/{name}")
    monkeypatch.setattr(subprocess, "check_output", lambda *a, **kw: f"GPU,{capability},{memory}")
    settings = {}
    exec("".join(preflight["source"]), settings)
    assert settings["size"] == size

    launch = runpy.run_path(str(DEMO / "server.py"))["launch"]
    process = Mock()
    process.poll.return_value = None
    start = Mock(return_value=process)
    monkeypatch.setattr(subprocess, "Popen", start)
    monkeypatch.setitem(launch.__globals__, "LOG", tmp_path / "server.log")
    monkeypatch.setitem(launch.__globals__, "urlopen", lambda *a, **kw: io.BytesIO(b'{"ready":true}'))
    proc, port = launch(settings["size"], settings["fp16"])
    assert proc is process
    args = start.call_args.args[0]
    for flag, expected in [("--host", "127.0.0.1"), ("--port", str(port)),
                           ("--max-sessions", "1"), ("--max-slots", slots), ("--dit-patches", patches)]:
        assert args[args.index(flag) + 1] == expected
    assert start.call_args.kwargs["env"]["AMPHIONLIVE_CUDA_DTYPE"] == precision
    assert "--talker-llm-quantization" not in args

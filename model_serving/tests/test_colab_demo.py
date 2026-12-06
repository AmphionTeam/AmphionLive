"""Check that a notebook and its serving profile agree before downloading weights."""
import io
import json
from pathlib import Path
import runpy
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import Mock

import pytest


DEMO = Path(__file__).resolve().parents[2] / "examples" / "colab"


@pytest.mark.parametrize("name,memory,capability,profile,size,slots,patches,precision", [
    ("Free-T4", 14913, "7.5", "1.7B FP16", "1.7B", "2048", "32", "float16"),
    ("Free-T4", 14913, "7.5", "4B NF4", "4B", "2048", "32", "float16"),
    ("Paid-GPU", 22500, "8.9", None, "4B", "4096", "64", "bfloat16"),
])
def test_notebook_launches_a_single_local_voice_session(
        name, memory, capability, profile, size, slots, patches, precision, monkeypatch, tmp_path):
    notebook = json.loads((DEMO / f"AmphionLive-{name}.ipynb").read_text())
    preflight = next(cell for cell in notebook["cells"] if cell["cell_type"] == "code")
    monkeypatch.setattr("shutil.which", lambda name: f"/usr/bin/{name}")
    monkeypatch.setattr(subprocess, "check_output", lambda *a, **kw: f"GPU,{capability},{memory}")
    settings = {}
    code = "".join(preflight["source"])
    if profile:
        code = code.replace('profile = "1.7B FP16"', f'profile = "{profile}"')
    exec(code, settings)
    assert settings["size"] == size

    launch = runpy.run_path(str(DEMO / "server.py"))["launch"]
    process = Mock()
    process.poll.return_value = None
    start = Mock(return_value=process)
    monkeypatch.setattr(subprocess, "Popen", start)
    monkeypatch.setitem(launch.__globals__, "LOG", tmp_path / "server.log")
    monkeypatch.setitem(launch.__globals__, "urlopen", lambda *a, **kw: io.BytesIO(b'{"ready":true}'))
    proc, port = launch(settings["size"], settings["fp16"], settings["quantize_thinker"])
    assert proc is process
    args = start.call_args.args[0]
    for flag, expected in [("--host", "127.0.0.1"), ("--port", str(port)),
                           ("--max-sessions", "1"), ("--max-slots", slots), ("--dit-patches", patches)]:
        assert args[args.index(flag) + 1] == expected
    assert start.call_args.kwargs["env"]["AMPHIONLIVE_CUDA_DTYPE"] == precision
    assert start.call_args.kwargs["env"]["AMPHIONLIVE_THINKER_NF4"] == ("1" if profile == "4B NF4" else "0")
    assert "--talker-llm-quantization" not in args

@pytest.mark.parametrize("name,arguments,outcome,answer", [
    ("get_weather", {"city": "Tokyo"}, "done", "18 degrees"),
    ("get_weather", {"city": "unknown city"}, "failed", "choose one"),
    ("get_agenda", {}, "done", "lunch with Maya"),
    ("unexpected", {}, "failed", "demo supports"),
])
def test_model_tool_call_returns_result_to_same_session_and_browser(monkeypatch, name, arguments, outcome, answer):
    # Only the display wrapper and transport depend on the notebook environment.
    monkeypatch.setitem(sys.modules, "google.colab", SimpleNamespace(output=None))
    monkeypatch.setitem(sys.modules, "IPython.display",
                        SimpleNamespace(HTML=None, display=None, JSON=lambda data: SimpleNamespace(data=data)))
    monkeypatch.setitem(sys.modules, "websockets.sync.client", SimpleNamespace(connect=None))
    call = runpy.run_path(str(DEMO / "call.py"))["Call"](8765)
    call.session = "current"
    call.socket = Mock()
    call.socket.recv.side_effect = [
        json.dumps({"type": "tool_call", "frame": 75, "name": name, "arguments": arguments}), TimeoutError()]
    event, = call.exchange("current", "").data["events"]
    assert event["type"] == "demo.tool" and event["arguments"] == arguments and answer in event["result"]
    response = json.loads(call.socket.send.call_args.args[0])
    assert response == {"type": "input.text", "role": "tool", "tool_call_frame": 75,
                        "text": f"result {outcome}\n{event['result']}"}

"""Check that a notebook and its serving profile agree before downloading weights."""
import io
import json
from pathlib import Path, PurePosixPath
import re
import runpy
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import Mock

import pytest


DEMO = Path(__file__).resolve().parents[2] / "examples" / "colab"


def test_notebook_packs_the_preview_modules_and_their_local_imports(monkeypatch):
    output = Mock()
    monkeypatch.setitem(sys.modules, "google.colab", SimpleNamespace(output=output))
    monkeypatch.setitem(sys.modules, "IPython.display", SimpleNamespace(HTML=str, JSON=None, display=Mock()))
    monkeypatch.setitem(sys.modules, "websockets.sync.client", SimpleNamespace(connect=None))
    runpy.run_path(str(DEMO / "call.py"))["show"](8765)

    expression = output.eval_js.call_args.args[0]
    prefix = f"({(DEMO / 'call.js').read_text()})(..."
    assert expression.startswith(prefix)
    (_, _, _, modules), _ = json.JSONDecoder().raw_decode(expression[len(prefix):])
    assert {"workspace-preview.js", "service-calls.js", "voice-clone.js"} <= modules.keys()
    for name, source in modules.items():
        for dependency in re.findall(r"""^import .+? from ['"]\./([^'"]+)['"];""", source, re.MULTILINE):
            assert str(PurePosixPath(name).parent / dependency) in modules, (name, dependency)


@pytest.mark.parametrize("size,memory,capability,quantized,slots,patches,precision", [
    ("0.6B", 14913, "7.5", False, "2048", "32", "float16"),
    ("1.7B", 14913, "7.5", False, "2048", "32", "float16"),
    ("4B", 14913, "7.5", True, "2048", "32", "float16"),
    ("4B", 22500, "8.9", False, "4096", "64", "bfloat16"),
    ("9B", 40000, "8.0", False, "4096", "64", "bfloat16"),
])
def test_notebook_launches_a_single_local_voice_session(
        size, memory, capability, quantized, slots, patches, precision, monkeypatch, tmp_path):
    notebook = json.loads((DEMO / f"AmphionLive-{size}.ipynb").read_text())
    preflight = next(cell for cell in notebook["cells"] if cell["cell_type"] == "code")
    monkeypatch.setattr("shutil.which", lambda name: f"/usr/bin/{name}")
    monkeypatch.setattr(subprocess, "check_output", lambda *a, **kw: f"GPU,{capability},{memory}")
    settings = {}
    exec("".join(preflight["source"]), settings)
    assert settings["quantize_thinker"] is quantized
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
    assert start.call_args.kwargs["env"]["AMPHIONLIVE_THINKER_NF4"] == ("1" if quantized else "0")
    assert ("--no-memory-tool" in args) == (size != "9B")
    assert "--talker-llm-quantization" not in args

@pytest.mark.parametrize("name,arguments,outcome,answer", [
    ("get_weather", {"city": "Tokyo"}, "done", "18 degrees"),
    ("get_weather", {"city": "unknown city"}, "failed", "choose one"),
    ("get_agenda", {}, "done", "lunch with Maya"),
    ("unexpected", {}, "failed", "unavailable in this scene"),
])
def test_model_tool_call_returns_result_to_same_session_and_browser(monkeypatch, name, arguments, outcome, answer):
    # Only the display wrapper and transport depend on the notebook environment.
    monkeypatch.setitem(sys.modules, "google.colab", SimpleNamespace(output=None))
    monkeypatch.setitem(sys.modules, "IPython.display",
                        SimpleNamespace(HTML=None, display=None, JSON=lambda data: SimpleNamespace(data=data)))
    socket = Mock()
    socket.recv.side_effect = [
        json.dumps({"type": "session.ready"}),
        json.dumps({"type": "tool_call", "frame": 75, "name": name, "arguments": arguments}),
        TimeoutError(),
    ]
    monkeypatch.setitem(sys.modules, "websockets.sync.client", SimpleNamespace(connect=Mock(return_value=socket)))
    call = runpy.run_path(str(DEMO / "call.py"))["Call"](8765)
    session = call.start(use_tools=True).data["id"]
    try:
        event, = call.exchange(session, "").data["events"]
    finally:
        call.stop(session)
    assert event["type"] == "demo.tool" and event["arguments"] == arguments and answer in event["result"]
    response = json.loads(socket.send.call_args.args[0])
    assert response == {"type": "input.text", "role": "tool", "tool_call_frame": 75,
                        "text": f"result {outcome}\n{event['result']}"}

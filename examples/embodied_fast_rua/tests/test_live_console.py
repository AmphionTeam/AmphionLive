"""Local integration checks. Run after prepare.sh --source-only with harness dependencies."""

import json
import sys
import wave
from pathlib import Path
from types import SimpleNamespace
from urllib.request import urlopen

import numpy as np
import pytest
from websockets.exceptions import InvalidStatus
from websockets.sync.client import connect
from websockets.sync.server import serve

ROOT = Path(__file__).resolve().parents[1]
RUA = ROOT / ".runtime/Fast-RUA"
sys.path[:0] = [str(ROOT), str(RUA / "harness/src"), str(RUA)]

import duplex_fastrua_bridge as bridge
import live_console as console
import voice_inputs
from live_episode import Runner, Voice


@pytest.fixture
def scene(tmp_path, monkeypatch):
    monkeypatch.setattr(console, "D", tmp_path)
    monkeypatch.setattr(voice_inputs, "DIRECTORY", tmp_path)
    hub = console.Hub(console.options([]))
    hub.state.update(events=[], prompts=False)
    hub.active = console.Scene(hub)
    hub.active.ready("reset")
    yield hub.active
    hub.active.finished.set()
    hub.active.file.close()


def test_loopback_console(scene):
    with serve(
        scene.h.serve, "127.0.0.1", 0, process_request=console.respond
    ) as server:
        worker = console.job(server.serve_forever)
        try:
            port = server.socket.getsockname()[1]
            host = f"127.0.0.1:{port}"
            for path in ("/", "/meter.js", "/ui.js"):
                with urlopen("http://" + host + path, timeout=3) as res:
                    assert res.status == 200 and res.read()
            with pytest.raises(InvalidStatus) as exc:
                connect(
                    "ws://" + host + "/live",
                    origin="https://invalid.example",
                    proxy=None,
                )
            assert exc.value.response.status_code == 403
            with connect(
                "ws://" + host + "/live", origin="http://" + host, proxy=None
            ) as ws:
                assert json.loads(ws.recv(timeout=2))["phase"] == "ready"
                ws.send("switch")  # no prompts installed
                ws.send("mic")
                assert json.loads(ws.recv(timeout=2))["mic"]
                ws.send(b"short")
                ws.send(bytes(bridge.BYTES_PER_FRAME))
                ws.send("off")
                assert not json.loads(ws.recv(timeout=2))["mic"]
                assert not scene.pcm
            assert scene.commands.get(timeout=2).kind == "HARD_ABORT"
        finally:
            server.shutdown()
            worker.join(3)


def delegate(voice, kind, text):
    voice.handle_ws_message(
        json.dumps(
            {
                "type": "tool_call",
                "name": "delegate",
                "arguments": {"kind": kind, "text": text},
            }
        )
    )


def test_hold_replan_and_stop(scene):
    voice = Voice(scene)
    delegate(voice, "task", "Move above the cabinet")
    assert scene.commands.get_nowait().kind == "START_TASK"
    voice.digest.phase = "moving"
    for delta in ["Wait", ", actually"]:
        voice.handle_ws_message(
            json.dumps({"type": "user.text", "delta": delta, "final": False})
        )
    delegate(voice, "interrupt", "Pick the bowl instead")
    runner = Runner.__new__(Runner)
    runner.a, runner.v, runner.pending, runner.stopped, runner.turns = (
        scene,
        voice,
        None,
        False,
        1,
    )
    host = SimpleNamespace(
        holding=True,
        _tcp=lambda: np.eye(4),
        pictures=lambda: {"wrist": 1, "agentview": 2},
    )
    runner.session = SimpleNamespace(
        host=host,
        step=6,
        step_limit=220,
        over=True,
        goal_from_speech=lambda text: setattr(runner.session, "goal", text),
    )
    calls = []
    runner.native = lambda op, **kw: calls.append(op) or {"result": {"brake_steps": 3}}
    pictures = []
    runner._attach = lambda name, *args: pictures.append(name)
    assert runner.check() == "SPEECH_HOLD"
    runner.rpc("goto_brake")
    assert "Pick the bowl instead" in runner.resolve()
    assert runner.session.goal == "Pick the bowl instead"
    assert set(pictures) == {"updated_wrist", "updated_agentview"}
    assert runner._answer_inner({}) == "Superseded by interruption."
    assert scene.h.state["brakeCount"] == 3
    delegate(voice, "interrupt", "Move back")
    voice.handle_ws_message(
        json.dumps({"type": "user.text", "final": True, "text": "Stop!"})
    )
    delegate(voice, "interrupt", "Pick the bowl")
    assert runner.check() == "HARD_ABORT"
    runner.rpc("goto_brake")
    assert runner.resolve() == "User aborted."
    assert runner.session.finished and scene.commands.empty()
    assert calls == ["goto_brake", "goto_brake"]


def test_prompts_are_audio_only(scene):
    path = voice_inputs.DIRECTORY / "start.wav"
    with wave.open(str(path), "wb") as out:
        out.setparams((1, 2, 16000, 0, "NONE", ""))
        out.writeframes(bytes(2600))
    assert [len(frame) for frame in voice_inputs.clip("start")] == [2560, 2560]
    scene.begin("switch", None)
    assert scene.clips.get_nowait() == "start" and scene.commands.empty()
    scene.cue("change")
    scene.cue("stop")
    assert scene.clips.get_nowait() == "stop" and scene.clips.empty()

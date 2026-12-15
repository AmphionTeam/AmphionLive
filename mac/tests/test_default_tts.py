"""Check the Mac speech choices without loading weights or opening audio devices."""

import importlib
import inspect
import sys
from pathlib import Path
from unittest.mock import Mock

import pytest

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.engine import AmphionLiveMLXEngine
from amphionlive_mlx.spec import kokoro_model
from amphionlive_mlx.talker import MlxAudioTalkerBackend

KOKORO = "mlx-community/Kokoro-82M-bf16"


def test_python_defaults():
    assert inspect.signature(AmphionLiveMLXEngine).parameters["mlx_audio_model"].default == KOKORO
    assert inspect.signature(MlxAudioTalkerBackend).parameters["model_id"].default == KOKORO


def test_local_kokoro_directory(tmp_path):
    config = tmp_path / "config.json"
    config.write_text('{"plbert": {}, "istftnet": {}}')
    assert kokoro_model(str(tmp_path)) == str(tmp_path)
    config.write_text('{"model_type": "other"}')
    with pytest.raises(ValueError, match="Kokoro"):
        MlxAudioTalkerBackend(str(tmp_path))


@pytest.mark.parametrize("entry", ["live", "run_wav", "amphionlive_mlx.server"])
@pytest.mark.parametrize("model", [None, KOKORO, "other/model"])
def test_mac_speech_cli(monkeypatch, entry, model):
    monkeypatch.setitem(sys.modules, "sounddevice", Mock())
    cli = importlib.import_module(entry)
    if entry == "live":
        monkeypatch.setattr(cli, "sd", Mock())
    engine = Mock(side_effect=RuntimeError("stop before loading weights"))
    monkeypatch.setattr(cli, "AmphionLiveMLXEngine", engine)
    argv = [entry, "--input", "unused.wav"] if entry == "run_wav" else [entry]
    if model:
        argv.extend(["--mlx-audio-model", model])
    monkeypatch.setattr(sys, "argv", argv)
    if model == "other/model":
        with pytest.raises(SystemExit) as exc:
            cli.main()
        assert exc.value.code == 2
        engine.assert_not_called()
        return
    with pytest.raises(RuntimeError, match="stop before loading weights"):
        cli.main()
    opts = engine.call_args.kwargs
    assert opts["talker_backend"] == "mlx-audio"
    assert opts["mlx_audio_model"] == KOKORO
    assert opts["default_voice"] == "ryan"

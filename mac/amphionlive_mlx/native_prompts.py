"""Load shared native serving policies from the Mac launchers (PYTHONPATH=mac)."""
import sys
from pathlib import Path

_SERVING = str(Path(__file__).resolve().parents[2] / "model_serving")
if _SERVING not in sys.path:
    sys.path.insert(0, _SERVING)

from amphionlive1 import speech, talker_text
from amphionlive1.checkpoint import resolve_prompt_profile
from amphionlive1.layout import INVALID_TOOL_RESULT, MimoSessionLayout, load_contract, session_context
from amphionlive1.playback import finish_samples, repeat_forms, spoken_units

__all__ = ["INVALID_TOOL_RESULT", "MimoSessionLayout", "load_contract", "resolve_prompt_profile", "session_context",
           "finish_samples", "repeat_forms", "spoken_units", "speech", "talker_text"]

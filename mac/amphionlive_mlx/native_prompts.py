"""Use the native standard-library layout directly from the Mac launchers (PYTHONPATH=mac)."""
import sys
from pathlib import Path

_SERVING = str(Path(__file__).resolve().parents[2] / "model_serving")
if _SERVING not in sys.path:
    sys.path.insert(0, _SERVING)

from amphionlive1.checkpoint import resolve_prompt_profile
from amphionlive1.layout import MimoSessionLayout, load_contract, session_context

__all__ = ["MimoSessionLayout", "load_contract", "resolve_prompt_profile", "session_context"]

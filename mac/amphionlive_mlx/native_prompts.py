"""Load shared native serving policies from the Mac launchers (PYTHONPATH=mac)."""
import sys
from pathlib import Path

_SERVING = str(Path(__file__).resolve().parents[2] / "model_serving")
if _SERVING not in sys.path:
    sys.path.insert(0, _SERVING)

from amphionlive1 import speech, talker_text
from amphionlive1.checkpoint import resolve_prompt_profile
from amphionlive1.layout import INVALID_TOOL_RESULT, MimoSessionLayout, _with_memories, load_contract, session_context
from amphionlive1.playback import finish_samples, repeat_forms, spoken_units

__all__ = ["INVALID_TOOL_RESULT", "MimoSessionLayout", "MLX9BSessionLayout", "load_contract", "resolve_prompt_profile",
           "session_context", "finish_samples", "repeat_forms", "spoken_units", "speech", "talker_text"]


class MLX9BSessionLayout(MimoSessionLayout):
    """Use the shared session and tool policies with the 9B bundle's localized text."""

    def __init__(self, *, delegation_prompts, chinese_prompts, **kwargs):
        super().__init__(**kwargs)
        self.delegation_prompts = delegation_prompts
        self.chinese_prompts = chinese_prompts

    def _training_prompt(self, case: str, language: str) -> str:
        prompt = super()._training_prompt(case, language)
        if case == "delegation":
            return self.delegation_prompts.get(language, prompt)
        return self.chinese_prompts.get(prompt, prompt) if language == "zh" else prompt

    def _assistant_prompt(self, language: str, memories) -> str:
        prompt = self.contract["system_prompt"]
        if language == "zh":
            prompt = self.chinese_prompts.get(prompt, prompt)
        return _with_memories(prompt, memories)

    def tool_block(self, tools: bool | list = True) -> list | None:
        # The 9B Mac bundle keeps QA tool-free even with the assistant prompt.
        return None if tools is False else super().tool_block(tools)

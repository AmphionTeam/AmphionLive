"""Exercise the text sent to mlx-audio without loading the TTS weights."""

from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import Mock

import pytest

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.talker import MlxAudioTalkerBackend, _Qwen3TurnState, spoken_number_words


@pytest.fixture
def talker():
    backend = object.__new__(MlxAudioTalkerBackend)
    backend.model = Mock()
    backend.model._prepare_generation_inputs.return_value = (None, None, None)
    backend.model.generate.return_value = []
    backend.model_id = "kokoro"
    backend.lang_code = "a"
    backend.use_number_words = True
    return backend


@pytest.mark.parametrize("text,expected", [
    ("2 + 2 equals 4.", "two plus two equals four."),
    ("2+2=4.", "two plus two equals four."),
    ("3 × 4 = 12.", "three times four equals twelve."),
    ("10÷2 = 5.", "ten divided by two equals five."),
    ("Use C++ and print 5 = 5.", "Use C++ and print five equals five."),
    ("I write C++.", "I write C++."),
    ("Grades A+ and B+.", "Grades A+ and B+."),
    ("Call +44.", "Call +forty-four."),
    ("Range 2-4.", "Range two to four."),
    ("答案是2+2。", "答案是2+2。"),
])
def test_arithmetic_is_spoken_only_in_english_clauses(talker, text, expected):
    turn = _Qwen3TurnState(reply_id=1, next_patch_frame=0, voice="serena", text=text)
    talker._q3_extract_clauses(turn)
    assert turn.clause_queue == [text]
    talker._q3_start_clause(turn, turn.clause_queue.pop())
    assert talker.model._prepare_generation_inputs.call_args.args[0] == expected
    assert turn.text == text
    talker._synthesize_clause(text, "serena")
    assert talker.model.generate.call_args.kwargs["text"] == expected


def test_arithmetic_respects_number_words_opt_out_and_dots_stream(talker):
    talker.use_number_words = False
    text = "2 + 2 equals 4."
    turn = _Qwen3TurnState(reply_id=1, next_patch_frame=0, voice="serena")
    talker._q3_start_clause(turn, text)
    assert talker.model._prepare_generation_inputs.call_args.args[0] == text
    talker._synthesize_clause(text, "serena")
    assert talker.model.generate.call_args.kwargs["text"] == text
    # Dots consumes growing prefixes. Completing the right operand must not rewrite past tokens.
    assert spoken_number_words("2 + 2") == "two + two"

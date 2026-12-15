"""Shared spoken-text policies for short endings and repeated replies."""
import re

# One unit per CJK character, two per English word. These reference rates
# (5 characters/s or 150 words/min) set the text budget, not a playback timer.
_FINISH_UNITS = 3 * 5
_CJK = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7a3\uf900-\ufaff\U00020000-\U000323af]")
_WORD = re.compile(r"[^\W_]+(?:['’][^\W_]+)*")


def spoken_units(spoken: str) -> int:
    """Count the text sent to the voice after normalization, before synthetic tags."""
    words, characters = _CJK.subn(" ", spoken)
    return characters + 2 * len(_WORD.findall(words))


def finish_samples(samples: int, units: int) -> int:
    """Convert the text budget to a per-reply PCM allowance.

    Neither voice provides word timestamps. Estimate the unspoken fraction from
    the fraction of this reply's audio left to play. An empty transcript gives
    no evidence for keeping an ending. The player also checks playback began.
    """
    if units <= 0:
        return 0
    return min(samples, samples * _FINISH_UNITS // units)


def repeat_forms(text: str) -> tuple[str, ...]:
    """Complete utterances eligible for an exact playback match, including the recorded Mandarin variant."""
    text = text.strip()
    for phrase, equivalent in (('，没法查', '，查不了'), ('，查不了', '，没法查')):
        if text.count(phrase) == 1:
            return text, text.replace(phrase, equivalent)
    return (text,)

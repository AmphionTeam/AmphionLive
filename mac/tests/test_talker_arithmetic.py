"""Exercise the text sent to both Mac Talkers without loading the TTS weights."""

from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import Mock

import pytest

MAC_DIR = Path(__file__).resolve().parents[1]
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.talker import (
    DEFAULT_MAX_PATCHES, DotsTalkerMLX, MlxAudioTalkerBackend, TalkerFrameInput,
    spoken_number_words, stable_text_length,
)


@pytest.fixture
def talker():
    backend = object.__new__(MlxAudioTalkerBackend)
    backend.model = Mock()
    backend.model.generate.return_value = []
    backend.model_id = "kokoro"
    backend.default_voice = "ryan"
    backend.lang_code = "a"
    backend.use_number_words = True
    backend.patch_bytes = 4
    return backend


@pytest.mark.parametrize("voice,default,english,mandarin", [
    (None, "ryan", "am_michael", "zm_yunxi"),
    ("marin", "serena", "af_heart", "zf_xiaoxiao"),
    ("cove", "ryan", "am_michael", "zm_yunxi"),
    ("vivian", "ryan", "af_bella", "zf_xiaobei"),
    ("zm_yunjian", "ryan", "am_michael", "zm_yunjian"),
    ("zf_xiaoni", "ryan", "af_heart", "zf_xiaoni"),
    ("af_bella,af_sky", "ryan", "af_bella,af_sky", "zf_xiaoxiao"),
])
def test_kokoro_voice_selection(talker, voice, default, english, mandarin):
    talker.default_voice = default
    session = talker.new_session(voice)
    assert (session["voice"], session["voice_zh"]) == (english, mandarin)


def test_kokoro_mandarin_prepares_segmentation_and_selects_chinese_voice(talker):
    talker.prepare_language("zh")
    talker.model._get_pipeline.assert_called_once_with("z")
    talker.model._get_pipeline.return_value.g2p.assert_called_once_with("你好。")
    talker.model.generate.assert_not_called()
    session = talker.new_session("ryan")
    talker._synthesize_clause("今天下午三点。", session["voice"], voice_zh=session["voice_zh"])
    talker.model.generate.assert_called_once_with(text="今天下午三点。", voice="zm_yunxi", lang_code="z")


@pytest.mark.parametrize("language,text,expected,voice,lang_code", [
    ("zh", "1+1=2", "1加1等于2", "zm_yunxi", "z"),
    ("zh", "1+1等于2。", "1加1等于2。", "zm_yunxi", "z"),
    ("en", "答案是2+2。", "答案是2加2。", "zm_yunxi", "z"),
    ("zh", "42", "42", "zm_yunxi", "z"),
    ("zh", "Hello!", "Hello!", "am_michael", "a"),
    ("en", "1+1=2", "one plus one equals two", "am_michael", "a"),
])
def test_kokoro_numeric_replies_follow_session_language(talker, language, text, expected, voice, lang_code):
    talker.step_frame(talker.new_session("ryan"), TalkerFrameInput(
        frame_index=0, language=language, reply_id=1, reply_started=True,
        reply_text_delta=text, reply_finished=True,
    ))
    talker.model.generate.assert_called_once_with(text=expected, voice=voice, lang_code=lang_code)


@pytest.mark.parametrize("interrupt", [False, True])
def test_live_clause_synthesis_defers_work_while_audio_is_available(talker, interrupt):
    talker._synthesize_clause = Mock(side_effect=[
        (b"a" * 64, "First."), (b"b" * 64, "Second."), (b"c" * 3, "Third."),
    ])
    session = talker.new_session("ryan")
    first = talker.step_frame(session, TalkerFrameInput(
        frame_index=0, reply_id=1, reply_started=True, reply_text_delta="First. Second. Third.",
        reply_finished=True, ready_patches=8,
    ))
    second = talker.step_frame(session, TalkerFrameInput(frame_index=1, ready_patches=8))
    assert talker._synthesize_clause.call_count == 1
    assert b"".join(first.pcm_patches + second.pcm_patches) == b"a" * 64
    assert session["buffered_text"].strip() == "Second. Third."
    third = talker.step_frame(session, TalkerFrameInput(
        frame_index=2, ready_patches=8, yield_fired=interrupt,
    ))
    if interrupt:
        assert third.reply_done_reason == "yield" and not third.pcm_patches
        assert not session["buffered_text"] and not session["pending_pcm"]
        assert talker._synthesize_clause.call_count == 1
        return
    assert talker._synthesize_clause.call_count == 2
    fourth = talker.step_frame(session, TalkerFrameInput(frame_index=3, ready_patches=8))
    last = talker.step_frame(session, TalkerFrameInput(frame_index=4, ready_patches=8))
    assert b"".join(third.pcm_patches + fourth.pcm_patches + last.pcm_patches) == b"b" * 64 + b"ccc"
    assert last.reply_done_reason == "eos" and last.spoken_text == "First. Second. Third."


def test_live_clause_audio_can_fill_the_player_without_flushing_a_long_answer(talker):
    session = talker.new_session("ryan")
    assert session["voice"] == "am_michael"
    talker.prepare_language("en")
    talker.model._get_pipeline.assert_called_once_with("a")
    # More than 80 seconds of 160 ms patches, including a partial last patch.
    pcm = bytes(i % 256 for i in range(526 * talker.patch_bytes + 2))
    talker._synthesize_clause = Mock(return_value=(pcm, "Long answer."))
    first = talker.step_frame(session, TalkerFrameInput(
        frame_index=0, reply_id=1, reply_started=True, reply_text_delta="Long answer.",
        reply_finished=True, ready_patches=8,
    ))
    assert len(first.pcm_patches) == 8 and first.reply_done_reason is None
    pause = talker.step_frame(session, TalkerFrameInput(frame_index=1, ready_patches=0))
    assert not pause.pcm_patches and pause.reply_done_reason is None
    audio = list(first.pcm_patches)
    for i in range(2, 180):
        chunk = talker.step_frame(session, TalkerFrameInput(frame_index=i, ready_patches=3))
        audio.extend(chunk.pcm_patches)
        if chunk.reply_done_reason:
            break
        assert len(chunk.pcm_patches) == 3
    assert chunk.reply_done_reason == "eos" and chunk.spoken_text == "Long answer."
    assert b"".join(audio) == pcm and not session["pending_pcm"]
    talker._synthesize_clause.assert_called_once()


@pytest.mark.parametrize("interrupt", [False, True])
def test_kokoro_replacement_discards_pending_audio_and_text(talker, interrupt):
    talker._synthesize_clause = Mock(side_effect=[(b"old!" * 16, "Old."), (b"new!", "New.")])
    session = talker.new_session()
    first = talker.step_frame(session, TalkerFrameInput(
        frame_index=0, reply_id=1, reply_started=True, reply_text_delta="Old. Unspoken.",
        reply_finished=True, ready_patches=1,
    ))
    assert first.pcm_patches == [b"old!"] and session["pending_pcm"] and session["buffered_text"]
    if interrupt:
        stopped = talker.step_frame(session, TalkerFrameInput(frame_index=1, yield_fired=True))
        assert stopped.reply_done_reason == "yield" and not stopped.pcm_patches
        assert not session["pending_pcm"] and not session["buffered_text"]
    new = talker.step_frame(session, TalkerFrameInput(
        frame_index=2, reply_id=2, reply_started=True, reply_text_delta="New.",
        reply_finished=True, ready_patches=1,
    ))
    assert new.audio_reply_id == 2 and new.reply_done_reason == "eos"
    assert new.pcm_patches == [b"new!"] and new.spoken_text == "New."
    assert [call.args[0] for call in talker._synthesize_clause.call_args_list] == ["Old.", "New."]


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
    ("It costs $3.50.", "It costs three dollars and fifty cents."),
    ("The value is 3.14.", "The value is three point one four."),
    ("It is -1 °C.", "It is minus one degree Celsius."),
    ("Expect −5.5℃.", "Expect minus five point five degrees Celsius."),
    ("最低−5.5℃。", "最低零下五点五摄氏度。"),
    ("预报18-25 ℃。", "预报十八到二十五摄氏度。"),
    ("It is time to meet at 10:05.", "It is time to meet at ten oh five."),
    ("The total we expect is $1,200.50.", "The total we expect is one thousand two hundred dollars and fifty cents."),
    ("It costs $1.5 million.", "It costs one point five million dollars."),
])
def test_kokoro_streams_numbers_and_arithmetic_as_one_clause(talker, text, expected):
    session = talker.new_session()
    for i, char in enumerate(text):
        talker.step_frame(session, TalkerFrameInput(
            frame_index=i, reply_id=1, reply_started=i == 0, reply_text_delta=char,
        ))
        if i < len(text) - 1 or (text[-2].isdigit() and text.endswith(".")):
            talker.model.generate.assert_not_called()
    talker.step_frame(session, TalkerFrameInput(frame_index=len(text), reply_id=1, reply_finished=True))
    talker.model.generate.assert_called_once()
    assert talker.model.generate.call_args.kwargs["text"] == expected


@pytest.mark.parametrize("text,language", [("2 + 2 equals 4.", "en"), ("1+1等于2。", "zh")])
def test_kokoro_arithmetic_respects_number_words_opt_out(talker, text, language):
    talker.use_number_words = False
    talker.step_frame(talker.new_session(), TalkerFrameInput(
        frame_index=0, reply_id=1, reply_started=True, reply_finished=True,
        reply_text_delta=text, language=language,
    ))
    talker.model.generate.assert_called_once()
    assert talker.model.generate.call_args.kwargs["text"] == text


def test_period_after_number_resolves_on_following_space_without_waiting_for_eos(talker):
    session = talker.new_session()
    talker.step_frame(session, TalkerFrameInput(
        frame_index=0, reply_id=1, reply_started=True, reply_text_delta="2+2=4.",
    ))
    talker.model.generate.assert_not_called()
    talker.step_frame(session, TalkerFrameInput(frame_index=1, reply_id=1, reply_text_delta=" "))
    talker.model.generate.assert_called_once_with(text="two plus two equals four.", voice="am_michael", lang_code="a")


def test_dots_normalizes_chinese_numbers_and_preserves_token_positions():
    dots = object.__new__(DotsTalkerMLX)
    dots.use_number_words = True
    pieces = []

    def tokenizer(piece, **kwargs):
        pieces.append(piece)
        return {"input_ids": list(map(ord, piece)), "offset_mapping": [(i, i + 1) for i in range(len(piece))]}

    dots.tokenizer = tokenizer
    turn = Mock(text="有 2 位 2026 级学生，12000 元。", text_finished=True, is_token_cache_dirty=True)
    dots._refresh_tokens(turn)
    assert pieces == ["有", "两", "位", "二零二六", "级学生，一万两千", "元。"]
    said = turn.cached_spoken_text
    assert said == "有 两 位 二零二六 级学生，一万两千 元。"
    assert turn.cached_token_ends == [i + 1 for i, ch in enumerate(said) if ch != " "]
    assert "".join(map(chr, turn.cached_token_ids)) == said.replace(" ", "")


@pytest.mark.parametrize("text,expected", [
    ("2 + 2 equals 4.", "two plus two equals four."),
    ("2+2=4.", "two plus two equals four."),
    ("10÷2 = 5.", "ten divided by two equals five."),
    ("3 × 4 = 12.", "three times four equals twelve."),
    ("2 + 4K.", "two + 4K."),
    ("2 + 1stPlace.", "two + 1stPlace."),
    ("2 +", "two +"),
])
def test_dots_does_not_commit_an_unresolved_operator(text, expected):
    for n in range(1, len(text) + 1):
        prefix = text[:n]
        assert expected.startswith(spoken_number_words(prefix[:stable_text_length(prefix)]))
    dots = object.__new__(DotsTalkerMLX)
    dots.tokenizer = Mock(return_value={"input_ids": [], "offset_mapping": []})
    for enabled in (True, False):
        dots.use_number_words = enabled
        turn = Mock(text=text, text_finished=True, is_token_cache_dirty=True)
        dots._refresh_tokens(turn)
        assert dots.tokenizer.call_args.args[0] == (expected if enabled else text)


@pytest.mark.parametrize("capped", [True, False])
@pytest.mark.parametrize("due,catch_up", [(5, None), (6, 3)])
def test_dots_completion_belongs_to_speaking_turn_even_after_new_header(capped, due, catch_up):
    dots = object.__new__(DotsTalkerMLX)
    dots.use_number_words = True
    dots.tokenizer = Mock(return_value={"input_ids": [1], "offset_mapping": [(0, 4)]})
    turn = Mock(reply_id=3, text="2+2.", text_finished=True, is_token_cache_dirty=True, is_done=False,
                next_patch_frame=due, pushed_tokens=1, tce_pushed=True, patch_count=DEFAULT_MAX_PATCHES if capped else 2)
    session = {"active_turn": turn, "waiting_replies": []}
    dots._run_one_patch = Mock(return_value=True)
    out = dots.step_frame(session, TalkerFrameInput(
        frame_index=5, reply_id=4, reply_started=True, catch_up_reply=catch_up,
    ))
    assert session["waiting_replies"][0].reply_id == 4
    assert out.audio_reply_id == 3 and out.reply_done_reason == "eos"
    assert out.spoken_text == ("" if capped else "two plus two.")


@pytest.mark.parametrize("failed", [True, False])
def test_kokoro_excludes_a_reply_with_missing_audio(talker, failed):
    talker.source_sr = talker.output_sample_rate_hz = 48000
    audio = [Mock(audio=[0.5, 0.25])]
    talker.model.generate.side_effect = [[] if failed else audio, audio]
    session = talker.new_session("ryan")
    first = talker.step_frame(session, TalkerFrameInput(
        frame_index=0, reply_id=8, reply_started=True, reply_text_delta="2+2. "
    ))
    assert not first.spoken_text
    last = talker.step_frame(session, TalkerFrameInput(
        frame_index=1, reply_id=8, reply_text_delta="Yes.", reply_finished=True
    ))
    assert last.audio_reply_id == 8 and last.reply_done_reason == "eos"
    assert last.spoken_text == ("" if failed else "two plus two. Yes.")

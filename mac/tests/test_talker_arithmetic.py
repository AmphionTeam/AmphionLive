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
    DEFAULT_MAX_PATCHES, DotsTalkerMLX, MlxAudioTalkerBackend, TalkerFrameInput, _Qwen3TurnState,
    spoken_number_words, stable_text_length,
)


@pytest.fixture
def talker():
    backend = object.__new__(MlxAudioTalkerBackend)
    backend.model = Mock()
    backend.model._prepare_generation_inputs.return_value = (None, None, None)
    backend.model.generate.return_value = []
    backend.model_id = "kokoro"
    backend.default_voice = "ryan"
    backend.lang_code = "a"
    backend.use_number_words = True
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
    talker._is_qwen3_tts = False
    talker.default_voice = default
    session = talker.new_session(voice)
    assert (session["voice"], session["voice_zh"]) == (english, mandarin)


def test_kokoro_mandarin_prepares_segmentation_and_selects_chinese_voice(talker):
    talker._is_qwen3_tts = False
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
    talker._is_qwen3_tts = False
    talker.patch_bytes = 4
    talker.step_frame(talker.new_session("ryan"), TalkerFrameInput(
        frame_index=0, language=language, reply_id=1, reply_started=True,
        reply_text_delta=text, reply_finished=True,
    ))
    talker.model.generate.assert_called_once_with(text=expected, voice=voice, lang_code=lang_code)


@pytest.mark.parametrize("interrupt", [False, True])
def test_live_clause_synthesis_defers_work_while_audio_is_available(talker, interrupt):
    talker._is_qwen3_tts = False
    talker.patch_bytes = 4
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
    talker._is_qwen3_tts = False
    talker.patch_bytes = 4
    session = talker.new_session("ryan")
    assert session["voice"] == "am_michael"
    talker.prepare_language("en")
    talker.model._get_pipeline.assert_called_once_with("a")
    pcm = bytes(range(202))
    talker._synthesize_clause = Mock(return_value=(pcm, "Long answer."))
    first = talker.step_frame(session, TalkerFrameInput(
        frame_index=0, reply_id=1, reply_started=True, reply_text_delta="Long answer.",
        reply_finished=True, ready_patches=8,
    ))
    assert len(first.pcm_patches) == 8 and first.reply_done_reason is None
    pause = talker.step_frame(session, TalkerFrameInput(frame_index=1, ready_patches=0))
    assert not pause.pcm_patches and pause.reply_done_reason is None
    audio = list(first.pcm_patches)
    for i in range(2, 20):
        chunk = talker.step_frame(session, TalkerFrameInput(frame_index=i, ready_patches=3))
        audio.extend(chunk.pcm_patches)
        if chunk.reply_done_reason:
            break
        assert len(chunk.pcm_patches) == 3
    assert chunk.reply_done_reason == "eos" and chunk.spoken_text == "Long answer."
    assert b"".join(audio) == pcm and not session["pending_pcm"]
    talker._synthesize_clause.assert_called_once()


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
])
def test_english_arithmetic_is_spoken_by_both_backends(talker, text, expected):
    turn = _Qwen3TurnState(reply_id=1, next_patch_frame=0, voice="serena", text=text)
    talker._q3_extract_clauses(turn)
    if text[-2].isdigit() and text.endswith("."):
        assert not turn.clause_queue and turn.consumed_chars == 0
        turn.text_finished = True
        talker._q3_extract_clauses(turn)
    assert turn.clause_queue == [text]
    talker._q3_start_clause(turn, turn.clause_queue.pop())
    assert talker.model._prepare_generation_inputs.call_args.args[0] == expected
    assert turn.text == text
    talker._synthesize_clause(text, "serena")
    assert talker.model.generate.call_args.kwargs["text"] == expected


def test_qwen_keeps_chinese_arithmetic_for_its_own_frontend(talker):
    text = "答案是2+2。"
    turn = _Qwen3TurnState(reply_id=1, next_patch_frame=0, voice="ryan")
    talker._q3_start_clause(turn, text)
    assert talker.model._prepare_generation_inputs.call_args.args[0] == text


def test_arithmetic_respects_number_words_opt_out(talker):
    talker.use_number_words = False
    text = "2 + 2 equals 4."
    turn = _Qwen3TurnState(reply_id=1, next_patch_frame=0, voice="serena")
    talker._q3_start_clause(turn, text)
    assert talker.model._prepare_generation_inputs.call_args.args[0] == text
    talker._synthesize_clause(text, "serena")
    assert talker.model.generate.call_args.kwargs["text"] == text
    talker._synthesize_clause("1+1等于2。", "ryan", language="zh")
    assert talker.model.generate.call_args.kwargs["text"] == "1+1等于2。"


@pytest.mark.parametrize("text,expected", [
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
def test_streaming_number_reaches_both_mlx_audio_backends_as_one_clause(talker, text, expected):
    turn = _Qwen3TurnState(reply_id=1, next_patch_frame=0, voice="ryan")
    for char in text:
        turn.text += char
        talker._q3_extract_clauses(turn)
        if turn.text != text:
            assert not turn.clause_queue
    turn.text_finished = True
    talker._q3_extract_clauses(turn)
    assert turn.clause_queue == [text]
    talker._q3_start_clause(turn, turn.clause_queue.pop())
    assert talker.model._prepare_generation_inputs.call_args.args[0] == expected

    talker._is_qwen3_tts = False
    talker.patch_bytes = 4
    session = talker.new_session("ryan")
    for i, char in enumerate(text):
        talker.step_frame(session, TalkerFrameInput(
            frame_index=i, reply_id=1, reply_started=i == 0, reply_text_delta=char,
        ))
    talker.step_frame(session, TalkerFrameInput(frame_index=len(text), reply_id=1, reply_finished=True))
    talker.model.generate.assert_called_once()
    assert talker.model.generate.call_args.kwargs["text"] == expected


def test_period_after_number_resolves_on_following_space_without_waiting_for_eos(talker):
    turn = _Qwen3TurnState(reply_id=1, next_patch_frame=0, voice="ryan", text="2+2=4.")
    talker._q3_extract_clauses(turn)
    assert not turn.clause_queue
    turn.text += " "
    talker._q3_extract_clauses(turn)
    assert turn.clause_queue == ["2+2=4."]
    assert turn.consumed_chars == 6


@pytest.mark.parametrize("intro,suffix", [
    ("one " * 13, "$1.5 million."),
    ("今天的温度" * 4, "−5.5℃。"),
])
def test_soft_split_keeps_partial_numbers_with_their_units(talker, intro, suffix):
    turn = _Qwen3TurnState(reply_id=1, next_patch_frame=0, voice="ryan", text=intro)
    for char in suffix:
        turn.text += char
        talker._q3_extract_clauses(turn)
    assert turn.clause_queue == [intro + suffix]


def test_soft_split_counts_words_after_a_sentence_boundary(talker):
    turn = _Qwen3TurnState(reply_id=1, next_patch_frame=0, voice="ryan", text="Ready.")
    sentence = "At the bus stop we shared an apple and watched the stars come out."
    for char in " " + sentence:
        turn.text += char
        talker._q3_extract_clauses(turn)
    turn.text_finished = True
    talker._q3_extract_clauses(turn)
    assert turn.clause_queue == ["Ready.", sentence]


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


@pytest.mark.parametrize("capped", [True, False])
def test_qwen_reports_each_normalized_clause_only_at_natural_end(talker, capped):
    turn = _Qwen3TurnState(reply_id=7, next_patch_frame=0, voice="ryan",
                           text="**2+2**. 好。", text_finished=True)
    session = {"active_turn": turn, "waiting_replies": []}
    talker._is_qwen3_tts = True
    talker._q3_tc = Mock()
    real_patch = talker._q3_run_patch

    def patch(turn, out):
        turn.clause_step_count = turn.clause_max_steps if capped and turn.clause_queue else 1
        turn.clause_done = turn.clause_step_count < turn.clause_max_steps
        turn.patch_count += 1
        out.pcm_patches.append(bytes(8))
        return real_patch(turn, out)

    talker._q3_run_patch = patch
    first = talker.step_frame(session, TalkerFrameInput(frame_index=0))
    assert first.audio_reply_id == 7 and first.pcm_patches and not first.spoken_text
    last = talker.step_frame(session, TalkerFrameInput(frame_index=2))
    assert last.audio_reply_id == 7 and last.reply_done_reason == "eos"
    assert last.spoken_text == ("" if capped else "two plus two. 好。")


@pytest.mark.parametrize("text_finished", [False, True])
def test_qwen_patch_limit_preserves_the_end_of_a_finite_answer(talker, text_finished):
    turn = _Qwen3TurnState(
        reply_id=7, next_patch_frame=0, voice="ryan", text_finished=text_finished,
        patch_count=DEFAULT_MAX_PATCHES - 1, clause_queue=["First.", "Last."],
    )
    session = {"active_turn": turn, "waiting_replies": []}
    talker._is_qwen3_tts = True
    talker._q3_tc = Mock()
    real_patch = talker._q3_run_patch

    def patch(turn, out):
        turn.clause_step_count = 1
        turn.clause_done = True
        turn.patch_count += 1
        out.pcm_patches.append(bytes(8))
        return real_patch(turn, out)

    talker._q3_run_patch = patch
    first = talker.step_frame(session, TalkerFrameInput(frame_index=0))
    if not text_finished:
        assert first.reply_done_reason == "eos" and not first.spoken_text
        return
    assert first.reply_done_reason is None and turn.patch_count == DEFAULT_MAX_PATCHES
    last = talker.step_frame(session, TalkerFrameInput(frame_index=2))
    assert last.reply_done_reason == "eos" and last.spoken_text == "First. Last."
    assert turn.patch_count == DEFAULT_MAX_PATCHES + 1 and session["active_turn"] is None


def test_empty_codec_end_can_start_the_next_ready_clause_without_a_gap(talker):
    turn = _Qwen3TurnState(reply_id=7, next_patch_frame=10, voice="ryan", text_finished=True,
                           clause_active=True, patch_count=2, clause_queue=["Next."])
    session = {"active_turn": turn, "waiting_replies": []}
    talker._is_qwen3_tts = True

    def patch(current, out):
        if current.clause_queue:
            current.clause_active = False
        else:
            current.patch_count += 1
            out.pcm_patches.append(b"next")
        return False

    talker._q3_run_patch = patch
    out = talker.step_frame(session, TalkerFrameInput(frame_index=9, catch_up_reply=7))
    assert out.pcm_patches == [b"next"] and turn.next_patch_frame == 11
    assert not turn.clause_queue and turn.spoken_clauses == ["Next."]


@pytest.mark.parametrize("failed", [True, False])
def test_flash_excludes_a_reply_with_missing_audio(talker, failed):
    talker._is_qwen3_tts = False
    talker.source_sr = talker.output_sample_rate_hz = 48000
    talker.patch_bytes = 4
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

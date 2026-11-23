"""When the talker may push a dots token: its word is complete."""
from amphionlive1.talker import _boundary_after


def test_english_waits_for_the_end_of_the_word():
    assert not _boundary_after('Sure, le', 8)          # "le" may become "let"
    assert _boundary_after('Sure, let me', 9)


def test_chinese_does_not_wait_for_punctuation():
    text = '好，我查一下'
    assert _boundary_after(text, 1)                    # 好 before the comma
    assert _boundary_after(text, 3)                    # 我, two characters follow
    assert _boundary_after(text, 4)                    # 查, then 一下
    assert not _boundary_after('好，我查一', 4)           # one character after 查 is not enough


def test_latin_before_chinese_still_waits():
    assert not _boundary_after('打开Flexi我们', 7)       # "Flexi" may grow; scripts can share a pre-token

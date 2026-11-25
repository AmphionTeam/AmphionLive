"""Paralinguistic tags in the talker's text: at least one per reply, stable while the reply streams."""
import pytest

from amphionlive1 import talker_tags

TAGS = talker_tags.spec({'tokens': ['[Laughter]', '[Sigh]', '[Cough]'], 'boundary_rate': 0.3})


def test_every_reply_gets_a_tag_after_its_first_boundary_or_at_its_end():
    text = '好的，我来看一下。这个问题不难！'
    said, ends, placed = talker_tags.insert(text, None, 7, True, TAGS)
    assert placed and said.startswith('好的，' + placed[0])
    assert len(ends) == len(said)
    no_boundary, _, placed = talker_tags.insert('好的', None, 7, False, TAGS)
    assert placed == [] and no_boundary == '好的'
    finished, _, placed = talker_tags.insert('好的', None, 7, True, TAGS)
    assert len(placed) == 1 and finished == '好的' + placed[0]


def test_streaming_prefixes_never_change():
    text = 'Sure, here is what I found. It takes two steps; first open the file, then run it.'
    full, _, _ = talker_tags.insert(text, None, 42, True, TAGS)
    for n in range(1, len(text)):
        part, ends, _ = talker_tags.insert(text[:n], None, 42, False, TAGS)
        assert full.startswith(part), n
        assert ends is None or len(ends) == len(part)


def test_tags_follow_the_source_map_and_only_use_configured_tokens():
    said, said_ends = 'one two, three.', [3, 3, 3, 4, 7, 7, 7, 8, 9, 13, 13, 13, 13, 13, 14]
    tagged, ends, placed = talker_tags.insert(said, said_ends, 3, True, TAGS)
    assert set(placed) <= set(TAGS['tokens'])
    assert len(ends) == len(tagged) and ends == sorted(ends)
    assert talker_tags.insert(said, said_ends, 3, True, TAGS) == (tagged, ends, placed)


def test_spec_is_checked():
    assert talker_tags.spec(None) is None
    with pytest.raises(ValueError):
        talker_tags.spec({'tokens': ['Laughter'], 'boundary_rate': 0.2})
    with pytest.raises(ValueError):
        talker_tags.spec({'tokens': ['[Laughter]'], 'boundary_rate': 2})

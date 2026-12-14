"""What the talker reads (talker_text) and how it is cut into dots tokens (talker.dots_encode).

The Chinese cases come from call 20261126-145956_delegation-4ac29aa8, where the Thinker wrote "有 2 位" / "2026 级" /
"ISCSLP 2026" / "M.Phil. 硕士生" and the talker said "二位", "二千零二十六", and misread 级 and 硕 (byte pieces).
"""
from amphionlive1 import talker_text
from amphionlive1.talker import _boundary_after, dots_encode


def said(text):
    return talker_text.spoken(text)[0]


class CharTokenizer:
    """One token per character, but a space glued to the next character, as byte-level BPE does (" 级")."""

    def __call__(self, text, add_special_tokens=False, return_offsets_mapping=False):
        spans, i = [], 0
        while i < len(text):
            j = i + 2 if text[i] == ' ' and i + 1 < len(text) else i + 1
            spans.append((i, j))
            i = j
        ids = [hash(text[a:b]) & 0xffff for a, b in spans]
        return {'input_ids': ids, 'offset_mapping': spans} if not return_offsets_mapping else _Enc(ids, spans)


class _Enc(dict):
    def __init__(self, ids, spans):
        super().__init__(input_ids=ids, offset_mapping=spans)
        self.input_ids = ids


def test_two_before_a_measure_word_is_liang_even_after_a_space():
    assert said('他目前有 2 位硕士生') == '他目前有 两 位硕士生'
    assert said('有2个') == '有两个'
    assert said('2 万元') == '两 万元'
    assert said('2 月 5 日') == '二 月 五 日'          # February, not "两月"
    assert said('2 号楼') == '二 号楼'


def test_years_cohorts_and_names_are_read_digit_by_digit():
    assert said('从 2023 级到 2026 级都有') == '从 二零二三 级到 二零二六 级都有'
    assert said('2026 届博士') == '二零二六 届博士'
    assert said('在 2026 年') == '在 二零二六 年'
    assert said('2026年') == '二零二六年'
    assert said('在 ISCSLP 2026 做主旨报告') == '在 ISCSLP 二零二六 做主旨报告'
    assert said('2022–2026 届') == '二零二二到二零二六 届'


def test_other_numbers_stay_cardinal_with_liang_for_thousands():
    assert said('共 2026 人') == '共 两千零二十六 人'
    assert said('共 2000 人') == '共 两千 人'
    assert said('12000 元') == '一万两千 元'
    assert said('20000 元') == '两万 元'
    assert said('14 位博士生') == '十四 位博士生'
    assert said('价格是 ¥25.5') == '价格是 二十五点五元'
    assert said('There are 2026 people') == 'There are twenty twenty-six people'   # English unchanged


def test_temperature_units_are_read_in_the_reply_language():
    assert said('今天25℃左右。') == '今天二十五摄氏度左右。'
    assert said('最高25°C左右。') == '最高二十五摄氏度左右。'
    assert said('最低−5.5℃。') == '最低零下五点五摄氏度。'
    assert said('预报18-25 ℃。') == '预报十八到二十五摄氏度。'
    assert said('水温77℉。') == '水温七十七华氏度。'
    assert said('It is 25 ℃ today.') == 'It is twenty-five degrees Celsius today.'
    assert said('It is -1 °C.') == 'It is minus one degree Celsius.'
    assert said('Expect 77°F.') == 'Expect seventy-seven degrees Fahrenheit.'
    assert said('An angle of 25°.') == 'An angle of twenty-five°.'


def test_streaming_temperature_waits_for_the_unit_and_maps_to_its_end():
    for expression, reading in (
        ('-5.5 ℃', '零下五点五摄氏度'),
        ('25 ° C', '二十五摄氏度'),
        ('18-25℃', '十八到二十五摄氏度'),
        ('18℃ - 25 ℃', '十八摄氏度到二十五摄氏度'),
    ):
        intro = '气温'
        text = intro + expression
        for end in range(len(intro) + 1, len(text) + 1):
            assert talker_text.stable_length(text[:end]) == len(intro), text[:end]
        assert talker_text.stable_length(text, finished=True) == len(text)
        assert talker_text.stable_length(text + '。') == len(text) + 1
        spoken, ends = talker_text.spoken(text + '。')
        assert spoken == intro + reading + '。'
        assert ends == [1, 2] + [len(text)] * len(reading) + [len(text) + 1]


def test_spoken_ends_still_cover_every_character():
    text = '他目前有 12 位 M.Phil. 硕士生，2025 级和 2026 级都有。'
    out, ends = talker_text.spoken(text)
    assert len(out) == len(ends) and ends[-1] == len(text)


def test_arithmetic_preserves_operand_and_operator_source_offsets():
    assert talker_text.spoken('2+2=4') == (
        'two plus two equals four', [1]*3 + [2]*6 + [3]*3 + [4]*8 + [5]*4)
    assert talker_text.spoken('2 + 2') == ('two plus two', [1]*3 + [2] + [3]*4 + [4] + [5]*3)
    assert said('2 + 2 equals 4.') == 'two plus two equals four.'
    assert said('3 × 4 = 12.') == 'three times four equals twelve.'
    assert said('10÷2 = 5.') == 'ten divided by two equals five.'
    assert said('C++, A+, +44, v2+3, 2+4K, 2-4.') == 'C++, A+, +forty-four, v2+three, two+4K, two to four.'
    assert said('答案是2+2。') == '答案是二+二。'


def test_streaming_operator_waits_for_a_number_or_end_of_reply():
    for prefix in ('2 +', '2 + ', '2 + 1,', '2 + $87 mil', '2 + 1s'):
        assert prefix[:talker_text.stable_length(prefix)] == '2 '
        assert talker_text.stable_length(prefix, finished=True) == len(prefix)
    assert said('2 +') == 'two +'
    assert said('2 + tea') == 'two + tea'


def test_dots_pieces_leave_out_spaces_before_chinese_only():
    s = '比如 AmphionLive 讲 二零二六 级'
    assert [s[a:b] for a, b in talker_text.dots_pieces(s)] == ['比如 AmphionLive', '讲', '二零二六', '级']
    assert talker_text.dots_pieces('Sure, let me check.') == [(0, 19)]
    assert talker_text.dots_pieces('') == []
    t = ' 他 '
    assert [t[a:b] for a, b in talker_text.dots_pieces(t)] == ['他 ']   # a trailing space waits for what follows


def test_dots_encode_has_no_space_glued_to_chinese_and_ends_index_said():
    s = '有 十四 位'
    ids, ends = dots_encode(CharTokenizer(), s)
    tok = CharTokenizer()
    assert ids == [tok('有')['input_ids'][0], tok('十')['input_ids'][0], tok('四')['input_ids'][0],
                   tok('位')['input_ids'][0]]
    assert [s[e - 1] for e in ends] == ['有', '十', '四', '位']


def test_last_token_before_a_cut_space_is_final_at_once():
    s = '他目前有 十四'
    ids, ends = dots_encode(CharTokenizer(), s)
    assert _boundary_after(s, ends[2])                   # 有: the cut space follows
    assert not _boundary_after(s, ends[-1])              # 四: may still grow


def test_streaming_prefixes_push_the_final_tokens():
    """Committed tokens keep their id and Thinker frame as the reply grows."""
    tok = CharTokenizer()
    for text in ('他目前有 2 位硕士生，都是 2026 级的。', '2 + 2 equals 4.', '2+2=4.', '3 × 4 = 12.',
                 '10÷2 = 5.', '1.5 + 1,200.', '2 + $87 million.', '2 + 1st.', '2 + 1stPlace.',
                 '2 + 1,000th.', '2 + 4K.', 'C++ and +44.'):
        final, offsets = talker_text.spoken(text)
        final_ids, final_ends = dots_encode(tok, final)
        for n in range(1, len(text) + 1):
            prefix = text[:n]
            s, sources = talker_text.spoken(prefix[:talker_text.stable_length(prefix)])
            ids, ends = dots_encode(tok, s)
            for j, end in enumerate(ends):
                if _boundary_after(s, end):
                    assert ids[j] == final_ids[j], (prefix, j)
                    assert sources[end - 1] == offsets[final_ends[j] - 1], (prefix, j)


def test_zh_int_groups_read_from_the_highest():
    from amphionlive1.talker_text import zh_int
    assert zh_int(12000) == '一万两千'                  # was 零一万二千
    assert zh_int(10050) == '一万零五十'                 # was 零一万五十
    assert zh_int(1000500) == '一百万零五百'
    assert zh_int(100010000) == '一亿零一万'
    assert zh_int(120000000) == '一亿两千万'
    assert zh_int(100000) == '十万'
    assert zh_int(1010) == '一千零一十'
    assert zh_int(0) == '零'

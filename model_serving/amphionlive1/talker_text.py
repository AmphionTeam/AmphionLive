"""What the talker reads: the Thinker's reply text with numbers written as words.

dots reads digit strings poorly when it cannot see past them: on the original dots.tts-soar, 30 number sentences
misread about 4 numbers with the full text, about 8 when streamed one token per patch (the duplex talker), and
none with the numbers in words (tmp/tts_numbers, 2026-10-21); live replies starting with a number ("There are
195 countries") came out garbled. The Thinker keeps writing digits (tool calls, screen text); only the talker's
text changes.

``spoken(text)`` returns the spoken text and, for every spoken character, the end offset in ``text`` of what it
was read from. A number's words all map to the end of the number, so the talker can only receive them once the
Thinker has written the whole number (``duplex.bridge_frames`` pairs each talker token with that frame).
``stable_length(text)`` is the prefix of streaming text that can be read now: a trailing number that may still
grow ("1,9") is held back. Pure Python, English and Chinese; anything it does not recognise is left as written.
"""
from __future__ import annotations

import re

_CJK = re.compile(r'[㐀-鿿]')
# A C/F suffix can be followed directly by Chinese text, as in 25°C左右.
_DEGREE = r'\s?(?:[℃℉]|°\s?[CF](?![A-Za-z0-9_]))'
_MINUS = '-−'
_EN_OPERATORS = {'+': 'plus', '×': 'times', '÷': 'divided by', '=': 'equals'}
# After holding a growing number, also hold its operator. An ordinal suffix ("1s", "1st")
# needs a boundary to distinguish a number from an identifier like "1stPlace".
_OPERATOR_TAIL = re.compile(r'(?<=[\w%℃℉])[ \t]*([+×÷=])[ \t]*(?:\d[\d,]*(?:st?|nd?|rd?|th?))?\Z')
# A number with its attached signs: currency, thousands groups, decimals, times, ranges, percent, ordinals, degrees.
_NUM = re.compile(r'(?P<cur>[$€£¥])?(?P<num>\d+(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)'
                  r'(?P<scale> (?:thousand|million|billion|trillion)\b)?'
                  r'(?:(?P<time>:\d{2})|(?P<ord>st|nd|rd|th)\b|(?P<pct>\s?%)'
                  rf'|(?P<deg>{_DEGREE}))?')
_RANGE = re.compile(r'\s?[-–~]\s?(?=[$€£¥]?\d)')   # "1-2", "280–300", "3~5" between two numbers
# A streaming tail that may still change how a number is read: digits and separators, a range sign ("1-" may
# become "1-2"), a temperature that may extend into a range, or a lone currency or minus sign.
_GROW = re.compile(rf'(?:[$€£¥]?\d[\d,.:]*(?:(?:{_DEGREE})?\s?[-–~]\s?[$€£¥]?[\d,.:]*)?'
                   r'(?:\s?(?:[℃℉]|°\s?[CF]?))?[ \t]?|[$€£¥−-])$')

_ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
         'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']
_SCALES = [(10 ** 12, 'trillion'), (10 ** 9, 'billion'), (10 ** 6, 'million'), (1000, 'thousand')]
_ORD = {'one': 'first', 'two': 'second', 'three': 'third', 'five': 'fifth', 'eight': 'eighth', 'nine': 'ninth',
        'twelve': 'twelfth'}
_CUR = {'$': ('dollar', 'dollars', 'cent', 'cents'), '€': ('euro', 'euros', 'cent', 'cents'),
        '£': ('pound', 'pounds', 'penny', 'pence'), '¥': ('yuan', 'yuan', 'fen', 'fen')}
_ZH_DIG = '零一二三四五六七八九'
_ZH_CUR = {'$': '美元', '€': '欧元', '£': '英镑', '¥': '元'}


def en_int(n: int) -> str:
    if n < 20:
        return _ONES[n]
    if n < 100:
        return _TENS[n // 10] + ('' if n % 10 == 0 else '-' + _ONES[n % 10])
    if n < 1000:
        rest = n % 100
        return _ONES[n // 100] + ' hundred' + ('' if rest == 0 else ' ' + en_int(rest))
    for value, name in _SCALES:
        if n >= value:
            rest = n % value
            return en_int(n // value) + ' ' + name + ('' if rest == 0 else ' ' + en_int(rest))
    raise ValueError(n)


def en_year(n: int) -> str:
    """1100-1999 and 2010-2099 as pairs ("nineteen eighty-four", "twenty twenty"); 2000-2009 as "two thousand"."""
    if 2000 <= n <= 2009:
        return 'two thousand' + ('' if n == 2000 else ' ' + _ONES[n - 2000])
    hi, lo = divmod(n, 100)
    return en_int(hi) + (' hundred' if lo == 0 else ' oh ' + _ONES[lo] if lo < 10 else ' ' + en_int(lo))


def en_ordinal(n: int) -> str:
    words = en_int(n)
    head, _, last = words.rpartition(' ')
    last_head, dash, last_tail = last.rpartition('-')
    word = last_tail if dash else last
    word = _ORD.get(word) or (word[:-1] + 'ieth' if word.endswith('y') else word + 'th')
    last = (last_head + '-' + word) if dash else word
    return (head + ' ' + last) if head else last


def en_digits(s: str) -> str:
    return ' '.join(_ONES[int(c)] for c in s)


def en_number(raw: str, year_ok: bool) -> str:
    whole, _, frac = raw.replace(',', '').partition('.')
    if len(whole) > 15:
        return en_digits(whole)
    if year_ok and not frac and ',' not in raw and len(whole) == 4 and 1100 <= int(whole) <= 2099:
        words = en_year(int(whole))
    else:
        words = en_int(int(whole))
    return words + (' point ' + en_digits(frac) if frac else '')


def zh_int(n: int) -> str:
    if n == 0:
        return '零'
    units = ['', '十', '百', '千']
    def below_10k(m: int) -> str:
        out, zero = '', False
        for i in range(3, -1, -1):
            d = m // 10 ** i % 10
            if d:
                if zero and out:
                    out += '零'
                out += ('两' if d == 2 and i == 3 else _ZH_DIG[d]) + units[i]     # 2000: 两千, not 二千
                zero = False
            else:
                zero = True
        return out
    # Groups of four digits, read from the highest: a group below 1000 after a higher one, or after an empty one,
    # starts with 零 ("10050" 一万零五十, "100010000" 一亿零一万; the low-to-high version said 零一万五十).
    groups, big = [], ['', '万', '亿', '万亿']
    while n:
        n, chunk = divmod(n, 10000)
        groups.append(chunk)
    text, gap = '', False
    for i in range(len(groups) - 1, -1, -1):
        chunk = groups[i]
        if not chunk:
            gap = gap or bool(text)
            continue
        if text and (gap or chunk < 1000):
            text += '零'
        text += ('两' if chunk == 2 and i and not text else below_10k(chunk)) + big[i]     # 20000: 两万
        gap = False
    return text[1:] if text.startswith('一十') else text


# Chinese reads a year digit by digit: "2026年", a cohort "2023 级", a graduating class "2026 届".
_ZH_YEAR_AFTER = ('年', '级', '届')
# Measure words after which 2 is read 两 ("2 位" -> 两位). Not 月 ("2 月" is February), 号, 楼 or 级 (二级).
_ZH_LIANG = '万千百亿个只件位条次天年岁本台张辆篇种家周项所门首部份倍场名人页遍句段层双对杯块点分秒小'


def zh_year_like(raw: str, before: str, after: str) -> bool:
    """A four-digit number Chinese reads digit by digit: before 年 / 级 / 届, or a year (1900-2099) right after a
    Latin name ("ISCSLP 2026", "NCMMSC 2026"). The Thinker often writes a space around numbers in Chinese text
    ("2026 级"), so the neighbours are looked at without it."""
    if not (len(raw) == 4 and raw.isdigit()):
        return False
    after, before = after.lstrip(), before.rstrip()
    if after.startswith(_ZH_YEAR_AFTER):
        return True
    return 1900 <= int(raw) <= 2099 and bool(before) and before[-1].isascii() and before[-1].isalpha()


def zh_number(raw: str, before: str, after: str) -> str:
    whole, _, frac = raw.replace(',', '').partition('.')
    if not frac and ',' not in raw and zh_year_like(whole, before, after):   # 2020年 -> 二零二零年
        return ''.join(_ZH_DIG[int(c)] for c in whole)
    if len(whole) > 12 or (len(whole) >= 7 and whole.startswith('1') and not frac and ',' not in raw):
        return ''.join(_ZH_DIG[int(c)] for c in whole)           # phone-like strings digit by digit
    words = zh_int(int(whole)) if len(whole) < 16 else ''.join(_ZH_DIG[int(c)] for c in whole)
    if whole == '2' and not frac and after.lstrip()[:1] and after.lstrip()[:1] in _ZH_LIANG:
        words = '两'
    return words + ('点' + ''.join(_ZH_DIG[int(c)] for c in frac) if frac else '')


def _say(m: re.Match, text: str, zh: bool) -> str:
    cur, raw = m.group('cur'), m.group('num')
    degree = m.group('deg')
    before, after = text[max(0, m.start() - 12):m.start()], text[m.end():m.end() + 4]
    if zh:
        words = zh_number(raw, before, after)
        if m.group('pct'):
            return '百分之' + words
        if m.group('time'):
            minutes = int(m.group('time')[1:])
            return words + '点' + ('' if minutes == 0 else ('零' if minutes < 10 else '') + zh_int(minutes) + '分')
        if degree:
            return words + ('摄氏度' if degree[-1] in 'C℃' else '华氏度')
        return words + (_ZH_CUR[cur] if cur else '')
    if m.group('time'):
        hours, minutes = int(raw.replace(',', '').split('.')[0]), int(m.group('time')[1:])
        return en_int(hours) + ('' if minutes == 0 else ' oh ' + _ONES[minutes] if minutes < 10 else ' ' + en_int(minutes))
    if m.group('ord'):
        return en_ordinal(int(raw.replace(',', '')))
    scale = m.group('scale') or ''
    if cur and scale:   # "$87 million" -> "eighty-seven million dollars", "$1.5 billion" -> "one point five billion dollars"
        return en_number(raw, year_ok=False) + scale + ' ' + _CUR[cur][1]
    if cur:
        one, many, sub_one, sub_many = _CUR[cur]
        whole, _, frac = raw.replace(',', '').partition('.')
        words = en_int(int(whole)) + ' ' + (one if whole == '1' else many)
        if frac and len(frac) == 2 and int(frac):
            words += ' and ' + en_int(int(frac)) + ' ' + (sub_one if frac == '01' else sub_many)
        return words
    words = en_number(raw, year_ok=not m.group('pct') and not degree and not scale) + scale
    if m.group('pct'):
        return words + ' percent'
    if degree:
        unit = 'Celsius' if degree[-1] in 'C℃' else 'Fahrenheit'
        quantity = 'degree' if words == 'one' else 'degrees'
        return f'{words} {quantity} {unit}'
    return words


def spoken(text: str) -> tuple[str, list[int]]:
    """Text with numbers in words, and per spoken character the end offset in ``text`` it was read from."""
    zh = bool(_CJK.search(text))
    out, ends, pos = [], [], 0
    matches = list(_NUM.finditer(text))
    for k, m in enumerate(matches):
        if m.start() < pos:
            continue
        # A digit run glued to letters (v2, mp3, 4K, COVID-19) is a name, not a number: leave it.
        if (m.start() > 0 and text[m.start() - 1].isalpha() and not zh) or \
                (m.end() < len(text) and text[m.end()].isalpha() and not zh and not m.group('ord')):
            continue
        start = m.start()
        negative_temperature = (m.group('deg') is not None and start > pos and text[start - 1] in _MINUS
                                and (start == 1 or not text[start - 2].isdigit()))
        if negative_temperature:
            start -= 1
        # Only the gap between two accepted numbers is arithmetic. Keep the source offset
        # of the sign for each generated character so the bridge uses its Thinker frame.
        sign = text[pos:start].strip(' \t') if pos and not zh else ''
        for i in range(pos, start):
            if text[i] == sign and sign in _EN_OPERATORS:
                word = (' ' if i == pos else '') + _EN_OPERATORS[sign] + (' ' if i + 1 == start else '')
                out.extend(word); ends.extend([i + 1] * len(word))
            else:
                out.append(text[i]); ends.append(i + 1)
        words = _say(m, text, zh)
        if negative_temperature:
            words = ('零下' if zh else 'minus ') + words
        end = m.end()
        # "1-2" / "280–300": say "to" (zh "到") and read the second number too; all of it maps to the range end.
        nxt = matches[k + 1] if k + 1 < len(matches) else None
        gap = _RANGE.match(text, end)
        if nxt is not None and gap is not None and gap.end() == nxt.start():
            second = _say(nxt, text, zh)
            first = m.group('num')
            if zh and len(first) == 4 and first.isdigit() and zh_year_like(
                    nxt.group('num'), text[max(0, nxt.start() - 12):nxt.start()], text[nxt.end():nxt.end() + 4]):
                words = ''.join(_ZH_DIG[int(c)] for c in first)        # "2022–2026 届": both are years
            words += ('到' if zh else ' to ') + second
            end = nxt.end()
        if not zh and out and out[-1].isdigit():
            words = ' ' + words
        out.extend(words); ends.extend([end] * len(words))
        pos = end
    for i in range(pos, len(text)):
        out.append(text[i]); ends.append(i + 1)
    return ''.join(out), ends


_SCALE_TAIL = re.compile(r'[$€£¥]?\d[\d,.]* ([a-z]{0,9})$')
_SCALE_WORDS = ('thousand', 'million', 'billion', 'trillion')


def stable_length(text: str, finished: bool = False) -> int:
    """How much of a streaming reply can be read now: up to a trailing number or sign that may grow,
    or a number followed by what may become a scale word ("$87 mil" -> "eighty-seven million dollars")."""
    if finished:
        return len(text)
    m = _GROW.search(text)
    if m is None:
        m = _SCALE_TAIL.search(text)
        if m is not None and not any(w.startswith(m.group(1)) for w in _SCALE_WORDS):
            m = None
    start = m.start() if m is not None else len(text)
    if m is not None and start > 0 and text[start - 1] in _MINUS:
        start -= 1
    op = _OPERATOR_TAIL.search(text, 0, start)
    return op.start(1) if op and not _CJK.search(text) else start


_SPACE_BEFORE_CJK = re.compile(r'[ \t 　]+(?=[㐀-鿿])')


def dots_pieces(said: str) -> list[tuple[int, int]]:
    """The spans of ``said`` the talker tokenizes one at a time: the text without the spaces right before a Chinese
    character. The Thinker writes "有 14 位" / "2026 级" / "M.Phil. 硕士生"; dots' byte-level BPE glues such a space to
    the next character, and " 级" or " 硕" is no token of its own: it becomes two or three byte pieces that dots
    rarely saw ("级" came out as "g" / "序" / "系", "硕士生" as "俗世生" on call 20261126-145956_delegation-4ac29aa8).
    Cut there, every piece is ordinary tokens, and a piece's last token is final at once (a space follows it in
    ``said``). Keep spaces before Latin text, as in "比如 AmphionLive"."""
    pieces, pos = [], 0
    for m in _SPACE_BEFORE_CJK.finditer(said):
        if m.start() > pos:
            pieces.append((pos, m.start()))
        pos = m.end()
    if pos < len(said):
        pieces.append((pos, len(said)))
    return pieces

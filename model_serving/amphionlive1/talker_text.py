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
# A number with its attached signs: currency, thousands groups, decimals, times, ranges, percent, ordinals, degrees.
_NUM = re.compile(r'(?P<cur>[$€£¥])?(?P<num>\d+(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)'
                  r'(?P<scale> (?:thousand|million|billion|trillion)\b)?'
                  r'(?:(?P<time>:\d{2})|(?P<ord>st|nd|rd|th)\b|(?P<pct>\s?%)|(?P<deg>\s?°\s?[CF])\b)?')
_RANGE = re.compile(r'\s?[-–~]\s?(?=[$€£¥]?\d)')   # "1-2", "280–300", "3~5" between two numbers
# A streaming tail that may still change how a number is read: digits and separators, a range sign ("1-" may
# become "1-2"), a degree sign ("25°" -> "25°C"), or a lone currency sign.
_GROW = re.compile(r'(?:[$€£¥]?\d[\d,.:]*(?:\s?[-–~]\s?[$€£¥]?[\d,.:]*)?(?:\s?°\s?[CF]?)?|[$€£¥])$')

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
                out += _ZH_DIG[d] + units[i]
                zero = False
            else:
                zero = True
        return out
    parts, big = [], ['', '万', '亿', '万亿']
    i = 0
    while n:
        n, chunk = divmod(n, 10000)
        if chunk:
            s = below_10k(chunk)
            if parts and chunk < 1000:
                s = '零' + s
            parts.append(s + big[i])
        elif parts and not parts[-1].startswith('零'):
            parts.append('零')
        i += 1
    text = ''.join(reversed(parts)).rstrip('零')
    return text[1:] if text.startswith('一十') else text


def zh_number(raw: str, before: str, after: str) -> str:
    whole, _, frac = raw.replace(',', '').partition('.')
    if after.startswith('年') and len(whole) == 4 and not frac:   # 2020年 -> 二零二零年
        return ''.join(_ZH_DIG[int(c)] for c in whole)
    if len(whole) > 12 or (len(whole) >= 7 and whole.startswith('1') and not frac and ',' not in raw):
        return ''.join(_ZH_DIG[int(c)] for c in whole)           # phone-like strings digit by digit
    words = zh_int(int(whole)) if len(whole) < 16 else ''.join(_ZH_DIG[int(c)] for c in whole)
    if whole == '2' and not frac and after[:1] in '个只件位条次天年月岁本台张辆':
        words = '两'
    return words + ('点' + ''.join(_ZH_DIG[int(c)] for c in frac) if frac else '')


def _say(m: re.Match, text: str, zh: bool) -> str:
    cur, raw = m.group('cur'), m.group('num')
    before, after = text[max(0, m.start() - 12):m.start()], text[m.end():m.end() + 2]
    if zh:
        words = zh_number(raw, before, after)
        if m.group('pct'):
            return '百分之' + words
        if m.group('time'):
            minutes = int(m.group('time')[1:])
            return words + '点' + ('' if minutes == 0 else ('零' if minutes < 10 else '') + zh_int(minutes) + '分')
        if m.group('deg'):
            return words + ('摄氏度' if m.group('deg').strip()[-1] == 'C' else '华氏度')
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
    words = en_number(raw, year_ok=not m.group('pct') and not m.group('deg') and not scale) + scale
    if m.group('pct'):
        return words + ' percent'
    if m.group('deg'):
        return words + ' degrees ' + ('Celsius' if m.group('deg').strip()[-1] == 'C' else 'Fahrenheit')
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
        for i in range(pos, m.start()):
            out.append(text[i]); ends.append(i + 1)
        words = _say(m, text, zh)
        end = m.end()
        # "1-2" / "280–300": say "to" (zh "到") and read the second number too; all of it maps to the range end.
        nxt = matches[k + 1] if k + 1 < len(matches) else None
        gap = _RANGE.match(text, end)
        if nxt is not None and gap is not None and gap.end() == nxt.start():
            words += ('到' if zh else ' to ') + _say(nxt, text, zh)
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
    """How much of a streaming reply can be read now: up to a trailing number (or currency sign) that may grow,
    or a number followed by what may become a scale word ("$87 mil" -> "eighty-seven million dollars")."""
    if finished:
        return len(text)
    m = _GROW.search(text)
    if m:
        return m.start()
    m = _SCALE_TAIL.search(text)
    if m and any(w.startswith(m.group(1)) for w in _SCALE_WORDS):
        return m.start()
    return len(text)

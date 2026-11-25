"""Per-call guard for short, stand-alone customer-service loops."""
from __future__ import annotations

from dataclasses import dataclass
import re
import unicodedata


def _normalize(text: str) -> str:
    return ''.join(c for c in unicodedata.normalize('NFKC', text).casefold() if c.isalnum())


_INTENTS = {
    'ask_name': tuple(map(_normalize, (
        '请问您怎么称呼', '请问怎么称呼', '您怎么称呼', '你怎么称呼', '怎么称呼您',
        '该怎么称呼您', '请问您贵姓', '请问贵姓', '您贵姓', '贵姓', '方便留个称呼吗',
        '方便告诉我您的称呼吗', '请问您叫什么名字', '您叫什么名字', '请问您的姓名',
        'may I have your name', 'what is your name', "what's your name",
        'how should I address you', 'could I get your name',
    ))),
    'farewell': tuple(map(_normalize, (
        '再见', '拜拜', '再见再见', '您先忙再见', '祝您生活愉快再见',
        '感谢您的来电再见', '谢谢您的来电再见',
        '您先忙有需要再打过来', 'goodbye', 'bye', 'bye bye', 'have a good one',
        'have a nice day', 'thanks for calling goodbye', 'thank you for calling goodbye',
    ))),
}
_LEADS = ('', '好', '好的', '好的那', '好嘞', '行', '行那', '那', '嗯', '明白了', '收到',
          '您好', '你好', '谢谢', '谢谢您', 'ok', 'okay', 'alright', 'sure', 'thankyou')
_TITLE = re.compile(r'[一-龥]{1,4}(?:先生|女士|大夫|医生|师傅)')
_REPEAT = re.compile(r'(?:抱歉|不好意思|麻烦|请)?(?:您|你)?(?:刚才|刚刚)?'
                     r'(?:没听清楚?|能(?:不能)?再说一遍|(?:再说|重复)(?:一遍|一下|一次))'
                     r'(?:吗|好吗)?|couldyourepeat(?:that)?|saythatagain|pleaserepeat(?:that)?|ididntcatchthat')
_UNCLEAR = frozenset(('客服我想问一下', '我想问一下', '请问一下', '客服请问那个',
                      'excusemeiwaswondering', 'ihaveaquestion'))
_SERVICE_WORD = re.compile(r'营业|开门|关门|价格|多少钱|几块|菜单|推荐|饮料|下单|点餐|订单|'
                           r'外送|配送|自取|取餐|地址|到店|取消|退款|营业时间|'
                           r'price|menu|open|close|deliver|pickup|order|refund')
_REQUEST = re.compile(r'请问|几点|什么时候|多少钱|几块|什么|怎么|哪里|在哪|能不能|有吗|'
                       r'吗$|我要|我想|帮我|取消|退款|whattime|where|howmuch|cani|couldyou|'
                       r'doyou|idlike|iwant|cancel')
_FRESH_FRAMES = 64                   # 80 ms per microphone frame


def _protected(text: str) -> tuple[str, str] | None:
    for kind, phrases in _INTENTS.items():
        for phrase in phrases:
            if not text.endswith(phrase):
                continue
            lead = text[:-len(phrase)]
            if lead in _LEADS or any(lead.startswith(prefix) and _TITLE.fullmatch(lead[len(prefix):])
                                     for prefix in _LEADS):
                return kind, lead
    return None


@dataclass
class UserTurn:
    text: str
    frame: int
    kind: str
    attempted: bool = False


class ServiceReplyGuard:
    def __init__(self):
        self._spoken: dict[str, set[str]] = {}
        self._prefixes: set[str] = set()
        self._turn: UserTurn | None = None

    def user(self, text: str, frame: int, *, typed: bool = False) -> None:
        clean = _normalize(text)
        if not clean:
            return
        if _REPEAT.fullmatch(clean):
            kind = 'repeat'
        elif clean in _UNCLEAR:
            kind = 'clarify'
        elif (typed and text.rstrip().endswith(('?', '？'))) or (
                _SERVICE_WORD.search(clean) and _REQUEST.search(clean)):
            kind = 'answer'
        else:
            self._turn = None
            return
        # A typed question already reached the model. A short final caption carries a new audio turn.
        old = self._current(frame)
        if old and old.attempted and _normalize(old.text) == clean and frame - old.frame <= 12:
            return
        self._turn = UserTurn(text.strip()[:240], frame, kind)

    def _current(self, frame: int) -> UserTurn | None:
        turn = self._turn
        return turn if turn is not None and 0 <= frame - turn.frame <= _FRESH_FRAMES else None

    def should_hold(self, frame: int) -> bool:
        turn = self._current(frame)
        return bool(self._prefixes) and not (turn and turn.kind == 'repeat')

    def matches_prefix(self, text: str) -> bool:
        return _normalize(text) in self._prefixes

    def duplicate(self, text: str, frame: int) -> str | None:
        match = _protected(_normalize(text))
        turn = self._current(frame)
        if match and match[0] in self._spoken and not (turn and turn.kind == 'repeat'):
            return match[0]
        return None

    def reply_started(self, frame: int) -> None:
        # Acknowledging a turn must not clear a later final caption that is still queued.
        if self._turn is not None and self._turn.frame <= frame:
            self._turn = None

    def finish(self, text: str) -> None:
        match = _protected(_normalize(text))
        if match is None:
            return
        kind, lead = match
        if kind in self._spoken and lead in self._spoken[kind]:
            return
        leads = self._spoken.setdefault(kind, set(_LEADS))
        leads.add(lead)
        for prefix in leads:
            for phrase in _INTENTS[kind]:
                watched = prefix + phrase
                self._prefixes.update(watched[:i] for i in range(len(watched) + 1))

    def recovery(self, frame: int) -> tuple[str, str] | None:
        turn = self._current(frame)
        if turn is None or turn.attempted or turn.kind == 'repeat':
            return None
        turn.attempted = True
        return turn.kind, turn.text

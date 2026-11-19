"""Bounded, per-call voice history for text-only backend requests."""
from functools import lru_cache
import json
import math
import re
import time


@lru_cache(maxsize=1)
def _language_detector():
    # The gateway can be upgraded separately from the serving environment.
    try:
        from eld import LanguageDetector
    except ImportError:
        return None
    return LanguageDetector()


def _query_language(query):
    detector = _language_detector()
    if detector is None:
        return None
    prose = re.sub(r'```[\s\S]*?(?:```|$)|`[^`]*`|https?://\S+', ' ', query[:1000])
    result = detector.detect(prose)
    return result.language if result.language and result.is_reliable() else None


def _excerpt(text, limit):
    if len(text) <= limit:
        return text
    left = limit // 2
    right = limit - left - 1
    return text[:left] + '…' + (text[-right:] if right else '')


MAX_RECENT_TURNS = 128
VOICE_TEXT_BUDGET = 24000


class VoiceHistory:
    def __init__(self):
        self.turns = []
        self.open = {}
        self.yielded = False
        self.dispatched_at = 0.
        self.last_user = None

    def add(self, role, text, started):
        if not isinstance(text, str) or not text.strip():
            return
        text = text.strip()
        if role == 'user' and (self.last_user is None or started >= self.last_user[0]):
            # A short history excerpt must never be mislabeled as the user's complete instruction.
            self.last_user = (started, text if len(text) <= 8000 else None)
        self.turns.append((started, role, _excerpt(text, 8000)))
        self.turns.sort(key=lambda item: item[0])
        self.turns = self.turns[-MAX_RECENT_TURNS:]

    def caption(self, frame):
        delta = frame.get('delta')
        now = time.monotonic()
        started, text = self.open.get('user', (now, ''))
        if isinstance(delta, str):
            text = _excerpt(text + delta, 8000)
        if frame.get('final'):
            age = frame.get('asr_age_ms')
            if isinstance(age, (int, float)) and math.isfinite(age) and age >= 0:
                started = now - age / 1000
            self.add('user', frame.get('text', text), started)
            self.open.pop('user', None)
        elif text:
            self.open['user'] = (started, text)

    def reply(self, frame):
        kind = frame.get('type')
        if kind == 'reply.started':
            self.yielded = False
            self.open['assistant'] = (time.monotonic(), '')
        elif kind == 'reply.text' and not self.yielded and isinstance(frame.get('delta'), str):
            started, text = self.open.get('assistant', (time.monotonic(), ''))
            self.open['assistant'] = (started, _excerpt(text + frame['delta'], 8000))
        elif kind in ('reply.done', 'yield') and not self.yielded:
            started, text = self.open.pop('assistant', (time.monotonic(), ''))
            self.yielded = kind == 'yield'
            self.add('assistant', text if self.yielded else frame.get('text', text), started)

    def current_user_wording(self):
        users = [(started, text) for started, role, text in self.turns if role == 'user']
        if self.last_user and self.last_user[1]:
            users.append(self.last_user)
        if 'user' in self.open:
            users.append(self.open['user'])
        # A delayed ASR final retains its utterance start, so an earlier call cannot set the language.
        return max((item for item in users if item[0] > self.dispatched_at),
                   default=(0., ''), key=lambda item: (item[0], len(item[1])))[1]

    def snapshot(self):
        items = self.turns + [(start, role, text) for role, (start, text) in self.open.items() if text.strip()]
        recent = sorted(items, key=lambda x: x[0])[-MAX_RECENT_TURNS:]
        size = sum(len(text) for _, _, text in recent)
        while len(recent) > 12 and size > VOICE_TEXT_BUDGET:
            size -= len(recent.pop(0)[2])
        # Share a text budget across turns. Short answers leave more space for longer ones.
        remaining, budget = len(recent), VOICE_TEXT_BUDGET
        turns = [None] * remaining
        for index in sorted(range(remaining), key=lambda i: len(recent[i][2])):
            _, role, text = recent[index]
            content = _excerpt(text, budget // remaining)
            turns[index] = {'role': role, 'content': content}
            remaining -= 1
            budget -= len(content)
        return turns


def _inline_history(turns, room):
    """Fit excerpts from all recent speakers in the legacy text field where possible."""
    def line(turn, limit):
        item = {**turn, 'content': _excerpt(turn['content'], limit)}
        # The bridge expands paste/image references before submitting the task.
        return json.dumps(item, ensure_ascii=False).replace('[', r'\u005b')

    def render(selected, limit):
        return '[' + ', '.join(line(turn, limit) for turn in selected) + ']'

    if not turns or room < 1:
        return ''
    full = render(turns, 8000)
    if len(full) <= room:
        return full
    # When even small excerpts cannot fit, the latest turns have priority.
    start = len(turns)
    minimum = 0
    for turn in reversed(turns):
        minimum += len(line(turn, 24)) + 2
        if minimum > room:
            break
        start -= 1
    if start == len(turns):
        return ''
    selected = turns[start:]
    low, high = 24, max(24, max(len(t['content']) for t in selected))
    while low < high:
        middle = (low + high + 1) // 2
        if len(render(selected, middle)) <= room:
            low = middle
        else:
            high = middle - 1
    return render(selected, low)


def with_voice_context(payload, history, *, hosted):
    """Enrich the outgoing task for text-only agents. The original model event stays available to the gateway."""
    arguments = payload.get('arguments')
    if payload.get('name') != 'delegate' or not isinstance(arguments, dict) or arguments.get('kind') == 'cancel':
        return payload
    turns = history.snapshot()
    wording = history.current_user_wording()
    payload = dict(payload)
    if turns:
        payload['voice_context'] = turns
    if hosted:
        # The hosted reply verifier and its intent filters prefer the current user's own words.
        if history.last_user and history.turns[-1][1] == 'user':
            started, latest = history.last_user
            if latest and started > history.dispatched_at and not history.open.get('user'):
                payload.setdefault('original_user_text', latest)
    history.dispatched_at = time.monotonic()
    key = 'text' if 'text' in arguments else 'task'
    request = arguments.get(key, '')
    # Reserve room for the full instruction on transports with an 8000-character task limit.
    if not isinstance(request, str) or not request.strip() or request.lstrip().startswith('/'):
        return payload
    query = wording or request
    excerpt = query if len(query) <= 1000 else query[:500] + '…' + query[-499:]
    label = 'Current user question in their own words (possibly partial)' if wording else 'Current request'
    quoted = json.dumps(excerpt, ensure_ascii=False).replace('[', r'\u005b')
    detected = _query_language(query)
    explicit = re.search(r'(?:^|[.!?;,，。！？；\n])\s*(?:请你?|麻烦你?)?((?:用|以)[\u3400-\u9fff]{1,10}?(?:语|文|话)\s*(?:回答|回复|作答))', query) or re.search(
        r'(?:^|[.!?;,，。！？；\n])\s*(?:please\s+)?((?:answer|respond|reply)\s+(?:only\s+)?in\s+(?:(?:simplified|traditional|brazilian|european)\s+)?[a-z]+)', query, re.I)
    if explicit:
        hint = 'Follow this explicit reply instruction from the user: ' + json.dumps(explicit.group(1), ensure_ascii=False) + '.\n'
    elif detected:
        hint = (f'Detected question language: {detected}. Use {detected} for an ordinary answer. '
                'A requested translation or output language takes priority.\n')
    else:
        hint = ''
    language = ("Reply to the person who asked the question below. The task above is a handoff that may have been "
                "translated. Choose the language from the grammar of their question below, and honor any explicit "
                "request for a different output language. Use that language throughout your response, including when "
                f"summarizing sources.\n{hint}{label}:\n{quoted}")
    # This field also lets a hosted bridge carry the cue beyond the transport's 8000-character task limit.
    fits = len(request) + len(language) + 2 <= 8000
    payload['reply_language'] = {'query': excerpt, 'in_task': fits, 'detected': detected}
    if hosted:
        # A web worker formats these fields after receiving the length-limited tool call.
        # Never infer the original task by splitting user-controlled prompt delimiters.
        payload['voice_handoff'] = {'task': request, 'instruction': language}
    if not fits:
        return payload
    header = '\n\nRecent voice conversation (background)\n'
    room = 8000 - len(request) - len(language) - 2 - len(header)
    background = _inline_history(turns, room)
    prefix = request + header + background if background else request
    payload['arguments'] = {**arguments, key: f'{prefix}\n\n{language}'}
    return payload

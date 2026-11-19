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
        self.turns.append((started, role, text[-1000:]))
        self.turns.sort(key=lambda item: item[0])
        self.turns = self.turns[-12:]

    def caption(self, frame):
        delta = frame.get('delta')
        now = time.monotonic()
        started, text = self.open.get('user', (now, ''))
        if isinstance(delta, str):
            text = (text + delta)[-1000:]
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
            self.open['assistant'] = (started, (text + frame['delta'])[-1000:])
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
        return [{'role': role, 'content': text} for _, role, text in sorted(items, key=lambda x: x[0])[-12:]]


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
    # The bridge expands bracketed paste/image references anywhere in the task.
    # Escape their opening bracket inside historical JSON strings.
    lines = [json.dumps(turn, ensure_ascii=False).replace('[', r'\u005b') for turn in turns]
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
    if not fits:
        return payload
    prefix = request
    while lines:
        background = '[' + ', '.join(lines) + ']'
        candidate = f'{request}\n\nRecent voice conversation (background)\n{background}'
        if len(candidate) + len(language) + 2 <= 8000:
            prefix = candidate
            break
        lines.pop(0)
    payload['arguments'] = {**arguments, key: f'{prefix}\n\n{language}'}
    return payload

"""Bounded, per-call voice history for text-only backend requests."""
import json
import math
import time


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

    def snapshot(self):
        items = self.turns + [(start, role, text) for role, (start, text) in self.open.items() if text.strip()]
        return [{'role': role, 'content': text} for _, role, text in sorted(items, key=lambda x: x[0])[-12:]]


def with_voice_context(payload, history, *, hosted):
    """Enrich the outgoing task for text-only agents. The original model event stays available to the gateway."""
    arguments = payload.get('arguments')
    if payload.get('name') != 'delegate' or not isinstance(arguments, dict) or arguments.get('kind') == 'cancel':
        return payload
    turns = history.snapshot()
    if not turns:
        return payload
    payload = dict(payload, voice_context=turns)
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
    while lines:
        background = '[' + ', '.join(lines) + ']'
        prompt = f'{request}\n\nRecent voice conversation (background)\n{background}'
        if len(prompt) <= 8000:
            payload['arguments'] = {**arguments, key: prompt}
            break
        lines.pop(0)
    return payload

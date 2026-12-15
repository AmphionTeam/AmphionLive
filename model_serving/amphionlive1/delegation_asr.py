"""Optional second pass for spoken delegate tasks on the native WebSocket servers.

All state belongs to the connection's asyncio loop. Only the model creates calls.
The independent recognizer can supply the outgoing text, never delay dispatch.
"""
from __future__ import annotations

import asyncio
import json
import re
import struct
import time
import unicodedata
from dataclasses import dataclass

SR = 16000
MAX_SAMPLES = 16 * SR
MAX_AGE = 5.0
MAX_TEXT = 2000
REFERENCE = re.compile(r'\[(?:paste|image|user text) #\d+\]', re.I)


def add_arguments(parser):
    parser.add_argument('--delegation-asr-socket', metavar='PATH',
                        help='use a local Qwen3-ASR worker for spoken delegate text (requires --user-asr)')
    parser.add_argument('--no-delegation-asr', action='store_true',
                        help='disable delegate text substitution even with a worker configured')


def validate_arguments(parser, args):
    if args.delegation_asr_socket and not args.no_delegation_asr and not args.user_asr:
        parser.error('--delegation-asr-socket requires --user-asr for utterance boundaries')


def for_session(args, first):
    path = getattr(args, 'delegation_asr_socket', None)
    # Check the requested profile. Live 9B also resolves "auto" to the reproduction prompt.
    if (not path or not args.user_asr or getattr(args, 'no_delegation_asr', False)
            or getattr(args, 'prompt_profile', 'auto') in ('reproduction', '9b_reproduction')
            or getattr(args, 'service_only', False) or first.get('mode', 'delegation') != 'delegation'
            or first.get('benchmark') or first.get('delegation_asr', True) is not True
            or first.get('user_asr') is False or first.get('base_prompt') is False
            or first.get('caption_asr') or first.get('voiceprint')):
        return None
    return DelegationASR(path, enabled='delegate' not in first.get('without_tools', ()))


async def recognize(path, pcm, first):
    """Exchange one bounded utterance with scripts/delegation_asr_server.py."""
    reader, writer = await asyncio.open_unix_connection(path, limit=24000)
    try:
        writer.write(struct.pack('!II', len(pcm), first))
        writer.write(pcm)
        await writer.drain()
        return json.loads(await reader.readline())
    finally:
        writer.close()


def _script(text):
    letters = [c for c in text if c.isalpha()]
    if len(letters) < 2:
        return None
    latin = sum('LATIN' in unicodedata.name(c, '') for c in letters)
    han = sum('\u3400' <= c <= '\u9fff' for c in letters)
    if latin >= 0.7 * len(letters):
        return 'latin'
    if han >= 0.7 * len(letters):
        return 'han'
    return 'other' if latin + han <= 0.3 * len(letters) else None


def _compatible(original, caption, candidate):
    # Reject a language switch, clipped fragments, repetition and injected attachment references.
    prior = _script(original)
    if prior in ('latin', 'han') and prior == _script(caption) and _script(candidate) not in (None, prior):
        return False
    n, m = (len(re.sub(r'[\W_]', '', text)) for text in (original, candidate))
    return (m > 0 and m <= max(22, 3 * n) and n <= max(12, 3 * m) and not (m <= 2 and n >= 6)
            and not re.search(r'(.{3,24})\1{3,}', candidate)
            and not REFERENCE.search(candidate) and not candidate.startswith('/'))


@dataclass
class Turn:
    start: int
    end: int
    first: int | None
    caption: str
    created: float
    status: str = 'pending'
    text: str = ''


class DelegationASR:
    def __init__(self, path, *, enabled=True):
        self.path = path
        self.enabled = enabled
        self.pending_tools = None
        self.audio = bytearray()
        self.cursor = self.floor = 0
        self.opened = self.latest = self.tail = self.repeat = None
        self.blocked = False
        self.pending = set()

    def feed(self, pcm):
        if not self.enabled or not pcm:
            return
        if len(pcm) % 2:
            self.invalidate()
            return
        self.audio.extend(pcm[-2 * MAX_SAMPLES:])
        self.cursor += len(pcm) // 2
        if len(self.audio) > 2 * MAX_SAMPLES:
            del self.audio[:-2 * MAX_SAMPLES]

    def invalidate(self):
        self.latest = self.tail = self.repeat = None
        self.floor = self.cursor
        self.blocked = self.opened is not None

    def client(self, frame):
        if frame.get('type') == 'task.cancel' or (
                frame.get('type') == 'input.text' and frame.get('role', 'user') == 'user'):
            self.invalidate()

    def update_tools(self, tools):
        if tools is not None:
            self.invalidate()
            # A batched update can wait for a quiet point. The old decoder may still
            # flush its last caption before the tools acknowledgement.
            self.enabled = False
            self.pending_tools = ([tool['name'] for tool in tools], 'delegate' not in tools.without)
            self.opened = None
            self.blocked = False
            self.audio.clear()

    def _caption(self, frame):
        self.repeat = None
        if frame.get('final') is not True:
            if (frame.get('delta') or frame.get('snapshot')) and self.opened is None:
                self.latest = None
                self.opened = self.cursor
            return

        end, first, floor = self.cursor, self.opened, self.floor
        previous, blocked = self.tail, self.blocked
        self.latest = self.tail = self.opened = None
        self.blocked = False
        self.floor = end
        caption = (frame.get('text') or '').strip()
        if blocked or not caption or len(self.pending) >= 2:
            return
        start = max(floor, 0, first - 5 * SR if first is not None else end - MAX_SAMPLES)
        if first is not None and first >= end - MAX_SAMPLES + 2 * SR:
            start = max(start, end - MAX_SAMPLES)
        split = None
        # A native final can split continuous speech. Only retry an unused, still-voiced tail.
        if (previous and previous.status == 'open_audio' and previous.end == floor
                and previous.first is not None and first is not None and end - previous.start <= MAX_SAMPLES):
            start, first = previous.start, previous.first
            split = floor - start
        if not SR // 5 <= end - start <= len(self.audio) // 2:
            return
        turn = self.latest = self.tail = Turn(start, end, first, caption[:MAX_TEXT], time.monotonic())
        raw = bytes(self.audio[-2 * (end - start):])
        task = asyncio.create_task(self._finish(turn, raw, split))
        self.pending.add(task)
        task.add_done_callback(self.pending.discard)

    async def _finish(self, turn, raw, split):
        try:
            offset = max(0, turn.first - turn.start) if turn.first is not None else 0
            result = await asyncio.wait_for(recognize(self.path, raw, offset), timeout=1.65)
            if result.get('status') not in ('ok', 'open_audio'):
                return
            begin, end = result['begin'], result['end']
            if not 0 <= begin < end <= len(raw) // 2:
                return
            # VAD pads both sides by 160 ms. Require one span containing real speech across the split.
            if split is not None and not any(
                    0 <= lo < split - 0.16 * SR and split + 0.16 * SR < hi <= len(raw) // 2
                    for lo, hi in result.get('spans', [])):
                return
            text = result.get('text', '')
            if not isinstance(text, str) or len(text) > MAX_TEXT:
                return
            turn.text = text.strip()
            turn.status = result['status']
        except (OSError, asyncio.TimeoutError, ValueError, TypeError, AttributeError, KeyError, RecursionError):
            # A missing, overloaded or incompatible side worker must never stop the conversation.
            return

    def outgoing(self, frame):
        kind = frame.get('type')
        if (kind == 'session.updated' and self.pending_tools is not None
                and frame.get('session_tools') == self.pending_tools[0]):
            self.enabled = self.pending_tools[1]
            self.pending_tools = None
        if not self.enabled:
            return frame
        if kind == 'user.text':
            self._caption(frame)
        elif kind == 'reply.started' and self.opened is None:
            self.tail = None
        elif kind == 'tool_call' and frame.get('name') == 'delegate':
            return self._delegate(frame)
        return frame

    def _delegate(self, frame):
        args = frame.get('arguments')
        original = args.get('text') if isinstance(args, dict) else None
        if (not isinstance(original, str) or not original.strip() or args.get('kind', 'task') != 'task'
                or original.lstrip().startswith('/') or REFERENCE.search(original)):
            self.invalidate()
            return frame

        turn, repeat = self.latest, self.repeat
        self.latest = self.tail = self.repeat = None
        if self.opened is not None:
            self.blocked = True   # the first call went out before its caption finished
        # Send identical words on an echoed call so client-side deduplication still works.
        now = time.monotonic()
        if repeat and repeat[0] == original and now - repeat[2] <= MAX_AGE:
            self.repeat = repeat
        elif (turn and turn.status == 'ok' and now - turn.created <= MAX_AGE
              and _compatible(original, turn.caption, turn.text)):
            self.repeat = (original, turn.text, now)
        else:
            return frame
        return {**frame, 'delegate_text_source': 'qwen_asr', 'arguments': {**args, 'text': self.repeat[1]}}

    async def close(self):
        self.enabled = False
        self.pending_tools = None
        self.audio.clear()
        self.invalidate()
        for task in self.pending:
            task.cancel()
        if self.pending:
            await asyncio.gather(*self.pending, return_exceptions=True)

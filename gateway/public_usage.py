"""Read-only public demo reporting, accessed exclusively through existing admin authentication."""
import collections
import json
from pathlib import Path


def report(path, history=False, visitor='', session='', scene='', offset=0, limit=50):
    visitors, sessions, scenes = set(), set(), {}
    messages, matches = 0, 0
    rows = collections.deque(maxlen=offset + limit)
    with Path(path).open(encoding='utf-8') as source:
        for line in source:
            if len(line) > 131072:
                continue
            try:
                event = json.loads(line)
            except (ValueError, TypeError):
                continue  # tolerate an incomplete final append
            if not isinstance(event, dict):
                continue
            who, sid, selected = event.get('visitorId', ''), event.get('sessionId', ''), event.get('scene', '')
            if isinstance(who, str) and who:
                visitors.add(who)
            if event.get('type') == 'session.start' and isinstance(sid, str) and sid:
                sessions.add((who, sid))
            if event.get('type') == 'scene' and isinstance(selected, str):
                scenes[selected] = scenes.get(selected, 0) + 1
            if event.get('type') == 'message':
                messages += 1
                if visitor and visitor != who or session and session != sid or scene and scene != selected:
                    continue
                matches += 1
                rows.append({key: event.get(key, '') for key in ('at', 'visitorId', 'sessionId', 'scene', 'role', 'text')})
    if history:
        recent = list(reversed(rows))
        return {'ok': True, 'total': matches, 'offset': offset, 'limit': limit, 'messages': recent[offset:offset + limit]}
    return {'ok': True, 'visitors': len(visitors), 'sessions': len(sessions), 'messages': messages, 'scenes': scenes}

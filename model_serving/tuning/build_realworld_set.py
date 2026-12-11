"""The real-world tuning sessions: AmphionLive QA recordings with speech, user turns from an energy VAD.

    python build_realworld_set.py WORK [RAW]      RAW: livecode_realworld/raw (one folder per recorded session)

A session is kept when it is QA, Whisper heard speech in it (user_transcript.json exists) and the VAD finds a turn
(80 ms blocks at RMS >= 0.02, gaps under 0.8 s merged, at least 0.5 s of voice: livecode_realworld/analyze.py).
The 2026-10-22 recordings give the 23 sessions / 46 turns V4.1 was tuned on. Writes WORK/tune_set/manifest_realworld.jsonl.
"""
import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

RAW = Path(sys.argv[2] if len(sys.argv) > 2 else '/F00120260003/flexislm_project/jiaqi/livecode_realworld/raw')


def turns(session):
    w, _ = sf.read(session / 'user_16k.wav', dtype='float32')
    w = w.mean(1) if w.ndim > 1 else w
    n = len(w) // 1280
    rms = np.sqrt((w[:n * 1280].reshape(n, 1280) ** 2).mean(1)) if n else np.zeros(0)
    out = []
    for f in np.flatnonzero(rms >= 0.02):
        if out and f - out[-1][1] <= 10:
            out[-1][1], out[-1][2] = f, out[-1][2] + 1
        else:
            out.append([f, f, 1])
    return [(a * 0.08, (b + 1) * 0.08) for a, b, k in out if k * 0.08 >= 0.5]


rows = []
for session in sorted(p for p in RAW.iterdir() if p.name.endswith('_qa') and (p / 'user_transcript.json').exists()):
    user = turns(session)
    if not user:
        continue
    duration = sf.info(session / 'user_16k.wav').duration
    rows.append({'category': 'realworld', 'id': 'rw_' + session.name, 'audio': str(session / 'user_16k.wav'),
                 'duration': duration,
                 'events': [{'user': {'start': round(a, 2), 'end': round(b, 2)},
                             'assistant': {'start': None, 'end': None, 'truncated': None},
                             'event_type': 'vad_turn', 'interrupt_onset': None} for a, b in user],
                 'distractors': [], 'backchannels': [], 'edits': []})
out = Path(sys.argv[1]) / 'tune_set' / 'manifest_realworld.jsonl'
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(''.join(json.dumps(r) + '\n' for r in rows))
print(len(rows), 'sessions', sum(len(r['events']) for r in rows), 'turns ->', out)

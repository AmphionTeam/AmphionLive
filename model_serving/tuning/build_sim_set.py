"""Held-out tuning sessions for the V4.1 serving decision settings (not FDB/EDB): user audio plus labels.

Run with the Duplex training code on PYTHONPATH (its read_sessions holds out the same sessions as the run's val; V4.1
used work/v4_1_20261114/runs/20261114T130928-19/code):
    PYTHONPATH=<duplex code>/src:<duplex code> python build_sim_set.py WORK
Writes WORK/tune_set/<category>/<id>.flac (16 kHz user track) and WORK/tune_set/manifest.jsonl. The seed and counts
below give the V4.1 set (75 sessions); keep them so checkpoints stay comparable.
"""
import json
import random
import sys
from pathlib import Path

import soundfile as sf

from duplex_flexislm.dataset.duplex_data import TrackReader, read_sessions

OUT = Path(sys.argv[1]) / 'tune_set'
ROOTS = {
    'en_distractors': ('/F00120260003/flexislm_project/jiaqi/outputs/sim_duplex_en_distractors_v4onset', 20),
    'zh_distractors': ('/F00120260003/flexislm_project/yutong/data/sim_duplex_zh_distractors_v2/flexislm', 15),
    'en_pauses': ('/F00120260003/flexislm_project/data/sim_duplex_en_pauses_v5_faststop/flexislm', 15),
    'zh_pauses': ('/F00120260003/flexislm_project/yutong/data/sim_duplex_zh_pauses_v3/flexislm', 10),
    'backchannel': ('/F00120260003/flexislm_project/jiaqi/data_rebuild/out/user_backchannel_v1/qa/out', 15),
}
MAX_SECONDS = 100.0

rows_out = []
for category, (root, count) in ROOTS.items():
    rows = [r for r in read_sessions(root, 'test', MAX_SECONDS)]
    random.Random(20261116).shuffle(rows)
    rows = rows[:count]
    (OUT / category).mkdir(parents=True, exist_ok=True)
    for row in rows:
        reader = TrackReader(Path(row['_root']))
        wave = reader.read(row['channels']['user'], 0.0, float(row['duration']))
        path = OUT / category / f"{row['id']}.flac"
        sf.write(path, wave.reshape(-1).numpy(), 16000)
        events = [{'user': e['user'], 'assistant': {k: e['assistant'].get(k) for k in ('start', 'end', 'truncated')},
                   'event_type': e.get('event_type'), 'interrupt_onset': e.get('interrupt_onset')}
                  for e in row['events']]
        rows_out.append({'category': category, 'id': row['id'], 'audio': str(path), 'duration': row['duration'],
                         'events': events, 'distractors': row.get('distractors', []),
                         'backchannels': row.get('backchannels', []), 'edits': row.get('edits', [])})
    print(category, len(rows), flush=True)
(OUT / 'manifest.jsonl').write_text(''.join(json.dumps(r, ensure_ascii=False) + '\n' for r in rows_out))
print('sessions', len(rows_out), file=sys.stderr)

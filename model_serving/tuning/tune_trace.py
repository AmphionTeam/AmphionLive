"""Frame traces of held-out tuning sessions through the AmphionLive engine (v4.1-serving), for choosing decode settings.

Each session runs frame by frame on its recorded user track (talker inline, so speech spans are real) in two passes:
  A: the default settings (either readout, threshold 0.25, window 3, start bias 0): reply starts and turn-taking;
  B: yields disabled (threshold above 1): the yield probabilities over whole speaking spans, so every yield setting's
     first stop in a reply can be read off offline (the run is identical up to that frame).
Output: WORK/traces/[TAG/]<pass>/<id>.json with the trace rows, events (no audio), microphone block RMS and timing.
A finished session is skipped, so a rerun resumes.

    python tune_trace.py CKPT SHARD SHARDS --work WORK [--tag TAG] [--passes AB] [--manifest tune_set/manifest.jsonl]
"""
import argparse
import json
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import soundfile as sf
import torch
import yaml

SERVING = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVING))
from amphionlive1.engine import GraphedThinker, LiveDuplexSession  # noqa: E402
from amphionlive1.layout import MimoSessionLayout, checkpoint_contract  # noqa: E402
from amphionlive1.model import load_model  # noqa: E402
from amphionlive1.run_settings import run_settings  # noqa: E402
from amphionlive1.talker import load_wave, voice_condition  # noqa: E402

KEEP = ('f', 'tok', 'p_real', 'p_null', 'pad_margin', 'alt', 'open', 'speaking', 'rid', 'closed', 'consumed')
PASSES = {'A': dict(yield_threshold=0.25), 'B': dict(yield_threshold=9.0)}

ap = argparse.ArgumentParser()
ap.add_argument('checkpoint')
ap.add_argument('shard', type=int)
ap.add_argument('shards', type=int)
ap.add_argument('--passes', default='AB')
ap.add_argument('--manifest', default='tune_set/manifest.jsonl')
ap.add_argument('--reverse', action='store_true', help='last session first (a second worker on the same shard)')
ap.add_argument('--tag', default='', help='traces/<tag>/<pass> (another checkpoint); default traces/<pass>')
ap.add_argument('--work', required=True, help='the tuning folder: tune_set/ in, traces/ out')
ap.add_argument('--config', default=None, help='model paths (default: WORK/model.yaml, else config/model.yaml)')
ap.add_argument('--voice', default=str(SERVING / 'voices/serena_en_ref_16k.wav'))
args = ap.parse_args()
WORK = Path(args.work)
config = Path(args.config) if args.config else WORK / 'model.yaml' if (WORK / 'model.yaml').is_file() else SERVING / 'config/model.yaml'

device = torch.device('cuda')
cfg = yaml.safe_load(config.read_text())
cfg['attn_implementation'] = 'sdpa'
run, _ = run_settings(SimpleNamespace(checkpoint=args.checkpoint, header_frames='auto', talker_number_words='auto',
                                      speech_delay_frames='auto'), cfg)
model, tok = load_model(cfg, args.checkpoint, device, with_dots=True)
contract, _ = checkpoint_contract(args.checkpoint)
layout = MimoSessionLayout(tok, contract)
header = list(layout.header_ids)
framed = run['header_frames']
with torch.inference_mode(), torch.autocast('cuda', dtype=torch.bfloat16):
    g_cond = voice_condition(model, load_wave(args.voice), device)
thinker = GraphedThinker(model, 16384)
rows = [json.loads(line) for line in (WORK / args.manifest).open()][args.shard::args.shards]
if args.reverse:
    rows = rows[::-1]
print(f'[tune] run settings {run}; {len(rows)} sessions', flush=True)

for name in args.passes:
    out_dir = WORK / 'traces' / args.tag / name
    out_dir.mkdir(parents=True, exist_ok=True)
    for row in rows:
        out = out_dir / f"{row['id']}.json"
        if out.exists():
            continue
        wave, rate = sf.read(row['audio'], dtype='float32')
        wave = wave.mean(1) if wave.ndim > 1 else wave
        assert rate == 16000
        wave = np.concatenate([wave, np.zeros(16000 * 3, dtype=np.float32)])
        t = time.time()
        with torch.inference_mode():
            session = LiveDuplexSession(model, layout, mode='qa', g_cond=g_cond, thinker=thinker,
                                        header_tail=header[1:] if framed in (0, 1) else None,
                                        decision_with_word=framed == 0, speech_delay=run['speech_delay_frames'],
                                        talker_number_words=run['talker_number_words'], start_pad_bias=0.0,
                                        yield_window=3, yield_readout='either', **PASSES[name])
            session.trace = []
            events = []
            for i in range(0, len(wave), 1280):
                events += session.push_audio(torch.from_numpy(wave[i:i + 1280]))
            events += session.close()
        audio_frames = [e['frame'] for e in events if e['type'] == 'audio']
        record = {'id': row['id'], 'category': row['category'], 'pass': name, 'frames': session.f,
                  'seconds': round(time.time() - t, 1),
                  'frame_ms_median': round(1000 * float(np.median(session.frame_seconds)), 1),
                  'events': [{k: v for k, v in e.items() if k != 'pcm48k'} for e in events if e['type'] != 'audio'],
                  'audio_frames': audio_frames, 'block_rms': [round(x, 5) for x in session.block_rms],
                  'trace': [{k: r.get(k) for k in KEEP} for r in session.trace]}
        out.write_text(json.dumps(record, ensure_ascii=False))
        print(f"[tune] {name} {row['category']} {row['id']} {session.f} frames in {record['seconds']} s", flush=True)
print('[tune] done', flush=True)

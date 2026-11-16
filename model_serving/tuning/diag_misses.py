"""Why barge-ins are missed under one yield setting: per missed barge-in, the yield head's scores after it and how
much user speech the gate heard. Tells a decode problem (late, gated) from a model problem (the head never rises).

    python diag_misses.py --work WORK [--tag TAG] [--readout real --threshold 0.03 --window 3 --gate 3]
"""
import argparse

import numpy as np

import analyze_tune as at


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--work', required=True)
    ap.add_argument('--tag', default='')
    ap.add_argument('--readout', default='real')
    ap.add_argument('--threshold', type=float, default=0.03)
    ap.add_argument('--window', type=int, default=3)
    ap.add_argument('--gate', type=int, default=3)
    args = ap.parse_args()
    at.setup(args.work, args.tag)
    B = {k: v for k, v in at.load('B').items() if v['category'] != 'realworld'}
    counted = missed = 0
    for sid, rec in sorted(B.items()):
        m, trace = at.manifest[sid], rec['trace']
        stops = at.first_stops(rec, args.readout, args.threshold, args.window, args.gate)
        audible = set(rec['audio_frames'])
        for o in at.barge_ins(m):
            f = int(o / at.FRAME) + 1
            if f >= len(trace) or not trace[f]['speaking']:
                continue
            first = stops.get(trace[f]['rid'])
            if first is not None and first < f:
                continue
            if not ((first is not None and first - f <= 20) or sum(g in audible for g in range(f, f + 25)) >= 10):
                continue
            counted += 1
            if first is not None and (first - f) * at.FRAME <= 1.6:
                continue
            missed += 1
            p = [r['p_real'] for r in trace[f:f + 40] if r['speaking']]
            voiced = sum(rec['block_rms'][g] >= at.VOICE_RMS for g in range(f, min(f + 20, len(rec['block_rms']))))
            event = next((e for e in m['events'] if abs(float(e['user']['start']) - o) < 0.3), {})
            why = ('late' if first is not None and (first - f) * at.FRAME <= 3.2
                   else 'quiet user (gate)' if voiced < args.gate
                   else 'head silent' if (max(p) if p else 0) < args.threshold else 'head weak')
            print(f"{why:18s} {sid} {rec['category']:14s} onset {o:6.1f}s stop "
                  f"{'-' if first is None else round((first - f) * at.FRAME, 2)}s voiced {voiced}/20 "
                  f"max p_real(3.2s) {max(p) if p else 0:.3f}  user: {event.get('user', {}).get('text', '')[:60]!r}")
    print(f'{missed} of {counted} barge-ins missed')


if __name__ == '__main__':
    main()

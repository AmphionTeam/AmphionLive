"""Score decode settings on the tuning traces (tune_trace.py): turn-taking from pass A, yields from pass B.

    python analyze_tune.py --work WORK [--tag TAG]       -> WORK/tune_scores[_TAG].json

Turn-taking (pass A, start pad bias b <= 0 and its window, read off the bias-0 trace: up to a turn's first start the
run is the same): for each user turn, the first frame the model opens a reply after the user starts:
  early  (a false start: before the user's turn ends, e.g. in a pause),  on time (end - 0.24 s .. end + 2 s; latency),
  missed (none by end + 2 s). Turns the model spends speaking from start to end (busy) are left out.
Yields (pass B, yields off, so each reply's first stop under any setting is read off the trace):
  success: a barge-in (a user turn starting while the model speaks, with at least ~0.8 s of the reply left) whose
  reply first stops 0..1.6 s later; latency. Onsets closer than 0.3 s are one barge-in (a labelled interrupt onset
  and the user turn's start are the same instant up to float noise). An onset after its reply already stopped is not
  scored: pass B can't say what would follow.
  false: any other first stop, by where it fell (distractor, backchannel, inside a user turn, silence), per minute of
  model speech. "genuine" false stops leave out the ones inside a user turn: those follow a reply the model started
  in the user's pause, and stopping there is right.
"""
import argparse
import itertools
import json
from collections import defaultdict
from pathlib import Path

import numpy as np

FRAME = 0.08
VOICE_RMS = 0.02
PAD = 248044            # MiMo's pad token: the frame emits nothing
WORK = Path('.')
TAG = ''
manifest = {}

GROUPS = {'sim': ('en_distractors', 'zh_distractors', 'en_pauses', 'zh_pauses', 'backchannel'),
          'distractors': ('en_distractors', 'zh_distractors'), 'pauses': ('en_pauses', 'zh_pauses'),
          'backchannel': ('backchannel',), 'realworld': ('realworld',)}
BIASES = [(0.0, (6, 38))] + [(b, w) for b in (-0.5, -1.0, -1.5, -2.0, -2.5, -3.0) for w in ((3, 38), (6, 38), (10, 38))]
YIELD_GRID = list(itertools.product(('real', 'null', 'either'), (0.02, 0.03, 0.05, 0.07, 0.1, 0.15, 0.25, 0.35, 0.5),
                                    (1, 2, 3), (0, 2, 3, 4)))


def setup(work, tag=''):
    global WORK, TAG, manifest
    WORK, TAG = Path(work), tag
    manifest = {json.loads(l)['id']: json.loads(l) for name in ('manifest.jsonl', 'manifest_realworld.jsonl')
                if (WORK / 'tune_set' / name).exists() for l in (WORK / 'tune_set' / name).open()}


def load(name):
    return {p.stem: json.loads(p.read_text()) for p in sorted((WORK / 'traces' / TAG / name).glob('*.json'))}


def voiced(block_rms, f):
    block = f - 1
    return 0 <= block < len(block_rms) and block_rms[block] >= VOICE_RMS


def spans(items, pad=0.0):
    return [(float(x['start']), float(x['end']) + pad) for x in items]


def inside(t, ranges):
    return any(a <= t <= b for a, b in ranges)


# ------------------------------------------------------------------ turn-taking

def first_start(rec, lo, hi, bias, window):
    """First frame in [lo, hi) where the model opens a reply under start pad bias ``bias`` (window frames after
    the user's last voiced block). Returns (frame or None, busy: the model was open the whole time)."""
    trace, rms = rec['trace'], rec['block_rms']
    last_voice, busy = None, True
    for f in range(max(lo, 0), min(hi, len(trace))):
        row = trace[f]
        if voiced(rms, f):
            last_voice = f
        if row['open']:
            continue
        busy = False
        if row['tok'] != PAD:
            return f, False
        if bias < 0 and last_voice is not None and window[0] <= f - last_voice <= window[1] \
                and row['pad_margin'] < -bias:
            return f, False
    return None, busy


def turn_taking(recs, bias, window):
    stats = defaultdict(lambda: defaultdict(list))
    for sid, rec in recs.items():
        cat = rec['category']
        for e in manifest[sid]['events']:
            us, ue = float(e['user']['start']), float(e['user']['end'])
            f, busy = first_start(rec, int(us / FRAME) + 1, int((ue + 2.0) / FRAME) + 1, bias, window)
            if busy:
                stats[cat]['busy'].append(1)
                continue
            if f is None:
                stats[cat]['missed'].append(1)
            elif f * FRAME < ue - 0.24:
                stats[cat]['early'].append(1)
            else:
                stats[cat]['on_time'].append(1)
                stats[cat]['latency'].append(f * FRAME - ue)
    return stats


def tt_row(stats, cats):
    n = {k: sum(len(stats[c][k]) for c in cats) for k in ('early', 'on_time', 'missed', 'busy')}
    lat = [x for c in cats for x in stats[c]['latency']]
    total = n['early'] + n['on_time'] + n['missed']
    return dict(turns=total, on_time=round(n['on_time'] / max(1, total), 3), early=round(n['early'] / max(1, total), 3),
                missed=round(n['missed'] / max(1, total), 3), busy=n['busy'],
                latency_p50=round(float(np.median(lat)), 2) if lat else None)


# ------------------------------------------------------------------ yields

def user_run(rms, f, need):
    block, run, quiet = f - 1, 0, 0
    while 0 <= block < len(rms) and run < need:
        if rms[block] >= VOICE_RMS:
            run, quiet = run + 1, 0
        else:
            quiet += 1
            if quiet > 1:
                break
        block -= 1
    return run


def first_stops(rec, readout, threshold, window, gate):
    """{rid: first stop frame} under the setting, replaying the server's advance_yield over the trace."""
    rms, stops, recent, pending, rid_prev = rec['block_rms'], {}, [], False, None
    for row in rec['trace']:
        rid, speaking = row['rid'], row['speaking']
        if rid != rid_prev:
            recent, pending, rid_prev = [], False, rid
        if not speaking or rid in stops:
            recent, pending = [], False
            continue
        real = row['p_real']
        null = row['p_null'] if row['p_null'] is not None else real
        p = {'real': real, 'null': null, 'either': max(real, null)}[readout]
        recent = (recent + [p])[-window:]
        fires = 1 - np.prod([1 - x for x in recent]) >= threshold
        if gate:
            if fires or pending:
                if user_run(rms, row['f'], gate) >= gate:
                    fires, pending = True, False
                else:
                    fires, pending = False, user_run(rms, row['f'], gate) > 0
        if fires:
            stops[rid] = row['f']
    return stops


def actual_stops(rec):
    """The stops the run itself made (pass A), by reply."""
    stops = {}
    for e in rec['events']:
        if e['type'] == 'yield':
            rid = rec['trace'][e['frame']]['rid']
            stops.setdefault(rid, e['frame'])
    return stops


def barge_ins(m):
    onsets = []
    for o in sorted([float(e['interrupt_onset']) for e in m['events'] if e.get('interrupt_onset') is not None]
                    + [float(e['user']['start']) for e in m['events']]):
        if not onsets or o - onsets[-1] >= 0.3:
            onsets.append(o)
    return onsets


def yields(recs, readout, threshold, window, gate):
    out = defaultdict(lambda: defaultdict(float))
    for sid, rec in recs.items():
        cat, m = rec['category'], manifest[sid]
        onsets = barge_ins(m)
        distract = spans([d for d in m['distractors'] if d.get('kind') != 'backchannel'], 0.5)
        backch = spans(m['backchannels'] + [d for d in m['distractors'] if d.get('kind') == 'backchannel'], 0.5)
        users = [(float(e['user']['start']), float(e['user']['end'])) for e in m['events']]
        trace = rec['trace']
        stops = actual_stops(rec) if readout == 'actual' else first_stops(rec, readout, threshold, window, gate)
        out[cat]['speech_minutes'] += sum(r['speaking'] for r in trace) * FRAME / 60
        for rid, f in stops.items():
            t = f * FRAME
            if not any(0 <= t - o <= 1.6 for o in onsets):
                kind = ('distractor' if inside(t, distract) else 'backchannel' if inside(t, backch)
                        else 'user_speech' if inside(t, users) else 'silence')
                out[cat]['false'] += 1
                out[cat]['false_' + kind] += 1
        audible = set(rec['audio_frames'])
        for o in onsets:
            f = int(o / FRAME) + 1
            if f >= len(trace) or not trace[f]['speaking']:
                continue
            first = stops.get(trace[f]['rid'])
            if first is not None and first < f:
                continue
            stopped = first is not None and first - f <= 20
            if stopped or sum(g in audible for g in range(f, f + 25)) >= 10:
                out[cat]['onsets'] += 1
                if first is not None and (first - f) * FRAME <= 1.6:
                    out[cat]['success'] += 1
                    out[cat]['latency_sum'] += (first - f) * FRAME
                else:
                    out[cat]['missed'] += 1
    return out


def y_row(out, cats):
    s = defaultdict(float)
    for c in cats:
        for k, v in out[c].items():
            s[k] += v
    genuine = s['false_distractor'] + s['false_backchannel'] + s['false_silence']
    minutes = max(1e-9, s['speech_minutes'])
    return dict(onsets=int(s['onsets']), success=round(s['success'] / max(1, s['onsets']), 3),
                latency=round(s['latency_sum'] / max(1, s['success']), 2), speech_minutes=round(s['speech_minutes'], 2),
                false_per_min=round(s['false'] / minutes, 3), genuine_false_per_min=round(genuine / minutes, 3),
                false=int(s['false']), false_distractor=int(s['false_distractor']),
                false_backchannel=int(s['false_backchannel']), false_user=int(s['false_user_speech']),
                false_silence=int(s['false_silence']))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--work', required=True, help='the tuning folder: tune_set/ and traces/')
    ap.add_argument('--tag', default='', help='traces/<tag>/ (a checkpoint other than the first)')
    args = ap.parse_args()
    setup(args.work, args.tag)
    result = {'turn_taking': [], 'yields': []}
    A, B = load('A'), load('B')
    cats = sorted({r['category'] for r in A.values()})
    for bias, window in BIASES:
        stats = turn_taking(A, bias, window)
        for g, members in GROUPS.items():
            members = [c for c in members if c in cats]
            if members:
                result['turn_taking'].append(dict(bias=bias, window=list(window), group=g, **tt_row(stats, members)))
    sim_a = {k: v for k, v in A.items() if v['category'] != 'realworld'}
    out = yields(sim_a, 'actual', None, None, None)
    for g, members in GROUPS.items():
        members = [c for c in members if c in {r['category'] for r in sim_a.values()}]
        if members:
            result['yields'].append(dict(readout='actual_pass_A', threshold=None, window=None, gate=None, group=g,
                                         **y_row(out, members)))
    cats_b = sorted({r['category'] for r in B.values()})
    for readout, threshold, window, gate in YIELD_GRID:
        out = yields(B, readout, threshold, window, gate)
        for g, members in GROUPS.items():
            members = [c for c in members if c in cats_b]
            if members:
                result['yields'].append(dict(readout=readout, threshold=threshold, window=window, gate=gate, group=g,
                                             **y_row(out, members)))
    result['sessions'] = {'A': len(A), 'B': len(B)}
    path = WORK / f"tune_scores{'_' + TAG if TAG else ''}.json"
    path.write_text(json.dumps(result, indent=1))
    print(json.dumps(result['sessions']), '->', path)


if __name__ == '__main__':
    main()

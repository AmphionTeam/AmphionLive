"""Pick decode settings from analyze_tune.py's scores, by the rule the V4.1 preset was chosen with.

    python pick_settings.py --work WORK [--tag TAG ...]       (several tags: a setting must pass on every one)

Start bias (pass A): the (bias, window) answering the most real-world turns on time, among those that add at most
--early-budget (1 point) of early starts on the simulated sessions over bias 0. Ties: fewer early starts, then the
weaker bias.
Yields (pass B): the (readout, threshold, window, gate) catching the most simulated barge-ins within 1.6 s, among
those with at most --false-budget genuine false stops a minute of model speech (distractor, backchannel, silence)
on the simulated sessions, and at most --realworld-budget stops in silence a minute on the real-world sessions when
they were traced in pass B. Settings within --tie (1.5 points, about one barge-in of ~90) of the best count as tied;
among them the highest threshold wins (the most margin above the head's noise floor), then fewer false stops,
then the smaller speech gate.
"""
import argparse
import json
from pathlib import Path


def scores(work, tag):
    return json.loads((Path(work) / f"tune_scores{'_' + tag if tag else ''}.json").read_text())


def index(rows, keys):
    return {tuple(r[k] if not isinstance(r[k], list) else tuple(r[k]) for k in keys) + (r['group'],): r for r in rows}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--work', required=True)
    ap.add_argument('--tag', action='append', default=None, help="traces/<tag>; '' (the default) is traces/ itself")
    ap.add_argument('--early-budget', type=float, default=0.01)
    ap.add_argument('--false-budget', type=float, default=0.07)
    ap.add_argument('--realworld-budget', type=float, default=0.10)
    ap.add_argument('--tie', type=float, default=0.015)
    args = ap.parse_args()
    tags = args.tag or ['']
    runs = {t: scores(args.work, t) for t in tags}

    # ---- start bias
    tt = {t: index(s['turn_taking'], ('bias', 'window')) for t, s in runs.items()}
    settings = sorted({k[:2] for k in next(iter(tt.values()))})
    feasible = []
    for b, w in settings:
        rows = {t: (tt[t].get((b, w, 'sim')), tt[t].get((b, w, 'realworld'))) for t in tags}
        if any(sim is None for sim, _ in rows.values()):
            continue
        ok = all(sim['early'] <= tt[t][(0.0, (6, 38), 'sim')]['early'] + args.early_budget + 1e-9
                 for t, (sim, _) in rows.items())
        if ok:
            rw = [r['on_time'] for _, r in rows.values() if r is not None]
            early = sum(sim['early'] for sim, _ in rows.values()) / len(rows)
            feasible.append((sum(rw) / max(1, len(rw)), -early, b, (b, w), rows))
    feasible.sort(key=lambda x: (x[0], x[1], x[2]), reverse=True)
    best = feasible[0]
    print(f'start bias: --start-pad-bias {best[3][0]} --bias-window {best[3][1][0]} {best[3][1][1]}')
    for t, (sim, rw) in best[4].items():
        print(f"  [{t or 'base'}] sim on-time {sim['on_time']} early {sim['early']}"
              + (f"; real-world on-time {rw['on_time']} missed {rw['missed']}" if rw else ''))

    # ---- yields
    ys = {t: index(s['yields'], ('readout', 'threshold', 'window', 'gate')) for t, s in runs.items()}
    candidates = []
    for key in {k[:4] for k in next(iter(ys.values())) if k[0] != 'actual_pass_A'}:
        sims = {t: ys[t].get(key + ('sim',)) for t in tags}
        if any(r is None for r in sims.values()):
            continue
        if any(r['genuine_false_per_min'] > args.false_budget + 1e-9 for r in sims.values()):
            continue
        rws = [ys[t].get(key + ('realworld',)) for t in tags]
        if any(r is not None and r['false_silence'] / max(1e-9, r['speech_minutes']) > args.realworld_budget + 1e-9
               for r in rws):
            continue
        success = sum(r['success'] for r in sims.values()) / len(sims)
        false = sum(r['genuine_false_per_min'] for r in sims.values()) / len(sims)
        candidates.append((success, false, key, sims, rws))
    top = max(c[0] for c in candidates)
    tied = [c for c in candidates if c[0] >= top - args.tie]
    # Highest threshold, then fewest false stops, most barge-ins, the smallest gate (it delays every stop), the
    # longest window.
    tied.sort(key=lambda c: (c[2][1], -c[1], c[0], -c[2][3], c[2][2]), reverse=True)
    success, false, (readout, threshold, window, gate), sims, rws = tied[0]
    print(f'yields: --yield-readout {readout} --yield-threshold {threshold} --yield-window {window} '
          f'--min-user-speech-frames {gate}')
    for t, r in sims.items():
        print(f"  [{t or 'base'}] sim barge-ins {r['success']} of {r['onsets']} at {r['latency']} s; genuine false "
              f"{r['genuine_false_per_min']}/min ({r['false']} stops, {r['false_user']} inside a user turn)")
    for t, r in zip(tags, rws):
        if r is not None:
            print(f"  [{t or 'base'}] real-world: {r['false']} stops not near a barge-in ({r['false_silence']} in "
                  f"silence) over {r['speech_minutes']} min of model speech")
    print(f'  best feasible success {top:.3f}; {len(tied)} settings within {args.tie}')


if __name__ == '__main__':
    main()

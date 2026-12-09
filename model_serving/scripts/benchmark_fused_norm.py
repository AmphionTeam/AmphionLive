#!/usr/bin/env python3
"""Measure one Thinker decode step with and without the Triton-fused RMSNorm.

One process, one checkpoint load, one GPU state: the only difference between the two
measurements is ``amphionlive1.fused_norm`` swapping the two norm forwards, so the delta
is the patch and not drift between runs. Both variants also emit the same deterministic
argmax token trace from identical synthetic inputs, which is the execution check the
numeric unit test cannot give (whole graph, real weights, real buckets).

Isolated GPU probe: it needs the memory of a stopped peer and must never run next to a
full serving instance. Same synthetic-KV caveat as benchmark_thinker_decode.py: no
encoder, Talker, WS pacing or EOS stop, so this is compute capacity, not natural tok/s.
"""
from __future__ import annotations

import argparse
import gc
import json
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import torch
import yaml

from amphionlive1 import fused_norm
from amphionlive1.batched_thinker import BatchedThinker
from amphionlive1.model import load_model


def summary(values):
    ms = statistics.median(values)
    return {'median_ms': ms, 'steps_per_second': 1000 / ms, 'runs_ms': values}


@torch.inference_mode()
def measure(model, args, mode):
    fused_norm.uninstall()
    if mode == 'fused' and not fused_norm.install(model):
        raise RuntimeError('fused norm needs CUDA + triton and CUDA is not available')
    thinker = BatchedThinker(model, max_rows=1, max_len=args.max_len, cuda_graph=True)
    row = {'row': 0, 'token': model.im_start, 'yield_in': False, 'user': None, 'closed': False, 'bias': 0.0}

    def fresh():
        thinker.reset_row(0)
        thinker.pos[0] = args.context
        row['token'] = model.im_start

    def step_once():
        out = thinker.step([row], 1)
        row['token'] = out[0][0]

    fresh()
    for _ in range(args.warm):
        step_once()
    _, Lb = thinker.buckets(1, args.context)
    graph = thinker.graphs[(1, Lb)]

    gpu_ms, host_ms = [], []
    for _ in range(args.repeats):
        first = torch.cuda.Event(enable_timing=True)
        last = torch.cuda.Event(enable_timing=True)
        first.record()
        for _ in range(args.steps):
            graph.graph.replay()
        last.record()
        last.synchronize()
        gpu_ms.append(first.elapsed_time(last) / args.steps)
        thinker.pos[0] = args.context
        torch.cuda.synchronize()
        started = time.perf_counter()
        for _ in range(args.steps):
            step_once()
        torch.cuda.synchronize()
        host_ms.append((time.perf_counter() - started) * 1000 / args.steps)

    # Deterministic argmax trace from a clean row: identical inputs must give identical ids.
    fresh()
    trace = []
    for _ in range(args.tokens):
        step_once()
        trace.append(int(row['token']))

    # Same-input hidden-state comparison: the token trace shows the samples agree, this bounds how
    # far the two implementations drift inside the model before that argmax.
    hidden_trace = []
    if args.compare_steps > 0:
        fresh()
        for _ in range(args.compare_steps):
            out = thinker.step([row], 1)
            row['token'] = out[0][0]
            hidden_trace.append(out[4][0].float().cpu())

    if args.trace_output and mode == 'fused':
        profiled = 12
        with torch.profiler.profile(activities=[torch.profiler.ProfilerActivity.CPU,
                                               torch.profiler.ProfilerActivity.CUDA]) as prof:
            for _ in range(profiled):
                thinker.step([row], 1, graph=False)
            torch.cuda.synchronize()
        target = Path(args.trace_output)
        prof.export_chrome_trace(str(target.with_suffix('.trace.json')))
        target.with_suffix('.operators.txt').write_text(
            prof.key_averages().table(sort_by='self_device_time_total', row_limit=30))
        print(json.dumps({'stage': 'trace', 'output': str(target.with_suffix('.trace.json'))}), flush=True)

    result = {'mode': mode, 'attention_bucket': Lb, 'context_slots': args.context,
              'graph_compute': summary(gpu_ms), 'host_feedback_decode': summary(host_ms),
              'token_trace': trace, 'fused_installed': fused_norm.installed()}
    del thinker, graph
    torch.cuda.synchronize()
    # Hidden rows stay out of the report: they are compared in memory, not serialised.
    return result, hidden_trace


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', default='config/model.finetuned-talker.yaml')
    parser.add_argument('--checkpoint', required=True, help='local AmphionLive checkpoint directory')
    parser.add_argument('--output', default='bench.json')
    parser.add_argument('--context', type=int, default=512, help='synthetic KV slots already in the row')
    parser.add_argument('--steps', type=int, default=96)
    parser.add_argument('--repeats', type=int, default=3)
    parser.add_argument('--warm', type=int, default=8)
    parser.add_argument('--tokens', type=int, default=8)
    parser.add_argument('--compare-steps', type=int, default=0, help='same-input hidden comparison length')
    parser.add_argument('--trace-output', default='', help='eager chrome trace for the fused run')
    parser.add_argument('--max-len', type=int, default=2048)
    parser.add_argument('--mem-fraction', type=float, default=0.30)
    parser.add_argument('--modes', default='baseline,fused')
    args = parser.parse_args()

    torch.set_num_threads(4)
    torch.cuda.set_per_process_memory_fraction(args.mem_fraction)
    torch.manual_seed(20261117)
    config = yaml.safe_load(Path(args.config).read_text())
    started = time.monotonic()
    model, _ = load_model(config, args.checkpoint, torch.device('cuda'), with_dots=False)
    print(json.dumps({'stage': 'loaded', 'seconds': time.monotonic() - started}), flush=True)

    report = {'schema': 1, 'checkpoint': str(args.checkpoint), 'gpu': torch.cuda.get_device_name(),
              'torch': torch.__version__, 'cuda': torch.version.cuda,
              'probe': 'synthetic KV state, real checkpoint, batch=1; no encoder/Talker/WS/EOS',
              'parameters': sum(p.numel() for p in model._causal().parameters()),
              'dtype': str(next(model._causal().parameters()).dtype),
              'loaded_seconds': time.monotonic() - started, 'runs': []}

    hidden_by_mode = {}
    try:
        for mode in [m.strip() for m in args.modes.split(',') if m.strip()]:
            gc.collect()
            torch.cuda.empty_cache()
            item, hidden = measure(model, args, mode)
            report['runs'].append(item)
            hidden_by_mode[mode] = hidden
            print(json.dumps(item), flush=True)
    finally:
        fused_norm.uninstall()

    by_mode = {run['mode']: run for run in report['runs']}
    if {'baseline', 'fused'} <= set(by_mode):
        base, fused = by_mode['baseline'], by_mode['fused']
        delta = base['graph_compute']['median_ms'] - fused['graph_compute']['median_ms']
        report['delta'] = {
            'graph_ms_saved': delta,
            'graph_speedup': base['graph_compute']['median_ms'] / fused['graph_compute']['median_ms'],
            'baseline_steps_per_second': base['graph_compute']['steps_per_second'],
            'fused_steps_per_second': fused['graph_compute']['steps_per_second'],
            'token_trace_identical': base['token_trace'] == fused['token_trace'],
        }
        base_hidden = hidden_by_mode.get('baseline') or []
        fused_hidden = hidden_by_mode.get('fused') or []
        if base_hidden and len(base_hidden) == len(fused_hidden):
            gaps = [(a - b).abs().max().item() for a, b in zip(base_hidden, fused_hidden)]
            cosines = [torch.nn.functional.cosine_similarity(a.flatten(), b.flatten(), dim=0).item()
                       for a, b in zip(base_hidden, fused_hidden)]
            report['delta'].update({
                'hidden_steps': len(gaps),
                'hidden_max_abs_diff': max(gaps),
                'hidden_mean_abs_diff': sum(gaps) / len(gaps),
                'hidden_min_cosine': min(cosines),
                'hidden_rel_rms': (sum(((a - b).float().pow(2).mean().item()) for a, b in zip(base_hidden, fused_hidden))
                                   / len(gaps)) ** 0.5,
            })
        print(json.dumps(report['delta']), flush=True)

    Path(args.output).parent.mkdir(parents=True, exist_ok=True)
    Path(args.output).write_text(json.dumps(report, indent=1))
    print(json.dumps({'stage': 'written', 'output': str(args.output)}), flush=True)


if __name__ == '__main__':
    main()

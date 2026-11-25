#!/usr/bin/env python3
"""Isolated single-row Thinker decode microbenchmark (no WS/audio pacing/Talker).

Loads the real checkpoint. Context state is synthetic and no EOS stopping is used:
reported steps/s is a compute-capacity probe, not useful natural-language tokens/s.
Run on a GPU with enough free memory; never launch alongside a full serving GPU.
"""
from __future__ import annotations
import argparse
from collections import Counter
import json
from pathlib import Path
import statistics
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

def summarize_trace(path, steps):
    """Count CUDA kernels only; annotation ranges include gaps and are not GPU work."""
    if steps < 1:
        raise ValueError('profile steps must be positive')
    events = json.loads(Path(path).read_text())['traceEvents']
    kernels = [e for e in events if e.get('cat') == 'kernel' and e.get('ph') == 'X']
    names, groups = Counter(), Counter()
    for event in kernels:
        name, duration = event['name'], event['dur'] / 1000 / steps
        names[name] += duration
        lower = name.lower()
        if 'splitkreduce' in lower:
            group = 'split_k_reduction'
        elif any(s in lower for s in ('nvjet', 'gemm', 'gemv')):
            group = 'matrix_kernels'
        elif 'copy' in lower:
            group = 'copy_and_cast'
        elif 'reduce' in lower or 'softmax' in lower:
            group = 'reduction_and_softmax'
        elif 'conv' in lower:
            group = 'convolution'
        else:
            group = 'other_pointwise_and_custom'
        groups[group] += duration
    total = sum(names.values())
    return {'basis': 'CUDA kernel duration sum; eager diagnostic, not CUDA graph latency or stage attribution',
            'profile_steps': steps, 'kernels_per_step': len(kernels) / steps,
            'summed_kernel_ms_per_step': total,
            'groups': {key: {'ms_per_step': value, 'fraction': value / total if total else 0}
                       for key, value in groups.most_common()},
            'top_kernels': [{'name': name, 'ms_per_step': value} for name, value in names.most_common(20)]}


def summary(values):
    ms = statistics.median(values)
    return {'median_ms': ms, 'steps_per_second': 1000 / ms, 'runs_ms': values}


def benchmark(args):
    import torch
    import yaml
    from amphionlive1.model import load_model
    from amphionlive1.batched_thinker import BatchedThinker
    with torch.inference_mode():
        return _benchmark(args, torch, yaml, load_model, BatchedThinker)


def _benchmark(args, torch, yaml, load_model, BatchedThinker):
    torch.set_num_threads(4)
    torch.cuda.set_per_process_memory_fraction(0.34)
    torch.manual_seed(20261117)
    cfg = yaml.safe_load(Path(args.config).read_text())
    start = time.monotonic()
    model, _ = load_model(cfg, args.checkpoint, torch.device('cuda'), with_dots=False)
    print(json.dumps({'stage': 'loaded', 'seconds': time.monotonic()-start}), flush=True)
    thinker = BatchedThinker(model, max_rows=1, max_len=max(20480,max(args.contexts)+args.steps+256),
                             cuda_graph=True)
    report = {'schema': 1, 'checkpoint': str(args.checkpoint), 'gpu': torch.cuda.get_device_name(),
              'torch': torch.__version__, 'cuda': torch.version.cuda,
              'probe': 'synthetic KV/recurrent state, real checkpoint, batch=1; no audio encoder, direct-audio yield readout, Talker, WS pacing or EOS stop',
              'load_seconds': time.monotonic()-start, 'parameters': sum(p.numel() for p in model._causal().parameters()),
              'dtype': str(next(model._causal().parameters()).dtype), 'steps': args.steps, 'results': []}
    for context in args.contexts:
        for length_mode in ('serving-bucket', 'tight-bucket'):
            limit = context + args.steps + 32
            bucket = next((x for x in (256,512,1024,2048,4096,8192,16384,32768) if x >= limit), limit)
            old_buckets = thinker.len_buckets
            if length_mode == 'tight-bucket': thinker.len_buckets = (bucket, thinker.max_len)
            thinker.reset_row(0)
            thinker.pos[0] = context
            row = {'row': 0, 'token': model.im_start, 'yield_in': False, 'user': None, 'closed': False, 'bias': 0.0}
            for _ in range(8):
                out=thinker.step([row], 1);row['token']=out[0][0]
            _, Lb = thinker.buckets(1, context)
            graph = thinker.graphs[(1,Lb)]
            gpu_ms=[];host_ms=[]
            for _ in range(args.repeats):
                # Fixed device inputs: CUDA graph compute only, not an autoregressive semantic test.
                a,b=torch.cuda.Event(enable_timing=True),torch.cuda.Event(enable_timing=True)
                a.record()
                for _ in range(args.steps):graph.graph.replay()
                b.record();b.synchronize();gpu_ms.append(a.elapsed_time(b)/args.steps)
                thinker.pos[0]=context
                torch.cuda.synchronize();t=time.perf_counter()
                for _ in range(args.steps):
                    out=thinker.step([row],1);row['token']=out[0][0]
                torch.cuda.synchronize();host_ms.append((time.perf_counter()-t)*1000/args.steps)
            item={'context_slots':context,'length_mode':length_mode,'attention_bucket':Lb,
                  'graph_compute':summary(gpu_ms),'host_feedback_decode':summary(host_ms)}
            report['results'].append(item)
            print(json.dumps(item),flush=True)
            thinker.len_buckets=old_buckets
    # Eager operator attribution is separate; timings are not substituted for graph timings.
    thinker.pos[0]=512
    def tagged(name, fn):
        def run(*a, **kw):
            with torch.profiler.record_function(name): return fn(*a, **kw)
        return run
    thinker._attn_step=tagged('stage.full_attention',thinker._attn_step)
    thinker._linear_step=tagged('stage.linear_attention',thinker._linear_step)
    model.fusion.forward=tagged('stage.fusion',model.fusion.forward)
    model.thinker.audio_proj.forward=tagged('stage.user_projection',model.thinker.audio_proj.forward)
    thinker.causal.lm_head.forward=tagged('stage.lm_head',thinker.causal.lm_head.forward)
    for layer in thinker.lm.layers: layer.mlp.forward=tagged('stage.mlp',layer.mlp.forward)
    profile_steps = 12
    with torch.profiler.profile(activities=[torch.profiler.ProfilerActivity.CPU,torch.profiler.ProfilerActivity.CUDA]) as prof:
        for _ in range(profile_steps):thinker.step([row],1,graph=False)
        torch.cuda.synchronize()
    Path(args.output).parent.mkdir(parents=True,exist_ok=True)
    trace=str(Path(args.output).with_suffix('.trace.json'));prof.export_chrome_trace(trace)
    table=prof.key_averages().table(sort_by='self_device_time_total',row_limit=30)
    Path(args.output).with_suffix('.operators.txt').write_text(table)
    report['profile_mode']='eager, separate attribution only'
    # record_function GPU ranges include CPU launch gaps/overlaps: do not report
    # them as stage compute time or percentages. Keep the trace for inspection.
    report['kernel_profile'] = summarize_trace(trace, profile_steps)

    report['allocated_gib']=torch.cuda.memory_allocated()/2**30
    report['reserved_gib']=torch.cuda.memory_reserved()/2**30
    report['finished_at']=time.time()
    Path(args.output).write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
    print(table,flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--config')
    p.add_argument('--checkpoint')
    p.add_argument('--output',required=True)
    p.add_argument('--summarize-trace',help='CPU-only processing of an existing Chrome trace; does not run the model')
    p.add_argument('--profile-steps',type=int,default=12,help='number of eager steps in an existing trace')
    p.add_argument('--contexts',nargs='+',type=int,default=[128,512,2048,8192])
    p.add_argument('--steps',type=int,default=96)
    p.add_argument('--repeats',type=int,default=3)
    a=p.parse_args()
    if a.steps<1 or a.repeats<1 or a.profile_steps<1 or min(a.contexts)<0:
        p.error('positive steps/repeats/profile-steps and nonnegative contexts required')
    if a.summarize_trace:
        Path(a.output).write_text(json.dumps(summarize_trace(a.summarize_trace,a.profile_steps),indent=2)+'\n')
    elif not a.config or not a.checkpoint:
        p.error('--config and --checkpoint are required for a GPU benchmark')
    else:
        benchmark(a)

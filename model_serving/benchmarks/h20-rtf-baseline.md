# H20 RTF Baseline — checkpoint-8000-v3

Baseline benchmark for the batched `flexislm_serve.batched_server` on the H20 GPU node.
Run with [`scripts/benchmark_rtf.py`](../scripts/benchmark_rtf.py).

## Setup

| Config | Value |
|---|---|
| Checkpoint | checkpoint-8000-v3 |
| GPU | NVIDIA H20 (96 GB VRAM) |
| `--max-sessions` | 8 |
| `--dit-rows` | 8 |
| `--talker-procs` | 1 |
| `--talker-mode` | thread |
| `--batched-dit` | on |
| Date | 2026-11-16 |

## Results

| N sessions | TTFA p50 (ms) | TTFA mean (ms) | audio_rtf mean | frame_ms p50 | Thinker RTF |
|---:|---:|---:|---:|---:|---:|
| 1 | 521 | 521 | 0.988 | 20.7 | 0.259 |
| 2 | 757 | 757 | 0.979 | 28.0 | 0.350 |
| 4 | 1205 | 1205 | 0.934 | 12.6 | 0.158 |
| 8 | 2497 | 2502 | 0.826 | 14.1 | 0.176 |

Thinker RTF = frame_ms_p50 / 80 ms (the per-frame budget).

Confirmed across two independent runs (previous run: N=4 p50=1254 ms, N=8=2589 ms — same trend).

## N=8 Per-Session TTFA — Bimodal Pattern

```text
[0]  3338 ms  ██████████████████████████  Batch-2
[1]  1656 ms  █████████████              Batch-1
[2]  3347 ms  ██████████████████████████  Batch-2
[3]  1654 ms  █████████████              Batch-1
[4]  3355 ms  ██████████████████████████  Batch-2
[5]  1652 ms  █████████████              Batch-1
[6]  3364 ms  ██████████████████████████  Batch-2
[7]  1652 ms  █████████████              Batch-1
```

Batch-2 / Batch-1 ratio: **3350 / 1653 = 2.03×**

The TTS LLM (dots.tts autoregressive stage) processes sessions in serial batches of 4.
Sessions in the first batch get TTFA ~1653 ms; sessions in the second batch wait for the first
to finish, giving TTFA ~3350 ms ≈ 1653 × 2.

## Instance Comparison (N=1 / N=2)

| Instance | Checkpoint | dit-rows | N=1 TTFA | N=2 TTFA | N=2 frame_ms |
|---|---|---:|---:|---:|---:|
| Main (8767) | 8000-v3 | 8 | 521 ms | 757 ms | 28.0 |
| Standby (8791) | 14000 | 2 | 527 ms | 853 ms | 28.0 |

Identical Thinker frame_ms at N=2 (28.0 ms on both) confirms the step time is CUDA-graph-bound,
not checkpoint-dependent. Standby's +13% higher TTFA at N=2 likely reflects TTS pipeline differences
in checkpoint-14000.

## H20 VRAM Allocation

| Process | VRAM |
|---|---:|
| Main (8767, max-sessions=8, dit-rows=8) | 50,342 MB (49.2 GB) |
| Standby (8791, max-sessions=2, dit-rows=2) | 36,388 MB (35.5 GB) |
| Other | 1,246 MB (1.2 GB) |
| **Free** | **9,371 MB (9.2 GB)** |
| Total | 97,871 MB (95.6 GB) |

## Findings

### Bottleneck: TTS LLM, not the Thinker

The Thinker (LM) step grows only 12% from N=4 to N=8 (12.6 ms → 14.1 ms), well below the
80 ms/frame budget. The bottleneck is the autoregressive LLM stage inside dots.tts.
The 2.03× bimodal ratio at N=8 is the mathematical signature of two serial 4-session batches.

### Batched DiT is effective

`--batched-dit --dit-rows 8` keeps audio_rtf below 1.0 at all load levels (0.826 at N=8).
Audio generation never falls behind real-time.

### CUDA graph overhead at low concurrency

Thinker frame_ms is higher at N=1 (20.7 ms) and N=2 (28.0 ms) than at N=4 (12.6 ms). CUDA
graphs compiled for the max batch capacity carry fixed pad overhead that is amortized by N=4.
Expected behavior — not a regression.

## Next Steps

1. **Test `DUPLEX_TALKER_PROCS=2`** (highest priority): stop Standby V3 during a maintenance
   window to free 36 GB VRAM, restart main with `DUPLEX_TALKER_PROCS=2`. Expected N=8 p50
   TTFA: ~1653 ms (−34% from 2497 ms today). The env var is already supported in `service.py`.

2. **Batched TTS LLM decoding**: investigate whether dots.tts can batch multiple sessions'
   autoregressive steps to eliminate the serial batch structure.

3. **vllm/sglang on the Thinker**: not the first priority — Thinker RTF is 0.16–0.35 at all
   tested load levels. Revisit if N > 8 or Thinker becomes a bottleneck.

## Running the Benchmark

```bash
# on the GPU node, inside the runtime env
python scripts/benchmark_rtf.py                      # default: 1 2 4 8 sessions
python scripts/benchmark_rtf.py --sessions 1 2 4 8  # explicit
python scripts/benchmark_rtf.py --url ws://127.0.0.1:8791  # standby instance
```

Needs: `websockets`, `numpy` (included in the runtime environment).
Connects directly to the model server (no auth, 127.0.0.1) — run on the GPU node only.

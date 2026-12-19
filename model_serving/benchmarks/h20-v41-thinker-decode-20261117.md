# H20 V4.1 single-row Thinker decode baseline (2026-11-17)

BF16 single-row Thinker decode with CPU token feedback runs at **89–92 steps/s** (below the
100 steps/s target). Diagnostic baseline only; no online inference changes.

## Measurement scope

- Commit `4f9c3cd096ed1a817f94c57f241de92ca4cb60c1`, `checkpoint-6000-v4.1` (merged LoRA,
  8,953,803,264 params, BF16) on NVIDIA H20 (`torch 2.8.0+cu128` / CUDA 12.8).
- `BatchedThinker` with `max_rows=1`, `max_len=20480` (20.28 GiB allocated, 21.09 GiB
  reserved). 96 steps × 3 rounds (median), timing both fixed-input CUDA graph replay and
  `BatchedThinker.step` with real CPU token feedback.
- Synthetic KV and recurrent state, no EOS stop, no audio encoder, Talker, WebSocket, 80 ms
  pacing, or direct-audio yield readout (`user=None`; fusion, user projection, and in-graph
  text/control heads remain active). Compute probe only—does not represent live frame time.

## Results

| Context slots | Scan bucket | CUDA graph (ms/step) | CPU feedback (ms/step) | CPU feedback (steps/s) |
| ---: | ---: | ---: | ---: | ---: |
| 128 | 2048 | 10.782 | 10.944 | 91.37 |
| 128 (tight bucket) | 256 | 10.686 | 10.855 | 92.12 |
| 512 | 2048 | 10.772 | 10.941 | 91.40 |
| 512 (tight bucket) | 1024 | 10.721 | 10.887 | 91.86 |
| 2048 | 4096 | 10.782 | 10.947 | 91.35 |
| 8192 | 16384 | 11.017 | 11.184 | 89.41 |

Reaching 100 steps/s requires cutting ~0.944 ms/step at 128 slots (+9.4% throughput) and
+11.8% at 8,192 slots. Bucket tightening (~0.096 ms), CPU feedback (~0.16 ms), and context
growth from 128 to 8,192 (~0.24 ms) are all secondary.

## GPU profile and optimization priority

Eager 12-step Chrome trace summing `cat=kernel` durations: 2,468 kernels/step totaling
10.329 ms (kernel-name breakdown only; does not replace CUDA-graph wall time):

| Mutually exclusive kernel class | ms/step | Share |
| --- | ---: | ---: |
| Matrix kernels | 5.419 | 52.5% |
| Other elementwise / custom kernels | 2.360 | 22.8% |
| Copies and dtype casts | 1.500 | 14.5% |
| Split-K merges | 0.522 | 5.0% |
| Reductions and softmax | 0.445 | 4.3% |
| Convolutions | 0.083 | 0.8% |

The largest single kernel (`nvjet_tst_64x8_64x16_2x1_v_bz_splitK_TNT`) takes 3.684 ms/step.

Priority order:

1. Batch-1 GEMV / fused implementations for projection, MLP, LM head, and split-K paths.
2. Fuse RMSNorm, gating, casts, and small linear-attention ops (CUDA graphs eliminate host
   dispatch, not kernel count).
3. Inspect weight layout, casts, and cache reuse (~17.9 GB BF16 weights; bandwidth counters
   not yet measured).
4. Scan buckets and host staging as secondary wins; quantization only with full audio/quality
   regression testing.

A/B every change on the same checkpoint and context, checking per-step logits/tokens, native
yield, speech, tool calls, barge-in, and listening quality.

## Reproduction

Run on an isolated GPU with spare VRAM (never alongside a loaded serving process):

```bash
python model_serving/scripts/benchmark_thinker_decode.py \
  --config /path/to/model.yaml --checkpoint /path/to/checkpoint-6000-v4.1 \
  --output /path/to/decode.json

# Re-summarize an existing trace on CPU without loading weights
python model_serving/scripts/benchmark_thinker_decode.py \
  --summarize-trace /path/to/decode.trace.json --profile-steps 12 \
  --output /path/to/kernel-summary.json
```

Live 80 ms audio slots are paced by real-time input (~12.5 slots/s), whereas tool-call
generation is not audio-paced; faster decode cuts tool-call latency and adds concurrency
headroom.

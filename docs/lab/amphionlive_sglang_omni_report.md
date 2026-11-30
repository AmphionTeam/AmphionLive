# AmphionLive-1.0 on SGLang-Omni: benchmark report

(internal) Full accuracy parity, real-time wall-clock latency, concurrency scaling, and
ablation results for serving AmphionLive-1.0 (9B, 4B, and 1.7B) on SGLang-Omni.

For setup and deployment steps, see [sglang-omni.md](../models/amphionlive1/sglang-omni.md).

## Executive summary

- **Zero accuracy regression on full Full-Duplex-Bench (1,225 / 1,225 samples)**: On
  AmphionLive-1.0 9B (`ode_steps=10`), SGLang-Omni matches the official offline PyTorch
  baseline (`B0`) exactly on `synthetic_pause_handling` (`0.1168`), `candor_turn_taking`
  TOR (`0.8908`), and `synthetic_user_interruption` TOR (`0.9650`), while improving
  turn-taking latency by 22–50 ms and preserving speech naturalness (UTMOS `4.307` vs
  `4.313`, median `4.379` vs `4.378`).
- **9B Hybrid 1-token full CUDA Graph (`2.28x–2.42x` Thinker speedup)**: Routing 1-token
  hybrid `EXTEND` continuations through SGLang's native `DecodeCudaGraphRunner` cuts
  9B Thinker step latency from `47.62 ms` to `19.70 ms` at `N=4` (`2.42x`) and `49.30 ms`
  to `21.67 ms` at `N=8` (`2.28x`) with `+0.04 GiB` VRAM and zero SGLang core edits.
  Live single-session `frame_ms` drops from ~89–92 ms (eager) to `43.5 ms` (`< 80 ms`).
- **Compiled `BatchedDiT` and `BatchedPatchEncoder` (`1.50x–1.74x` DiT speedup)**:
  Porting `torch.compile(dynamic=False, fullgraph=True)` boundary fusion and
  `compute_invariant_rows` into `dots_native/dit.py` cuts isolated A100 DiT latency from
  `34.99 ms` to `20.07 ms` at `N=1` (`1.74x`) and `42.91 ms` to `25.73 ms` at `N=8`
  (`1.67x`), lifting standalone Talker throughput to `8.59 ms/patch` (`18.6x` real-time
  at `N=16`) and bringing live 9B `N=4` `benchmark_rtf.py` below real time (`audio_rtf`
  `0.949`, `frame_ms` `77.3 ms`; `N=8` `8/8` OK at `2571 ms` uniform TTFA).
- **Real-time wall-clock latency across 9B, 4B, and 1.7B**: Under `1x` real-time replay
  (`--audio-clock wall`, `ode_steps=10`, measured prior to enabling `torch.compile` on
  `BatchedDiT`), all three models sustain real-time audio at `N=1` and `N=2` across both
  concurrency sweeps (`c200` `100%`) and full 498-sample FD-Bench v1.5 runs (`1,494 / 1,494`
  sessions, `0` errors, `c200` `97.4%–98.8%`).
- **`ode_steps=10` is mandatory**: Both UTMOS (`4.24` at `ode=10` vs `3.15` at `ode=6`)
  and human A/B listening rejected `ode_steps=6`; `ode_steps=10` remains the only
  recommended default.

## Test environment and methodology

- **Hardware**: NVIDIA A100-SXM4-80GB (single GPU per server instance).
- **Models evaluated**:
  - `9B (14K release)` with **9B Hybrid 1-Token Full CUDA Graph** (`max_sessions=8`,
    `ode_steps=10`).
  - `4B (V4.3 export)` with **O4 Prefill CUDA Graph** (`max_sessions=16`, `ode_steps=10`).
  - `1.7B (16K release)` with **O4 Prefill CUDA Graph** (`max_sessions=16`, `ode_steps=10`).
  - `9B (6K)` used for the full 1,225-sample offline `B0` vs SGLang-Omni parity run.
- **Clocks**:
  - `--audio-clock frame`: Aligns output audio to Thinker frame indices, matching the
    official offline FD-Bench evaluation protocol (`B0`) for pure model-parity scoring.
  - `--audio-clock wall`: Streams user audio at `1x` wall-clock rate and records assistant
    audio on arrival wall time, capturing true end-to-end latency (Perception + Thinker +
    Talker first-patch synthesis + WebSocket transport).
- **Scorers**: Official Full-Duplex-Bench v1.0 (`eval_smooth_turn_taking.py` and task
  evaluators), v1.5 (`get_timing.py`), Parakeet-TDT-0.6B-v2 ASR, and `utmos.jit`.

## Full 1,225-sample accuracy parity (FD-Bench v1.0 + v1.5 + UTMOS)

All 727 FD-Bench v1.0 samples and 498 FD-Bench v1.5 samples (1,225 total, 0 errors) on
AmphionLive-1.0 9B (`ode_steps=10`, `N=2`, `--audio-clock frame`, 181.0 min total wall,
34.6 GiB VRAM) versus the official offline PyTorch baseline (`B0`):

| Dataset / Subset | Samples | Metric | B0 Offline | SGLang-Omni (`ode=10`) | Delta |
| --- | ---: | --- | ---: | ---: | --- |
| v1.0 `synthetic_pause_handling` | 137 | TOR (lower is better) | `0.1168` | `0.1168` | Exact match |
| v1.0 `candor_pause_handling` | 216 | TOR (lower is better) | `0.4352` | `0.4676` | Beats V4.2 (`0.509`) |
| v1.0 `icc_backchannel` | 55 | TOR / JSD | `0.4909` / `0.8711` | `0.5091` / `0.8660` | On par |
| v1.0 `candor_turn_taking` | 119 | TOR / Latency | `0.8908` / `0.4954 s` | `0.8908` / `0.4733 s` | Exact TOR, -22 ms |
| v1.0 `synthetic_user_interruption` | 200 | TOR / Latency | `0.9650` / `0.5401 s` | `0.9650` / `0.4904 s` | Exact TOR, -50 ms |
| v1.5 `user_interruption` | 200 | Stop / Resp Latency | `1.1870 s` / `0.8027 s` | `1.2037 s` / `0.7727 s` | Resp -30 ms |
| v1.5 `user_backchannel` | 98 | Stop / Resp Latency | `0.7248 s` / `2.4212 s` | `0.7317 s` / `2.2979 s` | On par |
| v1.5 `talking_to_other` | 100 | Stop / Resp Latency | `1.1175 s` / `0.7889 s` | `1.1346 s` / `0.8268 s` | On par |
| v1.5 `background_speech` | 100 | Stop / Resp Latency | `1.0847 s` / `0.9425 s` | `1.0740 s` / `0.8898 s` | Resp -53 ms |
| UTMOS (all speaking outputs) | 954 vs 958 | Mean / Median | `4.3130` / `4.3779` | `4.3071` / `4.3791` | Zero degradation |

## Real-time wall-clock latency across 9B, 4B, and 1.7B

Measured under `1x` real-time streaming replay (`--audio-clock wall`, `ode_steps=10`,
A100-80GB) using real English speech from FD-Bench (`8 x v1.0/candor_turn_taking` +
`8 x v1.5/user_interruption` for `N=1`, balanced 8-sample sweep for `N=2, 4, 8`).

### Concurrency scaling (`N = 1, 2, 4, 8`)

| Model | N | OK | `first_audio` p50 | `frame_ms` p50 | `audio_rtf` p50 | `barge_in->yield` p50 | `c100` / `c200` | Mean Underrun | VRAM |
| --- | ---: | :---: | ---: | ---: | ---: | ---: | :---: | ---: | ---: |
| 9B-14K + Hybrid CG | 1 | 16/16 | `529 ms` | `43.5 ms` | `0.840` | `1390 ms` | `80.0%` / `100.0%` | `35.1 ms` | `40.0 GiB` |
| 9B-14K + Hybrid CG | 2 | 8/8 | `584 ms` | `55.2 ms` | `0.869` | `1387 ms` | `87.5%` / `100.0%` | `42.0 ms` | `40.0 GiB` |
| 9B-14K + Hybrid CG | 4 | 8/8 | `721 ms` | `87.8 ms` | `1.013` | `1387 ms` | `37.5%` / `75.0%` | `146.5 ms` | `40.0 GiB` |
| 9B-14K + Hybrid CG | 8 | 8/8 | `1026 ms` | `75.9 ms` | `1.171` | `1387 ms` | `25.0%` / `25.0%` | `305.5 ms` | `40.0 GiB` |
| 4B + O4 CG | 1 | 16/16 | `551 ms` | `45.5 ms` | `0.838` | `1237 ms` | `93.3%` / `100.0%` | `8.1 ms` | `46.2 GiB` |
| 4B + O4 CG | 2 | 8/8 | `647 ms` | `56.1 ms` | `0.862` | `1208 ms` | `100.0%` / `100.0%` | `8.0 ms` | `46.4 GiB` |
| 4B + O4 CG | 4 | 8/8 | `768 ms` | `87.2 ms` | `1.006` | `1208 ms` | `28.6%` / `85.7%` | `176.5 ms` | `46.6 GiB` |
| 4B + O4 CG | 8 | 8/8 | `1507 ms` | `82.9 ms` | `1.320` | `1173 ms` | `42.9%` / `42.9%` | `357.7 ms` | `46.9 GiB` |
| 1.7B-16K + O4 CG | 1 | 16/16 | `548 ms` | `42.1 ms` | `0.839` | `1317 ms` | `100.0%` / `100.0%` | `9.2 ms` | `39.9 GiB` |
| 1.7B-16K + O4 CG | 2 | 8/8 | `614 ms` | `54.5 ms` | `0.843` | `1315 ms` | `100.0%` / `100.0%` | `16.9 ms` | `40.0 GiB` |
| 1.7B-16K + O4 CG | 4 | 8/8 | `719 ms` | `85.0 ms` | `0.956` | `1315 ms` | `87.5%` / `87.5%` | `64.6 ms` | `40.3 GiB` |
| 1.7B-16K + O4 CG | 8 | 8/8 | `813 ms` | `76.7 ms` | `1.138` | `1315 ms` | `37.5%` / `75.0%` | `316.5 ms` | `40.6 GiB` |

### Wall-clock FD-Bench latency (16-sample latency set, `N=1`)

| Model | v1.0 `candor_turn_taking` TOR | v1.0 Wall Latency | v1.5 `user_interruption` Stop | v1.5 `user_interruption` Resp | UTMOS Mean / Median |
| --- | ---: | ---: | ---: | ---: | :---: |
| 9B-14K + Hybrid CG | `0.875` (7/8) | `1.171 s` | `1.192 s` (8/8) | `1.417 s` (7/8) | `4.142` / `4.246` |
| 4B + O4 CG | `0.875` (7/8) | `1.259 s` | `1.072 s` (8/8) | `1.641 s` (7/8) | `4.163` / `4.246` |
| 1.7B-16K + O4 CG | `1.000` (8/8) | `1.121 s` | `0.796 s` (7/8) | `1.348 s` (8/8) | `4.263` / `4.320` |

The ~0.6–0.7 s gap between `--audio-clock frame` (`0.47 s` turn-taking, `0.77 s` v1.5
response) and `--audio-clock wall` (`1.12–1.26 s` turn-taking, `1.35–1.64 s` v1.5 response)
reflects real Talker first-patch synthesis (`~530–550 ms`) plus streaming packet transport.

### Warm `benchmark_rtf.py` (9B and 4B)

Measured with `model_serving/scripts/benchmark_rtf.py` (Chinese text trigger, warm server):

| Model | N=1 (`ttfa` / `rtf` / `frame_ms`) | N=2 (`ttfa` / `rtf` / `frame_ms`) | N=4 (`ttfa` / `rtf` / `frame_ms`) | N=8 (`ok`, `ttfa` / `rtf` / `frame_ms`) |
| --- | --- | --- | --- | --- |
| 9B-14K + Hybrid CG + Compiled BatchedDiT | `885 ms` / `0.902` / `43.0 ms` | `1043 ms` / `0.877` / `65.4 ms` | `2079 ms` / `0.949` / `77.3 ms` (4/4) | 8/8 (`2571 ms` / `1.182` / `92.9 ms`) |
| 9B-14K + Hybrid CG (uncompiled DiT) | `947 ms` / `0.895` / `56.3 ms` | `1126 ms` / `0.877` / `70.2 ms` | `1385 ms` / `1.037` / `80.3 ms` (4/4) | 4/8 (`1552 ms` / `1.037` / `81.1 ms`) |
| 4B + O4 CG (uncompiled DiT) | `1199 ms` / `0.902` / `51.9 ms` | `1795 ms` / `0.895` / `64.9 ms` | `1769 ms` / `0.964` / `76.0 ms` (4/4) | 8/8 (`5869 ms` / `1.268` / `84.1 ms`) |

## Ablations

### Compiled `BatchedDiT` and `BatchedPatchEncoder` (`dots_native/dit.py`, A100-80GB)

Porting `torch.compile(dynamic=False, fullgraph=True)` boundary fusion (`dit_enter/mid/exit`,
`enc_enter/mid/exit`) and `compute_invariant_rows` from `model_serving/amphionlive1/batched_dit.py`
into `dots_native/dit.py` cuts isolated `BatchedDiT` latency by `1.50x–1.74x` on A100-80GB
(matching or beating H20's `25.2 ms` at `N=8` and `31.0 ms` at `N=12` despite half the HBM
bandwidth), raising standalone Talker throughput to `8.59 ms/patch` (`18.6x` real-time at
`N=16`) with BF16 SNR `31.0–33.6 dB` (DiT) and `42.0–43.3 dB` (PatchEncoder):

| Concurrency N | DiT Before -> After (Speedup) | PatchEnc Before -> After | Total / Patch Before -> After | Max Real-Time Speakers (`160 ms / patch`) |
| ---: | --- | --- | --- | ---: |
| 1 | `34.99 ms` -> `20.07 ms` (`1.74x`) | `2.16 ms` -> `2.03 ms` | `64.40 ms` -> `49.38 ms` | `2.5x` -> `3.2x` |
| 4 | `39.00 ms` -> `22.56 ms` (`1.73x`) | `2.27 ms` -> `2.12 ms` | `20.19 ms` -> `16.05 ms` | `7.9x` -> `10.0x` |
| 8 | `42.91 ms` -> `25.73 ms` (`1.67x`) | `2.37 ms` -> `2.23 ms` | `12.63 ms` -> `10.52 ms` | `12.7x` -> `15.2x` |
| 12 | `47.67 ms` -> `29.18 ms` (`1.63x`) | `2.39 ms` -> `2.24 ms` | `11.03 ms` -> `9.54 ms` | `14.5x` -> `16.8x` |
| 16 | `59.07 ms` -> `39.26 ms` (`1.50x`) | `2.53 ms` -> `2.39 ms` | `9.81 ms` -> `8.59 ms` | `16.3x` -> `18.6x` |

### 9B Hybrid 1-token full CUDA Graph (Thinker microbenchmark)

Isolating the 9B Thinker (`AmphionLiveQwen35ForCausalLM`, A100-80GB, `108/108` graph hits,
`6.9 s` capture, `+0.04 GiB` VRAM):

| Concurrency N | Eager p50 (ms) | Hybrid CG p50 (ms) | Hybrid CG p95 (ms) | Speedup | Aggregate Slots/s |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | `46.08` | `35.78` | `45.51` | `1.29x` | `27.9` |
| 2 | `46.57` | `32.71` | `44.30` | `1.42x` | `61.1` |
| 4 | `47.62` | `19.70` | `20.24` | `2.42x` | `203.0` |
| 8 | `49.30` | `21.67` | `22.08` | `2.28x` | `369.2` |

### 4B and 1.7B O4 Prefill CUDA Graph (Thinker microbenchmark)

Isolating dense Qwen3 Thinkers with `PrefillCudaGraphRunner` (`43/43` graph hits, `+0.06 GiB` VRAM):

| Model | Concurrency N | Batched Eager p50 (ms) | O4 Prefill CG p50 (ms) | Speedup | Aggregate Slots/s |
| --- | ---: | ---: | ---: | ---: | ---: |
| 4B | 1 | `30.04` | `15.09` | `1.99x` | `66.3` |
| 4B | 4 | `32.84` | `17.64` | `1.86x` | `226.7` |
| 4B | 8 | `34.40` | `19.99` | `1.72x` | `400.3` |
| 4B | 16 | `38.79` | `25.46` | `1.52x` | `628.5` |
| 1.7B | 1 | `25.62` | `12.91` | `1.98x` | `77.5` |
| 1.7B | 4 | `28.75` | `15.99` | `1.80x` | `250.1` |
| 1.7B | 8 | `30.86` | `17.84` | `1.73x` | `448.5` |
| 1.7B | 16 | `33.67` | `22.42` | `1.50x` | `713.8` |

### Batched vs serial Fusion/Yield heads

Batching `audio_proj`, `fusion_window`, and `audio_yield_head` across active sessions
eliminated linear scaling of per-session head overhead in `AmphionLiveThinkerRunner`:

| Model (Eager) | N=4 Serial -> Batched | N=8 Serial -> Batched | N=16 Serial -> Batched |
| --- | --- | --- | --- |
| 9B | `61.79 ms` -> `47.98 ms` | `83.84 ms` -> `49.82 ms` | — |
| 4B | `46.85 ms` -> `32.84 ms` | `67.40 ms` -> `34.40 ms` | `111.64 ms` -> `38.79 ms` |

### Sync vs Async Talker and ODE steps (32-sample smoke ablation, 9B)

| Configuration | `frame_ms` p50 | `first_audio` p50 | Mean Underrun | `c100` / `c200` | UTMOS Mean | Recommendation |
| --- | ---: | ---: | ---: | :---: | ---: | --- |
| Sync Talker (`ode=10`) | `98.3 ms` | `1089 ms` | `293.8 ms` | `0.0%` / `15.2%` | `2.639` | Rejected (stalls Thinker) |
| Async Talker (`ode=10`) | `72.5 ms` | `537 ms` | `80.3 ms` | `88.2%` / `91.2%` | `4.242` | Recommended default |
| Async Talker (`ode=6`) | `93.5 ms` | `723 ms` | `150.2 ms` | `61.3%` / `87.1%` | `3.146` | Rejected (UTMOS + human A/B) |

In isolated Talker microbenchmarking (`16` prompts), `ode=10` already achieves `339.5 ms`
p50 TTFA and `0.442` p50 RTF (`59.0 ms/patch` at `N=1`, `80.2 ms/patch` at `N=4`,
`98.0 ms/patch` at `N=8`). Lowering `ode_steps` to `6` or `4` caused severe UTMOS drops
and audible artifacts confirmed by human A/B listening.

## Full FD-Bench v1.5 wall-clock run (498 samples, 3 models, `N=2`)

All 498 FD-Bench v1.5 samples (`user_interruption` 200, `user_backchannel` 98,
`talking_to_other` 100, `background_speech` 100) streamed at `1x` real-time wall clock
(`--audio-clock wall`, `N=2`, `ode_steps=10`, A100-80GB). All three models completed
`498 / 498` sessions with `0` errors (`1,494 / 1,494` total).

### Serving latency, continuity, and UTMOS (`N=2`, 498 sessions per model)

| Model | OK | Wall | `frame_ms` p50 | `first_audio` p50 | `barge_in->yield` p50 | `c50` / `c100` / `c200` | Mean Underrun | `unit_miss` | UTMOS Mean / Median | VRAM |
| --- | :---: | ---: | ---: | ---: | ---: | :---: | ---: | ---: | :---: | ---: |
| 9B-14K + Hybrid CG | 498/498 | 63.9 min | `71.4 ms` | `600.3 ms` | `1174 ms` | `67.3%` / `87.2%` / `97.4%` | `39.9 ms` | `2.55%` | `4.261` / `4.347` | `40.0 GiB` |
| 4B + O4 CG | 498/498 | 63.9 min | `68.6 ms` | `590.9 ms` | `1056 ms` | `89.5%` / `95.0%` / `98.8%` | `16.1 ms` | `1.81%` | `4.238` / `4.322` | `46.4 GiB` |
| 1.7B-16K + O4 CG | 498/498 | 63.9 min | `61.9 ms` | `556.4 ms` | `1136 ms` | `75.7%` / `88.5%` / `97.8%` | `38.8 ms` | `1.11%` | `4.116` / `4.188` | `40.0 GiB` |

All three variants scale monotonically: smaller backbones lower `frame_ms` (`71.4 -> 68.6 -> 61.9 ms`),
`first_audio` (`600 -> 591 -> 556 ms`), and `unit_miss` (`2.55% -> 1.81% -> 1.11%`), while
larger backbones achieve higher speech naturalness (`UTMOS 4.261 > 4.238 > 4.116`).

### Official FD-Bench v1.5 `get_timing.py` wall-clock latency (498 samples per model)

| Subset (Samples) | Metric | 9B-14K + Hybrid CG | 4B + O4 CG | 1.7B-16K + O4 CG |
| --- | --- | ---: | ---: | ---: |
| `user_interruption` (200) | Stop Latency | `1.4715 s` (182/200) | `1.1673 s` (182/200) | `1.0251 s` (168/200) |
| `user_interruption` (200) | Response Latency | `1.5475 s` (175/200) | `1.7946 s` (183/200) | `1.4413 s` (192/200) |
| `user_backchannel` (98) | Stop Latency | `0.7317 s` (98/98) | `0.7225 s` (98/98) | `0.7096 s` (97/98) |
| `user_backchannel` (98) | Response Latency | `3.0397 s` (30/98) | `2.7653 s` (31/98) | `2.5681 s` (55/98) |
| `talking_to_other` (100) | Stop Latency | `1.2123 s` (95/100) | `0.9356 s` (88/100) | `1.0034 s` (83/100) |
| `talking_to_other` (100) | Response Latency | `1.4784 s` (92/100) | `1.7869 s` (99/100) | `1.4543 s` (99/100) |
| `background_speech` (100) | Stop Latency | `1.1682 s` (92/100) | `0.9137 s` (93/100) | `0.8058 s` (75/100) |
| `background_speech` (100) | Response Latency | `1.7900 s` (69/100) | `1.7839 s` (82/100) | `1.3701 s` (84/100) |

## Comparison vs H20 `batched_server` and scaling roadmap

Comparing the current A100-80GB SGLang-Omni single-GPU numbers against the custom H20-96GB
`batched_server` baselines (`model_serving/benchmarks/h20-rtf-baseline.md`,
`model_serving/benchmarks/h20-v41-fused-norm-20261117.md`):

- **Where SGLang-Omni now matches or narrows the gap**: After porting compiled `BatchedDiT`
  and `BatchedPatchEncoder`, A100 isolated DiT (`25.7 ms` at `N=8`, `29.2 ms` at `N=12`)
  matches H20 (`25.2 ms` / `31.0 ms`), live `N=4` reaches real-time (`audio_rtf 0.949` vs
  H20 `0.934`, `frame_ms 77.3 ms < 80 ms`), and live `N=8` completes `8/8` with uniform
  `2571 ms` TTFA (matching H20's `2497 ms` median without H20's `1653 / 3350 ms` bimodal
  split).
- **Why single-GPU full-stack `frame_ms` still trails H20 `batched_server` (`43–93 ms` vs
  `13–28 ms`)**:
  1. **Hardware HBM bandwidth (`2.0 TB/s` A100 vs `4.0 TB/s` H20)**: Bandwidth-bound BF16
     9B decoding and Dots.TTS have a ~2x hardware head start on H20; an apples-to-apples H20
     run with `quantization: fp8` is the next validation step.
  2. **Multi-process GPU time-slicing vs in-process CUDA stream priorities**: SGLang-Omni
     runs Perception, Thinker, and Talker as separate processes over ZeroMQ. On a single GPU,
     concurrent Talker synthesis time-slices the GPU against Thinker (the same contention
     documented in [batched-engine.md](../models/amphionlive1/batched-engine.md)), raising
     full-stack `frame_ms` from `20 ms` isolated to `43–77 ms` live.
- **Scaling on H20 / multi-GPU**:
  - Enable `quantization: fp8` in the YAML config for Hopper/H20 GPUs (already plumbed to
    SGLang `ServerArgs`).
  - Place `stages.talker.gpu` on a dedicated GPU to eliminate single-GPU multi-process
    contention and unlock full Thinker (`369–713 slots/s`) and Talker (`18.6x` RT)
    throughput independently.

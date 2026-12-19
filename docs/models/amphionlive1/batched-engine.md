# Batched multi-session engine

> The `tools/` benchmark scripts referenced in historical notes live in EmiliaDuplex rather
> than this repository, and the older `tests/test_batched.py` and `tests/test_batched_dit.py`
> harnesses are not published here.

`amphionlive1.batched_server` serves multiple independent full-duplex calls on one GPU. It
shares model code and the WebSocket protocol with single-session `amphionlive1.server`, so
all AmphionLive clients (`amphionlive-1` frontend and browser client) connect unchanged. See
also the [historical H20 RTF baseline](../../../model_serving/benchmarks/h20-rtf-baseline.md).

## Architecture

```text
WebSocket connections (asyncio) ──audio / text──▶ Engine.inbox ──▶ Engine thread (GPU scheduler)
      ▲                                                               │ 1. Drain audio, inserts, open/close
      │ per-session events                                            │ 2. BatchedEncoder: forward ready chunks
      └──────────────────────── BatchedSession.emit ◀─────────────────│ 3. One prefill chunk (prompt tail / insert)
                                                                      │ 4. BatchedThinker: step ready / tool rows
                                                                      │ 5. Per-session FSM consumes its row
TalkerPool (thread or child process, optional separate GPU) ◀─ audio ─┘
```

| Module | Role |
| --- | --- |
| `batched_thinker.py` | Multi-row static cache (8 full-attention KV layers, 24 linear-attention states, fusion windows) with per-row positions/masks and CUDA graphs bucketed by `(rows × length)`. Inactive rows write to a scratch slot and preserve state via `where`. System-prompt prefixes are cached and copied on session start. |
| `live_encoder.py` (`BatchedEncoder`, `PooledUserEncoder`) | Batched Nemotron chunk stepping: gather per-row caches → replay CUDA graph → scatter back, masked by each row's `cache_last_channel_len`. Each session's first chunk runs eager. |
| `batched_engine.py` | Splits `LiveDuplexSession._step` into `frame_input` and `frame_output` inside `BatchedSession` while preserving reply, yield, Talker, and tool-call semantics. `Engine` runs scheduling, admission, isolation, and stats. |
| `talker.py` (`TalkerPool`, `DotsTurn`) | Interleaves multiple replies on one Talker worker by swapping dots' shared static LLM cache and FM buffers per turn (sample-identical to standalone synthesis) and routing audio by session ID. |
| `stream_vocoder.py` | Layer-cached streaming dots vocoder under CUDA graphs (replaces per-patch 33-frame window decoding; 66 dB SNR vs windowed). |
| `batched_server.py` | WebSocket server, `server full` admission, `GET /healthz`, `GET /status`, draining, and hot-swap. |

### Scheduling and GPU sharing

- **Loop order:** drain inbox → `BatchedEncoder` → up to `--prefill-chunk` prefill slots → one `BatchedThinker` step → emit results.
- **Step trigger:** a step fires when at least one session is ready and either all active sessions are ready, the oldest ready frame has waited `--coalesce-ms`, or a session is writing a tool call.
- **Cost model:** each step computes over all occupied rows (masking inactive ones), so step latency depends on active session count and longest context, not how many rows arrived this tick.
- **Tool calls and text inserts:** a session writing a tool call decodes 1 token per step (without consuming user audio) and catches up on buffered frames afterward; other sessions proceed normally. Text inserts and backend notices prefill in `--prefill-chunk` (default 256) blocks before the session's next frame.
- **Prompt caching:** plain Q&A and memory-free delegation prompts are cached at startup; sessions with saved memories restore the longest matching prefix and prefill only the remainder before sending `session.ready`.
- **Shared-GPU Talker priority (`--talker-mode thread`, default):** the engine runs on a high-priority CUDA stream while the in-process Talker thread runs on a low-priority stream (`queue.SimpleQueue`, `sys.setswitchinterval(0.001)`). When any session lags by more than 3 frames, the Talker yields between cycles so the Thinker catches up. Use `--talker-mode process` only when the Talker owns a dedicated GPU (`--talker-device cuda:N`), because separate processes time-slice a shared GPU and stall the Thinker.

### Isolation and fault handling

- Reply IDs use `session_id << 32`, routing Talker audio strictly per session with no cross-talk.
- On barge-in (`yield`), already-generated but unsent patches for that reply are dropped immediately so stale audio never reaches the client after it clears playback.
- A per-session error or exhausted Thinker cache closes only that session (`error`, then disconnect); a GPU error during a shared batch step affects all active sessions.
- A Talker error removes only that session's Talker state; Talker child processes exit automatically if the server exits.

## Protocol and operations

Wire messages match `server.py` byte-for-byte (`session.start`, `session.ready`, binary PCM16, `input.text`, `reply.*`, `yield`, `tool_call`, `input.read`, `stats` every 2 s, `error`). Batched-server additions:

- **Capacity rejection:** new connections above `--max-sessions` receive `{"type": "error", "message": "server full"}` and close.
- **`GET /healthz`:** returns `200` once warm-up finishes and recording storage (if enabled) is healthy, else `503`.
- **`GET /status`:** JSON metrics for gateways (`active_sessions`, `capacity`, `speaking`, `frame_ms_p50/p99`, `input_lag_ms_p50/p99`, `rows_per_step_mean`, `encoder_ms_p50/p99`, `host_ms_p50/p99`, `refused`, `closed_with_error`, `talker`).
- **Recording (`--record-dir`):** off by default. When pointed at a writable directory, each call records raw streams on the fly and writes WAVs on a worker thread on close (`meta.json`, `events.jsonl`, `frames.jsonl`, `user_16k.wav`, `assistant_48k.wav`; add `--record-stereo` for `stereo_48k.wav`). If free space falls below `--record-min-free-gb` (default `100` GB) or storage fails, new calls are rejected with `recording_unavailable`. Gateways can pass `record_id` in `session.start` to share the call folder with `gateway.json`.
- **Draining and hot-swap:** send `SIGUSR2` to stop accepting new sessions before restarting on a new Hugging Face checkpoint. In-place [hot-swap](../../../model_serving/amphionlive1/hot_swap.py) (`--swap-file` + `SIGUSR1`) applies only to compatible native full-Thinker checkpoints with an identical frontend contract (and matching `bridge.pt` / `dots_core.pt` SHA-256 in `.receipt.json` when Talker is enabled).

## Parameters

Prepare the environment and weights per the [Quick start](../../../model_serving/README.md#quick-start), then run from `model_serving/`. Decode and turn-taking defaults already match the AmphionLive-1.0 release ([Settings](../../../model_serving/README.md#settings)).

```bash
python -m amphionlive1.batched_server --checkpoint CKPT --config CFG --host 127.0.0.1 --port 8767 \
  --max-sessions 32 --max-slots 8192 --talker-procs 1 --talker-mode thread --talker-device cuda
```

Startup takes ~3–4 minutes on H20 (Thinker load ~80 s, graph capture ~25–35 s, Talker load and warm-up ~140 s in parallel).

| Flag | Default | Role |
| --- | --- | --- |
| `--max-sessions` | `32` | Max concurrent sessions (Thinker cache rows). VRAM per row: `max-slots × 32 KiB + 48 MiB`. |
| `--max-slots` | `16384` | Thinker cache slots per session (1 per 80 ms frame + prompt/inserts/tools; `8192` ≈ 10.5 min, `16384` ≈ 21 min). |
| `--talker-procs` | `2` | Talker worker count (`0` disables speech synthesis; use `1` when sharing a GPU with Thinker). |
| `--talker-mode` | `thread` | In-process thread on a low-priority CUDA stream (shared GPU). Use `process` only on a dedicated Talker GPU. |
| `--talker-device` | `cuda` | Talker GPU (for example `cuda:1` for a dedicated Talker card). |
| `--max-backlog-frames` | `125` | Overload protection: closes the most backlogged non-tool session above this threshold (`125` = 10 s; `0` disables). |
| `--vocoder` | `cached` | `cached` (streaming layer-cached vocoder) or `windowed` (original dots decoder). |
| `--batched-dots` | off | Batches multiple active replies' LLM rows and vocoder steps inside one Talker worker. |
| `--batched-dit` | off | Requires `--batched-dots`: batches DiT ODE and patch encoder across rows (see below). |
| `--dit-rows` | `8` | Batched DiT pool rows (~1.07 GB/row at `--dit-patches 128`); overflow replies fall back to per-row dots. |
| `--dit-patches` | `128` | Patches per DiT pool row (160 ms each); longer replies hand off to per-row dots at patch 129. |
| `--ode-steps` | `10` | Euler ODE steps per dots patch. Keep `10` in production ([quality note](sglang-omni.md#keep-ode_steps10)). |
| `--coalesce-ms` | `12` | Max wait after the first ready frame before launching a Thinker step. |
| `--prefill-chunk` | `256` | Max prefill slots processed per engine loop iteration. |

## Single-GPU capacity and sizing

Recommended shared-GPU production command (~45 GB VRAM on H20: 18 GB Thinker weights, 8 GB KV cache at 16 × 16,384, ~3 GB linear state/encoder, ~13 GB in-process dots, ~3 GB CUDA graphs):

```bash
python -m amphionlive1.batched_server --checkpoint CKPT --config CFG --host 127.0.0.1 --port 8767 \
  --max-sessions 16 --max-slots 16384 --talker-procs 1 --talker-mode thread --batched-dots
```

Measured H20 benchmarks (BF16, `--talker-mode thread`, `--batched-dots`):

| Workload | Result | Takeaway |
| --- | --- | --- |
| Listen-only (`--talker-procs 0`), 64 sessions / 10 min | Input lag p50 122 ms / p99 154 ms, max step ≤ 33.7 ms, 0 errors | Thinker/encoder scales to 64 sessions on one H20. |
| Full-stack, 16 sessions / 10 min (`--max-slots 10240`) | Input lag p50 67 ms / p99 102 ms, max step 21.7 ms, 0 errors | Listening and barge-in stay real-time; Talker saturates when > 4–5 speak at once. |
| Full-stack, 32 sessions / 10 min | Input lag p50 99 ms / p99 146 ms, max step 109.6 ms (> 80 ms) | Heavy Talker contention pushes occasional Thinker steps over 80 ms. |

**Real bottleneck — concurrent speakers.** One shared-GPU Talker thread sustains **~4–5 concurrent speakers** in real time (~7 on a dedicated GPU). Exceeding this does not hurt listening, yields, or text, but slows audio playback for all speaking sessions. Size gateway capacity around `E[speaking] ≤ 4` with low overflow probability (assuming each session speaks a fraction `p` of the time):

| Online sessions | `p = 0.3` expected / `P(>4)` | `p = 0.5` expected / `P(>4)` |
| ---: | ---: | ---: |
| 6 | 1.8 / 1% | 3.0 / 11% |
| 8 | 2.4 / 6% | 4.0 / 36% |
| 10 | 3.0 / 15% | 5.0 / 62% |
| 12 | 3.6 / 28% | 6.0 / 81% |
| 16 | 4.8 / 55% | 8.0 / 96% |

Start Q&A workloads (`p ≈ 0.3`) around 8 sessions and long-reply workloads (`p ≈ 0.5`) around 6 sessions, then tune from `/status`'s `speaking` count. To scale speaking capacity while keeping `--ode-steps 10`:

1. **Dedicated Talker GPU:** run `--talker-mode process --talker-device cuda:1` (~7 concurrent speakers on the second GPU; 50–64 online sessions on the Thinker GPU).
2. **Optional `--batched-dit`:** raises standalone Talker capacity to ~14 concurrent speakers (trade-offs below).

## Known limitations

- **Talker speaking ceiling:** ~4–5 concurrent speakers on a shared GPU (~7 dedicated; ~14 standalone with `--batched-dit`, unmeasured full-stack on a shared GPU). Above that, audio underruns while listening stays unaffected.
- **64-patch bucket growth pause:** long dots replies hit a ~0.6 s pause when crossing 64 patches (same as single-session).
- **Multi-row bf16 tie-breaking:** batched GEMM accumulation order can pick a different tied token than single-session, so replies are behaviorally equivalent rather than token-identical.
- **Single-thread encoder + Thinker:** scaling past ~60 sessions requires multiple server workers behind a gateway.

## Batched DiT and patch encoder (`--batched-dit`)

Optional high-throughput path in `amphionlive1/batched_dit.py` (off by default). Requires `--batched-dots`.

- **`BatchedDiT`:** maintains a preallocated bf16 KV pool `[nfe, layers, R, 2, heads, T, hd]` read in-place via per-row SDPA masks and rotary positions across all 10 Euler CFG steps per patch (including first-patch dummy slots) under bucketed CUDA graphs. Replies exceeding `--dit-patches` (default 128 ≈ 20.5 s) export their cache to per-row dots at patch 129; overflow when the pool is full also routes to per-row dots.
- **`BatchedPatchEncoder`:** per-row 24-layer KV cache (capacity 512 patches) and stacked conv tail states under bucketed CUDA graphs; no fallback needed.
- **Memory:** **1.07 GB per row** at `--dit-patches 128` (0.967 GB DiT pool + 0.101 GB patch encoder + 4.5 MB modulations; 0.495 GB DiT pool at 64 patches) plus ~0.5–1 GB graph pool.
- **Standalone speed (H20, no Thinker):** sustains **14 concurrent speakers** in real time vs 6 with `--batched-dots` (~2.3×; 16 speakers lag by ~2%). Full-stack shared-GPU throughput is not yet measured.
- **Parity trade-off:** logic matches per-row dots in fp32 (112 dB latent SNR), but in bf16 cuBLAS/Inductor kernel selection varies by row count and the 10-step CFG ODE amplifies ULP differences. Across 12 test sentences (48 kHz waveforms, Nemotron ASR), standalone `--batched-dit` achieved 6.3 dB waveform SNR and 7.90% CER (4-way batched: 5.3 dB / 8.58% CER), comparable to switching dots itself from `flex` to `sdpa` (8.6 dB / 8.69% CER vs 8.80% baseline). Human listening evaluation is still required before enabling in production.

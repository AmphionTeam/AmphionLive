# AmphionLive-1.0 model server

Serve the AmphionLive-1.0 full-duplex speech model on an NVIDIA GPU and talk to it live
through your microphone from the browser client, Pi, Claude Code, Codex CLI, or DSH.

The server runs as a WebSocket service on a Linux GPU node and processes microphone audio
in 80 ms frames: a streaming Nemotron encoder feeds a Thinker LLM, which drives a
streaming `dots.tts` Talker. It listens while it speaks, stops when you interrupt, and in
delegation mode hands tasks to your coding agent and reports progress and results. Your
computer needs no GPU and connects over an SSH tunnel.

> For macOS desktop voice control (`AmphionLive-VoiceControl-9B`, on-screen text and tool
> calls without a Talker), see [voice_control/README.md](voice_control/README.md). For
> offline Apple Silicon inference, see [mac/README.md](../mac/README.md).

This directory contains the inference server only (training code is maintained
separately); the client side lives in `harness/` at the repository root. Checkpoints, base
models, the Python environment, `third_party/`, `weights/`, `runs/`, and recordings are
not committed. The [technical report](https://arxiv.org/html/2612.13684v1#S2) describes
the encoder, Thinker, Talker, and three training stages.

```text
 laptop (macOS / Linux)                                     GPU node
 ┌──────────────────────────────────────┐   ssh -L 8765     ┌──────────────────────────────────────────────┐
 │ AmphionLive client (amphionlive-1)   │ ────────────────▶ │ amphionlive1.server / batched_server   :8765 │
 │  mic ─ echo-cancelled PCM16 16 kHz ──┼── binary frames ─▶│  Nemotron encoder (streaming, CUDA graph)    │
 │  speaker ◀─ PCM16 48 kHz ────────────┼◀── binary frames ─│  Thinker, 1 step / 80 ms (CUDA graph)        │
 │  events: reply / yield / tool_call ◀─┼◀── JSON ──────────│  dots.tts Talker, 160 ms patches (worker)    │
 │  agent notices, typed text ──────────┼── JSON ──────────▶│  optional session recording                  │
 │  coding agent ◀─────────── delegate  │                   └──────────────────────────────────────────────┘
 └──────────────────────────────────────┘
```

Contents: [Quick start](#quick-start) · [1. GPU sizing](#1-gpu-requirements-and-sizing) ·
[2. Environment](#2-python-environment) · [3. Models](#3-models-and-checkpoints) ·
[4. Server](#4-run-the-server) · [5. Tunnel](#5-the-ssh-tunnel) ·
[6. Client](#6-connect-a-client) · [7. Optional features](#7-optional-features-and-evaluation) ·
[8. Recordings](#8-recordings-and-debugging) · [9. Troubleshooting](#9-troubleshooting) ·
[10. Code map](#10-code-map)

Further reading: [batched engine](../docs/models/amphionlive1/batched-engine.md) ·
[SGLang-Omni](../docs/models/amphionlive1/sglang-omni.md) ·
[long sessions](../docs/models/amphionlive1/long-session.md) ·
[conversation runtime](../docs/models/amphionlive1/conversation-runtime.md)

## Quick start

These steps launch a single-session **AmphionLive-1.0-9B** BF16 server (requires at least
32 GiB free VRAM; for 16–28 GiB GPUs, pick a smaller size or quantization from
[Choose settings for your GPU](#choose-settings-for-your-gpu) first).

1. On the GPU node, clone the repository and download a merged release checkpoint together
   with the shared encoder and Talker (install `huggingface_hub[cli]` if `hf` is missing):

   ```bash
   git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive/model_serving
   hf download AmphionLive/AmphionLive-1.0-9B --local-dir weights/amphionlive-9b
   hf download nvidia/nemotron-3.5-asr-streaming-0.6b nemotron-3.5-asr-streaming-0.6b.nemo \
     --local-dir weights/nemotron-3.5-asr-streaming-0.6b
   hf download AmphionLive/AmphionLive-1.0-Talker --local-dir weights/amphionlive-1.0-talker
   ```

2. Point [`config/model.yaml`](config/model.yaml) at the shared Talker and disable the
   Thinker-to-Talker bridge (keep the default `encoder_path`):

   ```yaml
   encoder_path: weights/nemotron-3.5-asr-streaming-0.6b/nemotron-3.5-asr-streaming-0.6b.nemo
   dots_path: weights/amphionlive-1.0-talker
   talker_bridge: false
   ```

3. Build the Python environment once (10–20 minutes) and start the server:

   ```bash
   export CKPT=weights/amphionlive-9b
   bash scripts/setup_env.sh                       # creates ./.env and runs scripts/check_env.py
   conda activate ./.env
   bash scripts/start_server.sh
   tail -f runs/server_$(hostname)_8765.log        # ready at "listening on ws://127.0.0.1:8765" (5-15 min)
   ```

4. On your laptop, open an [SSH tunnel](#5-the-ssh-tunnel) (leave it running):

   ```bash
   ssh -N -L 8765:127.0.0.1:8765 user@gpu-host
   ```

5. In another terminal on your laptop, start the
   [browser client](../docs/get-started/hosts/web.md#run-it) and open the printed URL for
   a live Q&A call:

   ```bash
   cd AmphionLive
   node harness/hosts/web/serve.mjs --model ws://127.0.0.1:8765
   ```

To connect Pi, Claude Code, Codex CLI, or DSH instead, see
[6. Connect a client](#6-connect-a-client). End the browser call first when using the
single-session server.

## 1. GPU requirements and sizing

| Requirement | Details |
| --- | --- |
| GPU | One NVIDIA GPU visible to PyTorch; choose model and precision for your [free VRAM](#choose-settings-for-your-gpu). |
| CPU | The 80 ms frame loop is bound by Python and kernel launches, so single-core CPU speed matters; 4 free cores are enough. |
| Disk | About 15 GB for `./.env` and 26 GB for the 9B checkpoint, encoder, and shared Talker. |
| Software | Linux, `git`, conda (Miniconda is enough), network access to PyPI, `download.pytorch.org`, GitHub, and Hugging Face. No system CUDA toolkit needed. |
| Access | SSH from your laptop to the GPU node for port forwarding. |

### Choose settings for your GPU

Check free VRAM on the target GPU with
`nvidia-smi --query-gpu=index,name,memory.free --format=csv` (1 GiB = 1,024 MiB). The
table lists starting points for one call on a BF16-capable GPU; between examples, pick the
largest tested configuration that leaves room for other allocations. See also the
[model table](../README.md#models).

| Free VRAM | Recommended starting point | Measured peak (one call) |
| --- | --- | ---: |
| 8–12 GiB | Use a remote GPU server or Apple Silicon Mac; smallest measured GPU setup peaks at 13.3 GiB | — |
| 16 GiB | 1.7B with 4-bit NF4 Talker (`batched_server`) | 13.3 GiB |
| 20 GiB | 4B with 4-bit NF4 Talker (`batched_server`) | 18.0 GiB |
| 24 GiB | [Prequantized 9B FP8 Thinker](https://huggingface.co/AmphionLive/AmphionLive-1.0-9B-FP8) on SGLang-Omni, or 4B BF16 on the native server | 22.83 GiB (9B FP8) / 19.9 GiB (4B BF16) |
| 28 GiB | 9B with 4-bit NF4 Talker if the card is otherwise idle, or 4B BF16 for headroom | 26.5 GiB / 19.9 GiB |
| 32 GiB+ | 9B BF16; for multiple concurrent callers, increase `--max-sessions` gradually and measure | 28.4 GiB |

Native BF16 and NF4 peaks were measured from cold start through a streamed reply on an
80 GB A100 (NF4 runs used adapter Thinkers; merged BF16 matched adapter BF16; 0.6B is not
yet measured separately). See
[measurement details](https://huggingface.co/AmphionLive/AmphionLive-1.0-Talker/blob/9b3d91e0f596f7812e2c07421f0244efaf21330e/README.md#deployment-memory-by-checkpoint).

After configuring model paths in [3. Models and checkpoints](#3-models-and-checkpoints), run
the batched server from `model_serving/` with the single-call sizing flags:

```bash
python -m amphionlive1.batched_server --checkpoint /path/to/checkpoint \
  --max-sessions 1 --max-slots 8192 --talker-procs 1 --talker-mode thread \
  --batched-dots --batched-dit --dit-rows 1 --dit-patches 64 --no-user-asr
```

- **BF16** is the default.
- **4-bit NF4 Talker** (`batched_server` only): install `bitsandbytes==0.49.2` in the
  serving environment and append `--talker-llm-quantization nf4`. This packs the Talker
  decoder's attention and MLP weights while keeping Thinker and Talker compute in BF16.
- **9B FP8 on 24 GiB:** download the prequantized FP8 Thinker, set `quantization: fp8` and
  `max_sessions: 1` in SGLang-Omni, and keep all three stages on one GPU. With 24,575 MiB
  free on an A100-SXM4-80GB (Marlin weight-only FP8), startup through a spoken turn peaked
  at 22.83 GiB (starting from BF16 weights with `quantization: fp8` ran out of memory
  during Thinker load; unrestricted peaked at 28.09 GiB). Physical 24 GiB cards and native
  FP8 kernels need separate verification, and the AmphionLive SGLang-Omni branch currently
  requires repository access. See the
  [9B FP8 model card](https://huggingface.co/AmphionLive/AmphionLive-1.0-9B-FP8) and
  [SGLang-Omni guide](../docs/models/amphionlive1/sglang-omni.md).

## 2. Python environment

`scripts/setup_env.sh` builds a Python 3.12 conda environment and verifies imports, GPU
access, model paths, and checkpoint files before exiting. Download the models first and
pass `CKPT` so the verification recognizes the bundled Thinker in a merged release:

```bash
CKPT=weights/amphionlive-9b bash scripts/setup_env.sh
```

The environment is created at `./.env` by default. Pass a path as the first argument to
install elsewhere, or set `CONDA=/path/to/conda` if `conda` is not on `PATH`.

Pinned stack installed by `setup_env.sh`:

1. **`torch==2.10.0` + `torchaudio==2.10.0` (`cu128` wheels):** supplies the CUDA 12.8
   runtime libraries; only a compatible NVIDIA driver is required on the host
   ([minor-version compatibility](https://docs.nvidia.com/deploy/cuda-compatibility/latest/minor-version-compatibility.html)).
2. **`requirements.txt` with `constraints.txt`:** `transformers==5.14.1` (required for
   MiMo-V2.6 / Qwen3.5), `websockets`, `soundfile`, `silero-vad`, `onnxruntime`,
   `torchdiffeq`, and `numpy==1.26.4`.
3. **NeMo (`NVIDIA-NeMo/Speech` at `097dfe9e2f`):** installed with `--no-deps` plus
   `requirements-nemo.txt` so NeMo's `transformers<=4.52` pin does not conflict with
   Qwen3.5.
4. **`dots.tts` (`rednote-hilab/dots.tts` at `b65ca71`):** cloned into
   `third_party/dots.tts` and imported directly from `third_party/dots.tts/src` (not
   pip-installed, because its metadata requires `numpy>=2.2.6` while NeMo's `numba` needs
   `numpy<2`).
5. **`scripts/check_env.py`:** runs automatically at the end.

Activate the environment (`conda activate ./.env`) or pass `PY=./.env/bin/python` to
`scripts/start_server.sh`. Re-run the environment check at any time:

```bash
python scripts/check_env.py --checkpoint /path/to/checkpoint
```

Expected output ends with `all good`.

## 3. Models and checkpoints

For a published BF16 release, follow [The checkpoint](#the-checkpoint). For LoRA adapters
or raw training `.pt` checkpoints, see
[Hugging Face LoRA adapters](#hugging-face-lora-adapters) or
[Native AmphionLive training checkpoints](#native-amphionlive-training-checkpoints).

### The checkpoint

Choose a [merged BF16 release](../README.md#models) (`AmphionLive-1.0-9B`, `4B`, `1.7B`,
or `0.6B`) that fits your GPU. All four sizes share the
[Nemotron streaming encoder](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b)
and [AmphionLive-1.0-Talker](https://huggingface.co/AmphionLive/AmphionLive-1.0-Talker).

From `model_serving/`, download the checkpoint and both shared components (for 4B, 1.7B,
or 0.6B, change only the first command):

```bash
hf download AmphionLive/AmphionLive-1.0-9B --local-dir weights/amphionlive-9b
hf download nvidia/nemotron-3.5-asr-streaming-0.6b nemotron-3.5-asr-streaming-0.6b.nemo \
  --local-dir weights/nemotron-3.5-asr-streaming-0.6b
hf download AmphionLive/AmphionLive-1.0-Talker --local-dir weights/amphionlive-1.0-talker
```

Edit [`config/model.yaml`](config/model.yaml) to keep `encoder_path`, point `dots_path` at
the shared Talker, and set `talker_bridge: false` (the shared Talker reads reply text
directly):

```yaml
encoder_path: weights/nemotron-3.5-asr-streaming-0.6b/nemotron-3.5-asr-streaming-0.6b.nemo
dots_path: weights/amphionlive-1.0-talker
talker_bridge: false
```

Pass the Thinker directory (`weights/amphionlive-9b`) via `--checkpoint` or `CKPT`. A
merged release supplies its own Thinker and tokenizer, so `mimo_path` is ignored. Keep the
full snapshot together (`config.json`, tokenizer files, `model.safetensors` or
`model.safetensors.index.json` plus shards, `audio_proj.safetensors`,
`heads.safetensors`, and `duplex_config.json`). Restart the server to switch Hub
checkpoints.

### Hugging Face LoRA adapters

For an adapter export containing `lora.safetensors`, `audio_proj.safetensors`, and
`heads.safetensors`, pass that directory to `--checkpoint` and set `mimo_path` in
`config/model.yaml` to the matching local backbone:

- `XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B`
- `Qwen/Qwen3-4B`, `Qwen/Qwen3-1.7B`, or `Qwen/Qwen3-0.6B`

Adapters merge at startup (rank 64, alpha 32 unless `duplex_config.json` overrides them).
Both Hub formats default to the
[V5.1 frontend contract](config/frontend_contract_v5_1.json). For dense Qwen3 backbones,
the server adds the training audio tokens and loads MiMo's chat template; set
`mimo_template_tokenizer` in `config/model.yaml` to a local MiMo tokenizer directory when
running offline.

### Native AmphionLive training checkpoints

To serve a `.pt` training directory directly, pass it to `--checkpoint` and set
`mimo_path` to the matching base model (even when `lm.pt` holds full weights).

| File | Requirement | Role |
| --- | --- | --- |
| `lm.pt` or `lora.pt` | One required | Full Thinker weights (`lm.pt` wins if both exist) or Thinker LoRA adapters |
| `audio_proj.pt` | Required | Encoder-to-Thinker projection |
| `heads.pt` | Required | Control head, embeddings, fusion, and audio yield head |
| `duplex_config.json` | Required for LoRA | Frontend contract, hash, tool-call order (`fused_call_after_reply`), LoRA config |
| `bridge.pt`, `dots_core.pt` | Optional pair | Thinker-to-Talker bridge and fine-tuned Talker core |

- **Base models (9B native setup):** download `XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B` to
  `weights/MiMo-V2.6-Distill-Qwen-9B` and `dots-studio/dots.tts-soar` to
  `weights/dots.tts-soar` (matching `config/model.yaml` defaults), plus the Nemotron
  encoder above.
- **LoRA base override:** the server follows `init_from` in `duplex_config.json`; if that
  path does not exist on the serving machine, pass `--thinker-base pretrained` (uses
  `mimo_path`) or `--thinker-base /path/to/lm.pt`.
- **Talker donor:** pass `--talker-from /path/to/dir` to load `bridge.pt` and
  `dots_core.pt` from another checkpoint. Setting `talker_bridge: false` skips the bridge.
  `dots_tokenizer/` and `trainer_state.pt` are ignored.
- **Run settings:** keep `train_config.yaml` in or beside the checkpoint to auto-resolve
  `header_frames`, `talker_number_words`, and `speech_delay_frames` (otherwise
  `config/model.yaml` is used; `serving.yaml` and explicit CLI flags take precedence).
  With `talker_number_words` enabled, arithmetic signs (`+`, `×`, `÷`, `=`) between
  numbers stay symbolic in transcripts and are spoken as words.
- **Tool-call ordering:** when `fused_call_after_reply` is true in `duplex_config.json`,
  the Thinker writes tool calls after the reply text while the Talker speaks; otherwise it
  writes the call before the first spoken word.

Portable YAML presets in `config/` for earlier checkpoints (place weights at the preset's
relative `weights/` paths and pass `--config`):

| Preset | Use with |
| --- | --- |
| [`config/model.finetuned-talker.yaml`](config/model.finetuned-talker.yaml) | Legacy LoRA checkpoint with a `talker-v2-14000/` donor (`bridge.pt`, `dots_core.pt`) |
| [`config/model.text-talker.yaml`](config/model.text-talker.yaml) | Compatible Talker in `weights/paralinguistic-talker/` with text-only conditioning |
| [`config/model.paralinguistic.yaml`](config/model.paralinguistic.yaml) | Same Talker path with paralinguistic tags enabled |

## 4. Run the server

### Single-session and batched servers

Both servers share the same WebSocket protocol and decode defaults:

| Server | Command | Concurrency | Extras |
| --- | --- | --- | --- |
| Single-session | `bash scripts/start_server.sh` (`amphionlive1.server`) | 1 call at a time | Recording on by default (`runs/recordings/`) |
| Batched | `python -m amphionlive1.batched_server` | Multiple calls (`--max-sessions`) | 4-bit NF4 Talker, `/healthz` and `/status`, live `session.update`, recording off by default |

See [batched-engine.md](../docs/models/amphionlive1/batched-engine.md) for multi-session
architecture, draining (`SIGUSR2`), and hot-swap details.

### Start, check, and stop

Single-session launcher (from `model_serving/`):

```bash
CKPT=weights/amphionlive-9b bash scripts/start_server.sh                    # port 8765, GPU 0
CKPT=weights/amphionlive-9b PORT=8766 GPU=1 bash scripts/start_server.sh    # custom port / GPU
CKPT=weights/amphionlive-9b bash scripts/start_server.sh --start-pad-bias 0 # extra server flags
bash scripts/stop_server.sh                                                 # stop single-session server(s)
```

`start_server.sh` uses `python` on `PATH` (override with `PY=/path/to/env/bin/python`),
validates the checkpoint and `dots.tts`, starts `python -m amphionlive1.server` detached,
and logs to `runs/server_<host>_<port>.log`.

Batched server example:

```bash
CUDA_VISIBLE_DEVICES=0 python -m amphionlive1.batched_server \
  --checkpoint weights/amphionlive-9b --port 8765 --max-sessions 4 --max-slots 8192 \
  --talker-procs 1 --talker-mode thread
```

Operational notes:

- **Warm-up takes 5–15 minutes.** The Thinker loads and captures CUDA graphs while the
  Talker loads `dots.tts` and compiles its fast path so live replies do not stall. The
  server is ready when the log prints `listening on ws://127.0.0.1:PORT`.
- **Loopback bind by default (`127.0.0.1`).** Reach it from your laptop over an SSH tunnel
  ([5. The SSH tunnel](#5-the-ssh-tunnel)).
- **Session limits.** The single-session server refuses a second connection with
  `another session is running`; the batched server returns `server full` once
  `--max-sessions` are active. Restarting drops active sessions.

### Settings

The defaults are the AmphionLive-1.0 release settings, so a first deployment needs no
behavior flags. `--decode-preset auto` selects `v4.1` for checkpoints with a null-state
yield head (all AmphionLive-1.0 releases) and `v3` otherwise. Any explicit CLI flag
overrides the preset, and the startup log prints which preset filled which flags. Run
`python -m amphionlive1.server --help` or `python -m amphionlive1.batched_server --help`
for the complete option list, and see [tuning/README.md](tuning/README.md) for how presets
are tuned.

Expanded `v4.1` decode preset:

```bash
--yield-readout null --yield-threshold 0.005 --yield-window 3 \
  --min-user-speech-frames 3 --yield-speech-grace-frames 3 \
  --start-pad-bias -1.5 --bias-window 10 38
```

A client can override decode settings per session without restarting the server via
`session.start.decode`, for example:

```json
{"type": "session.start", "mode": "delegation", "decode": {"start_pad_bias": -1.0, "bias_window": [8, 20]}}
```

Supported per-session `decode` keys: `start_pad_bias`, `bias_window`, `yield_window`,
`yield_threshold`, `min_user_speech_frames`, `yield_speech_grace_frames`,
`force_reply_after`, `force_result_after`, `force_yield_after`, `replay_barge_in`, plus
`opening_pad_bias` (batched server) and `yield_readout` / `yield_null_logit_penalty`
(single-session server).

**Turn-taking and interruption**

| Flag | Default | What it does |
| --- | --- | --- |
| `--decode-preset` | `auto` | Picks `v4.1` (null-state yield head) or `v3`, or force a preset explicitly. |
| `--start-pad-bias`, `--bias-window` | `v4.1`: `-1.5`, `10 38` (`v3`: `-1.5`, `6 38`) | Lowers the stay-silent logit in the frame window after user speech ends until a reply starts (`0` disables). |
| `--opening-pad-bias` | off | Batched server only. Stronger start bias (e.g. `-3.5`) until the session's first reply. |
| `--force-reply-after` | `1.6` | Seconds of silence after ≥ 0.4 s of detected user speech (Silero VAD + energy floor) before forcing `<\|im_start\|>` (`0` disables). |
| `--force-result-after` | `1.5` | Seconds after a backend final result (`result done` / `result failed`) with the user quiet before forcing a reply (`0` disables). |
| `--yield-window`, `--yield-threshold` | `v4.1`: `3`, `0.005` (`v3`: `3`, `0.25`) | Stop speaking when combined yield probability over the last `W` frames, `1 - prod(1 - p)`, reaches the threshold. |
| `--yield-readout` | `auto` (`null` on V4.1+, else `real`) | State read by the yield head on text-writing frames: `null`, `real`, or `either` (`either` also sees typed barge-ins during writing). |
| `--min-user-speech-frames` | `v4.1`: `3` (`v3`: `0`) | Consecutive 80 ms user-speech blocks (one quiet block tolerated) required to confirm a barge-in; guards low thresholds against coughs and distractors. |
| `--yield-speech-grace-frames` | `v4.1`: `3` (`v3`: `0`) | Extra 80 ms frames that keep confirmed user speech valid within the same reply for a delayed yield score (`0` disables). |
| `--force-yield-after` | `0` (off) | Seconds of continuous user talk-over before forcing a barge-in even if yield scores stay low. |
| `--replay-barge-in` | on | Replays user audio spoken over an interrupted reply as listening slots (`--no-replay-barge-in` disables). |

**Speech and Talker**

| Flag | Default | What it does |
| --- | --- | --- |
| `--voice-ref`, `--voices-dir` | `voices/ts004-reference.wav`, `voices/` | Default speaker reference and directory of named voices. |
| `--talker` | `process` | Single-session only. Runs `dots.tts` in its own process (`process`) or inline in the frame loop (`inline`). |
| `--talker-llm-quantization` | `none` | Batched server only. `nf4` packs Talker attention/MLP weights in 4-bit NF4 (requires `bitsandbytes==0.49.2`, BF16 compute). |
| `--talker-run-ahead-ms` | `1000` | Allows process/batched Talkers to synthesize ahead of the Thinker clock when text is ready (`0` paces to the Thinker clock). |
| `--talker-trim-lead-ms` | `0` | Maximum leading quiet trimmed from each reply (`0` disables trimming). |
| `--talker-initial-silence-patches` | `1` | Internal silent preroll patches (`0`, `1`, or `2`) omitted from playback. |
| `--speech-delay-frames` | `0` | Extra Thinker frames before the first Talker patch (`0` starts on available text; `auto` reads checkpoint settings). |
| `--reply-overlap`, `--reply-gap-ms` | `queue`, `200` | `queue` finishes an active reply before starting the next after a gap; `cut` interrupts immediately. User barge-in always cuts. |
| `--eos-threshold` | `0.8` | Threshold for `dots.tts` to end reply speech. |
| `--dots-optimize` | on | Compiled `dots.tts` fast path required for real-time audio (`--no-dots-optimize` disables). |
| `--batched-dots`, `--batched-dit`, `--talker-cache-prefix` | off | Batched server throughput options for many concurrent replies. `--batched-dit` reserves ~1.07 GB per `--dit-rows` row (default 8) per Talker worker and trades strict per-row parity for throughput ([batched engine](../docs/models/amphionlive1/batched-engine.md)). |

**Prompts, tools, captions, and runtime**

| Flag | Default | What it does |
| --- | --- | --- |
| `--prompt-profile` | `auto` | Selects `training`, `reproduction`, `9b_reproduction`, or `9b_deployment` ([details](#training-prompts-and-benchmark-reproduction)). |
| `--prompt-language` | `en` | Default system prompt language (`en` or `zh`); clients can override via `session.start.prompt_language`. |
| `--memory-tool` / `--no-memory-tool` | auto | Enables saved notes and memory edits (`--memory-tool`) or removes the `memory` tool definition (`--no-memory-tool`). |
| `--hold-tool-while-speaking-ms` | `600` | Holds incoming backend tool notices until the user has been quiet for this duration (up to 6 s) so user speech is heard first (`0` disables). Supported on both servers. |
| `--user-asr` | off | Streams live user captions as `user.text` events on either server. |
| `--delegation-asr-socket` | off | Connects a local [Qwen ASR worker](#qwen-asr-for-spoken-delegation-text) (requires `--user-asr`; `--no-delegation-asr` disables). |
| `--no-greeting`, `--greetings-dir` | greetings on, `greetings/` | Disables connection greetings or points at custom greeting clips. |
| `--idle-pause` / `--no-idle-pause` | on | Pauses encoder and Thinker steps after 3 s of post-reply silence; wakes on speech via Silero VAD with up to 160 ms pre-roll. |
| `--max-slots` | `16384` | Thinker cache length per session (one slot per 80 ms frame plus prompt, text, and tool calls; ~20 min). |
| `--record-dir` | `runs/recordings` (single) / off (batched) | Output directory for session recordings (`--record-dir ''` disables; see [8. Recordings](#8-recordings-and-debugging)). |
| `--cpu-threads` | `4` | PyTorch CPU threads per process after loading (avoids exhausting container CPU quotas). |
| `--no-cuda-graph` | off | Runs the eager dynamic-cache Thinker (~41 ms/frame instead of ~16 ms) for debugging. |
| `--talker-from`, `--thinker-base` | off | Overrides Talker donor weights or LoRA base for [native checkpoints](#native-amphionlive-training-checkpoints). |

**Encoder priming.** Both servers default to `encoder_prime_frames: 76` (6.08 s of
synthetic silence fed to the frozen encoder once at startup; each session clones that
state so the first microphone frame enters on the normal clock). Set
`encoder_prime_frames: 0` in `config/model.yaml` for cold-start comparisons, and always
use an even frame count to preserve two-frame chunk alignment. When `--user-asr` runs
alongside priming, captions run a second cold streaming encoder pass with the same
weights, so measure capacity with captions enabled before sizing.

**Playback feedback.** Clients can opt into `"playback_feedback": true` on `session.start`
so the server tracks played audio via `audio.end` / `playback.drained` markers and lets
short final reply endings finish cleanly. See
[playback feedback](../docs/architecture/frontends.md#playback-feedback) for details.

### Voices and connection greetings

The default voice is `voices/ts004-reference.wav` (**Amphion Female** in the browser
client). Clients can also select any built-in named voice—`serena`, `vivian`, `sohee`,
`ono_anna`, or `ryan`—via `session.start.voice` or `/live voice`. To add a custom voice,
drop a 16 kHz mono WAV of 5–10 s of clean speech into `voices/` as `NAME_ref_16k.wav`. The
speaker encoder uses at most 10 s (for longer files, the same middle 62 patches / 9.92 s
on every run).

**Connection greetings (optional).** When a client sends `greeting: true` in
`session.start`, the server plays a short pre-rendered welcome clip in the active voice
while keeping the microphone live. Pre-rendered English and Chinese clips (15 lines each)
ship in `greetings/` and `greetings/zh/` for all six built-in voices. Pass `--no-greeting`
to disable greetings on the server. To generate clips for custom voices, run from
`model_serving/` with the serving environment active, then pass `--greetings-dir`:

```bash
python scripts/generate_greetings.py --dots-path weights/amphionlive-1.0-talker \
  --voices-dir voices --output-dir greetings --language en
```

A voice without matching clips connects immediately without error. Wire-level greeting and
browser-scene extensions are documented in
[frontends.md](../docs/architecture/frontends.md#the-frame-protocol).

### Speed

Frames must average under 80 ms to stay real time. Measured with the release defaults:

| Node | Frame loop p50 (while talking) | Talker step (per 160 ms patch) |
| --- | ---: | ---: |
| A800, AMD EPYC 7763 | 30 ms | 54 ms |
| A100, EPYC 7742 2.25 GHz (shared host) | ~60 ms | 55–90 ms |

Both the Thinker per-frame step (static KV cache with SDPA) and the encoder chunk step
replay from CUDA graphs, so remaining frame time is mostly Python and kernel launch
overhead.

## 5. The SSH tunnel

On your laptop, forward port `8765` to the GPU node and leave the terminal open (change
`-p 22` if your host uses another SSH port):

```bash
ssh -N -o ServerAliveInterval=15 -L 8765:127.0.0.1:8765 -p 22 user@gpu-host
```

The first `8765` is the local port your client connects to; the second is the server's
`PORT`. Verify the tunnel with the browser client (requires only Node.js on your laptop):

```bash
node harness/hosts/web/serve.mjs --model ws://127.0.0.1:8765
```

Open the printed URL, start a call, and ask a question. End the call before connecting a
second client to the single-session server.

## 6. Connect a client

All AmphionLive hosts use the `amphionlive-1` frontend in `harness/provider/amphionlive1`
and share one configuration file.

- **Browser client (no build required):** run
  `node harness/hosts/web/serve.mjs --model ws://127.0.0.1:8765` for voice Q&A or local
  delegation. See [web.md](../docs/get-started/hosts/web.md).
- **Coding hosts (Pi, Claude Code, Codex CLI, DSH):** install the plugin with
  [install.md](../docs/get-started/install.md) (published packages) or
  [from-source.md](../docs/get-started/from-source.md), then set `frontend` in
  `~/.config/amphionlive/config.json` (no API key required):

  ```json
  {"frontend": {"provider": "amphionlive-1", "websocketUrl": "ws://127.0.0.1:8765"}}
  ```

  To keep an alternate setup, put this JSON in another file and launch your host with
  `AMPHIONLIVE_CONFIG=/path/to/config.json`. To revert to the default voice login, remove
  the `frontend` field.

Verify and start talking in your host:

- Start voice with `/live` (`$live` in Codex CLI; **Ctrl+Shift+L** in Pi; pet or
  microphone button in DSH).
- Run `/live status` to verify the active frontend shows
  `amphionlive-1 (configured) ... duplex-websocket · ws://127.0.0.1:8765`.
- Switch voices with `/live voice <name>` (for example `/live voice ryan`) or save it with
  `/live config voice <name>`.
- Coding hosts always run in `delegation` mode using the agent's own configured model and
  account ([backend setup](../docs/get-started/install.md#configure-your-coding-agent)).
  Use the browser client for voice-only `qa` mode.
- To correct a misheard word mid-call, type in the host editor (sent as `input.text` with
  `role: "user"` and formatted as `[USER TEXT #n]`).
- Built-in echo cancellation and noise suppression normally allow laptop speakers; if the
  model replies to its own voice, switch to headphones or enable noise suppression.

See the per-host guides for full setup and command lists:
[Pi](../docs/get-started/hosts/pi.md) ·
[Claude Code](../docs/get-started/hosts/claude-code.md) ·
[Codex CLI](../docs/get-started/hosts/codex-cli.md) ·
[DSH](../docs/get-started/hosts/dsh.md) ·
[Browser](../docs/get-started/hosts/web.md) ·
[Voice frontends](../docs/user-guide/voice-frontends.md).

## 7. Optional features and evaluation

### Qwen ASR for spoken delegation text

Both native servers can pair with a local `Qwen3-ASR-0.6B` worker to transcribe the user's
complete spoken request for `delegate` tool calls. The Thinker still decides whether and
when to call `delegate`. When a matching transcript passes validation, the server places
it in `arguments.text` and tags the event with `delegate_text_source: "qwen_asr"` while
keeping the raw `text` field, native `user.text` captions, tool kind, and routing intact.
No extra weights are loaded unless you start the worker and pass its socket.

Run the worker in a separate Python environment on a CUDA GPU with spare memory (from
`model_serving/`, with `QWEN_ASR_DIR` pointing at a local
[Qwen/Qwen3-ASR-0.6B](https://huggingface.co/Qwen/Qwen3-ASR-0.6B) snapshot):

```bash
install -d -m 700 runs/delegation-asr
python -m venv runs/delegation-asr/venv
runs/delegation-asr/venv/bin/python -m pip install torch==2.8.0 transformers==4.57.6 qwen-asr==0.0.6 \
  numpy==2.2.6 faster-whisper==1.2.1 ctranslate2==4.9.2 onnxruntime==1.23.2
runs/delegation-asr/venv/bin/python scripts/delegation_asr_server.py \
  --model-dir "$QWEN_ASR_DIR" --socket "$PWD/runs/delegation-asr/worker.sock" --device cuda:0
```

Once the worker prints `ready`, pass `--user-asr` and `--delegation-asr-socket` to either
native server in the main serving environment:

```bash
python -m amphionlive1.batched_server --checkpoint "$CKPT" \
  --user-asr --delegation-asr-socket "$PWD/runs/delegation-asr/worker.sock"
```

How substitution works:

- The worker receives only local PCM and sample offsets over the private Unix socket,
  using Silero VAD (`faster-whisper`) and Qwen ASR (up to 16 s buffered per eligible call,
  14 s max speech span, 6 in-flight requests).
- Substitution applies only to spoken tasks with an unconsumed transcript ≤ 5 s old that
  passes script, length, repetition, and attachment-reference checks. Typed input,
  pasted text, images, control calls, and other tools keep their original arguments.
- If the worker is busy, late, unavailable, or ambiguous, the server forwards the model's
  text immediately without reissuing. Server recordings keep the original model event.
- **Benchmarks and MLX:** MLX and offline decoders never use this worker. For benchmarks,
  omit the socket, pass `--no-delegation-asr`, use `--prompt-profile reproduction` or
  `9b_reproduction`, or send `"delegation_asr": false` / `"benchmark": true` in
  `session.start`.

### Training prompts and benchmark reproduction

With `--prompt-profile auto`, both native servers choose a prompt profile from the Thinker
architecture and verified frontend contract (see also
[config/README.md](config/README.md)). Pass `--prompt-profile <name>` to override:

| Profile | Selection and prompt source |
| --- | --- |
| `training` | Default for released 0.6B, 1.7B, and 4B. Uses [training fields](config/prompts/reproduction.json) and original schemas, including `delegate(text, kind)`. |
| `reproduction` | Same prompt fields with the shorter serving `delegate` schema and memory off by default. |
| `9b_reproduction` | Default for released 9B. Uses the [archived benchmark delegation template](https://github.com/AmphionTeam/AmphionLive/blob/ddce3b70938289f53f5b07f434b7c7bac85ba6ea/model_serving/config/serving_delegation_prompts_v5_1.json) over shared Q&A and frontend-only prompts. |
| `9b_deployment` | [9B deployment prompts](config/prompts/9b_deployment.json) in English and Chinese (`9b_override` is an accepted alias). |

Key prompt and tool rules:

- Across all four sizes, the server tags generated `delegate` calls with
  `delegate_mode: steer`. The [V5.1 contract](config/frontend_contract_v5_1.json) defines
  `kind` as `task`, `interrupt`, or `cancel`; the server keeps it for diagnostics and the
  frontend routes by steer by default.
- In `training` and both 9B profiles, ordinary delegation lists `delegate(text, kind)`,
  `memory`, and any session tools. By default `memory` appears only to match training
  format: the server discards incoming saved notes, silently consumes generated `memory`
  calls, and reports `memory_enabled: false` in `session.ready`. Pass `--memory-tool` to
  enable saved notes and client edits, or `--no-memory-tool` to omit the `memory`
  definition entirely. Plain Q&A exposes no tools.
- Send `show_prompt: true` in `session.start` to inspect the rendered system prompt and
  tool list in `session.ready`. Explicit session instructions (`base_prompt: false`) and
  prompt overrides take precedence.

To reproduce published benchmarks, use the archived checkpoint, tool schemas, decode
settings, timing harness, and scoring protocol with
[Qwen delegation ASR](#qwen-asr-for-spoken-delegation-text) disabled:

| Benchmark condition | System prompt and tools |
| --- | --- |
| Standalone VoiceBench, OpenAudioBench, archived FDB v1.5 | English Q&A with empty tool block and the literal `qa_system_prompt` below. |
| FDB v1.0 timing | English Q&A with empty tool block: `"You are AmphionLive, a full-duplex voice agent developed by Amphion Team. You talk with the user by voice and answer their questions directly."` |
| FDB v3 | English entry in [archived delegation prompts](https://github.com/AmphionTeam/AmphionLive/blob/ddce3b70938289f53f5b07f434b7c7bac85ba6ea/model_serving/config/serving_delegation_prompts_v5_1.json) with the 12 benchmark tool schemas plus `delegate`. |
| VoiceBench / OpenAudioBench with delegation | Same archived English delegation prompt, a blank line, and `"Use the delegate tool to consult the backend for every user question, then give the user your answer."` Tool block contains `delegate`. |
| τ-Voice | Archived policy and tools for the domain and condition under test. |

Literal standalone Q&A prompt (SHA-256
`66cab32dc55d5415130e79feea0b386829a63186e0118556ed51851854585be4`; JSON pair with empty
tool list: `5aab2a115c148ade6c4aa1521bfe2cf67270513c1f098bc616edc65b4e2e2f28`; archived
delegate-enabled Q&A text:
`a65b5bfac19c2dc80685ead9c3e639a070ceeb367b1d98a0206d69bbe174550b`):

```text
You are a helpful voice assistant. You talk with the user by voice and answer their questions directly.
```

Start `batched_server` with `--allow-prompt-overrides` to pass this text as `qa_system` in
a Q&A `session.start` (`prompt_language: "en"` with default tool flags).

## 8. Recordings and debugging

- **Single-session server:** records every call to
  `runs/recordings/<YYYYmmdd-HHMMSS>_<mode>/` by default (`--record-dir ''` disables).
- **Batched server:** recording is off by default. Pass a writable directory with
  `--record-dir PATH` (and optionally `--record-stereo`). Once enabled, recording is
  mandatory: if storage is unavailable or free space drops below `--record-min-free-gb`
  (default 100 GB), new calls are rejected with `recording_unavailable`.

| File | Contents |
| --- | --- |
| `user_16k.wav` | Microphone audio as received by the server |
| `assistant_48k.wav` | Synthesized assistant speech |
| `stereo_48k.wav` | User on left channel, assistant on right (optional on batched server) |
| `events.jsonl` | Timestamped events: replies, yields, tool calls, text inputs, stats |
| `frames.jsonl` | Per-80 ms frame trace: selected token, pad margin, runner-up, yield probability |
| `meta.json` | Mode, voice, checkpoint, and decode settings |

Inspect a completed session directory (note these files can hold spoken audio, typed
text, and tool results):

```bash
session=/path/to/recorded-session
cat "$session/meta.json"
tail -n 10 "$session/events.jsonl"
tail -n 5 "$session/frames.jsonl"
```

## 9. Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `setup_env.sh`: `CondaToSNonInteractiveError` | Use the current `scripts/setup_env.sh` (installs from `conda-forge`) or accept conda's default-channel terms of service. |
| `setup_env.sh`: pip retries an unreachable host | Your node's pip config names an unreachable index; run `PIP_CONFIG_FILE=/dev/null bash scripts/setup_env.sh` or set `PIP_INDEX_URL=...`. |
| `check_env.py`: transformers without Qwen3.5 | Reinstall with `pip install -r requirements.txt -c constraints.txt` (`transformers==5.14.1`). |
| `check_env.py`: CUDA GPU fails | Check `nvidia-smi` and visible devices, then run `python -c "import torch; print(torch.version.cuda, torch.cuda.get_device_name(0))"` in `./.env`. Update the NVIDIA driver if initialization reports an insufficient driver. |
| `dots.tts source not found` | Run `scripts/setup_env.sh`, or clone `rednote-hilab/dots.tts` at `b65ca71` and set `AMPHIONLIVE_DOTS_SRC=<clone>/src`. |
| `missing checkpoint files` | Point `CKPT` / `--checkpoint` at the directory holding the weights; do not mix [Hub snapshots](#the-checkpoint) with [native `.pt` checkpoints](#native-amphionlive-training-checkpoints). |
| Out of GPU memory while loading or speaking | Check free VRAM and use the matching setup in [Choose settings for your GPU](#choose-settings-for-your-gpu) (smaller model, `--talker-llm-quantization nf4`, or fewer `--max-sessions`). |
| Connection refused or server not ready in time | Verify the SSH tunnel is running and check the server log (`runs/server_<host>_<port>.log`); cold start takes 5–15 min. |
| `another session is running` or `server full` | Close the other client, start a second server on another port/GPU, or use `batched_server` with higher `--max-sessions`. |
| Server closed the connection mid-call | Check the server log for a crash, out-of-memory error, or restart. |
| Host uses ChatGPT voice instead of AmphionLive-1.0 | Check `~/.config/amphionlive/config.json` and run `/live status` (must show `amphionlive-1`). Restart the voice call (`/live` off and on) after editing config. |
| `/live mode qa` stays in delegation mode | Coding hosts always delegate; use the [browser client](../docs/get-started/hosts/web.md#run-it) for voice-only Q&A. |
| Choppy or delayed speech | Check `input_lag_ms` in stats and server logs; above ~300 ms the host CPU is falling behind. Keep `--talker process` (or `--talker-mode thread`) and `--cpu-threads 4`, or move to a faster CPU. |
| `[talker] reply N: ... slow steps` (multi-second) | `dots.tts` recompiled during a reply. Restart with `TORCH_LOGS=recompiles` to see which guard triggered. |
| Coding agent fails with `unsupported_country_region_territory` | Your coding agent's model is blocked in this region; switch the agent's model/provider ([backend setup](../docs/get-started/install.md#configure-your-coding-agent)). |
| Model answers itself / repeats its last line | Speaker audio is leaking into the microphone; use headphones or turn on system noise suppression. |
| Unexpected `[paste #1]` in delegations | Text typed in the host editor is sent to the voice model while voice is on; toggle with `/live text off`. |

## 10. Code map

| Path | Role |
| --- | --- |
| `amphionlive1/server.py` | Single-session WebSocket server, voices, per-session decode overrides, stats, `SessionRecorder` |
| `amphionlive1/batched_server.py` | Multi-session WebSocket server, `/healthz`, `/status`, `session.update`, draining, hot-swap |
| `amphionlive1/engine.py`, `batched_engine.py` | 80 ms frame loops, yield window, start bias, barge-in replay, tool calls, `GraphedThinker` / `BatchedThinker` |
| `amphionlive1/live_encoder.py`, `encoder.py` | Streaming Nemotron encoder, cache-aware chunks, CUDA graphs |
| `amphionlive1/talker.py`, `batched_dots.py`, `batched_dit.py` | `dots.tts` streaming Talker (`DotsTurn`, `ProcessTalker`, `TalkerPool`), batched inference and warm-ups |
| `amphionlive1/checkpoint.py`, `model.py`, `run_settings.py` | Checkpoint validation, model loading, LoRA merging, Talker selection, run settings |
| `amphionlive1/layout.py`, `decode_presets.py` | [Prompt profiles](config/README.md), frontend contract validation, decode presets |
| `amphionlive1/greeting.py`, `recording.py`, `delegation_asr.py` | Connection greetings, batched recording health/storage, optional Qwen ASR worker client |
| `config/` | `model.yaml`, legacy YAML presets, frontend contracts, and prompt templates |
| `scripts/` | `setup_env.sh`, `check_env.py`, `start_server.sh`, `stop_server.sh`, `generate_greetings.py`, `delegation_asr_server.py` |
| `tuning/` | Decode preset tuning scripts and methodology ([tuning/README.md](tuning/README.md)) |
| `voice_control/` | Separate server for macOS Desktop VoiceControl ([voice_control/README.md](voice_control/README.md)) |

### WebSocket protocol

JSON text frames carry control messages; binary frames carry audio. The microphone stream
is the model's clock—a frame steps only when its 80 ms of audio arrives—so clients send
silence while muted.

| Direction | Message | Key fields |
| --- | --- | --- |
| client → server | `session.start` (first) | `mode` (`"qa"` or `"delegation"`), `voice`, optional `prompt_language`, `memories`, `decode`, `voice_sample` (base64 16 kHz PCM16, 1.5–12 s), `greeting`, `playback_feedback` |
| server → client | `session.ready` | `mode`, `prompt_language`, `input_sample_rate` (`16000`), `output_sample_rate` (`48000`), `frame_ms` (`80`), `voice`, `decode`; or `error` |
| client → server | binary | Microphone PCM16 LE mono 16 kHz (any packet size) |
| client → server | `input.text` | `role` (`"user"` typed text or `"tool"` backend notices), `text`, optional `respond: true`, `agent_event` |
| client → server | `session.update` | Batched server only: updates `session_tools` (with `without_tools`) and/or `voice` (`"default"` or named voice) or `voice_sample` mid-call; single-session returns `session_update_unsupported` |
| server → client | `session.updated` | Confirms `session_tools` or `voice` change at `frame` |
| server → client | binary | Assistant speech, PCM16 LE mono 48 kHz (one 160 ms patch per message) |
| server → client | `user.text` | With `--user-asr`: streaming `delta` captions followed by `final: true` and full `text` |
| server → client | `reply.started`, `reply.text`, `reply.done` | Reply lifecycle, text `delta`, `reason`, and final `text` |
| server → client | `yield` | User barge-in stopped the Talker; drop queued playback audio |
| server → client | `tool_call` | `name`, `arguments`, raw `text`, `delegate_mode: "steer"`, optional `delegate_text_source: "qwen_asr"` |
| server → client | `stats` | `frame`, `backlog_frames`, `input_lag_ms`, `frame_ms_p50`, `frame_ms_max` (every 2 s) |
| client → server | `session.end` | Cleanly closes the session |

When `session.ready` advertises `agent_event_queue: true`, tool updates can include
`agent_event: {"call_id": "...", "kind": "progress" | "result"}` so a final result
supersedes unread progress for that call and is accepted once per session. See
[frontends.md](../docs/architecture/frontends.md#the-frame-protocol) for greeting,
playback-feedback, and gateway extensions.

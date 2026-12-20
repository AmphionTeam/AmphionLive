# AmphionLive-1.0 model server

Serve the AmphionLive-1.0 full-duplex speech model on an NVIDIA GPU and talk to it live from
the browser client, Pi, Claude Code, Codex CLI, or DSH.

The server runs on a Linux GPU node and steps microphone audio in 80 ms frames: streaming
Nemotron encoder → Thinker LLM → streaming `dots.tts` Talker. It listens while speaking,
yields on barge-in, and in delegation mode hands tasks to your coding agent. Your laptop
needs no GPU and connects over an SSH tunnel.

> For macOS desktop voice control (`AmphionLive-VoiceControl-9B`, no Talker), see
> [voice_control/README.md](voice_control/README.md). For offline Apple Silicon inference,
> see [mac/README.md](../mac/README.md).

This directory contains inference code only (weights, `./.env`, `third_party/`, and `runs/`
are not committed; client plugins live in `harness/`). Architecture and training details are
in the [technical report](https://arxiv.org/html/2612.13684v1#S2).

```text
 laptop (macOS / Linux)                             GPU node
 ┌────────────────────────────────────┐  ssh -L     ┌────────────────────────────────────────┐
 │ AmphionLive client (amphionlive-1) │ ── 8765 ──▶ │ amphionlive1.server / batched_server   │
 │  mic (16 kHz PCM16) ───────────────┼── binary ──▶│  Nemotron encoder (streaming, graphed) │
 │  speaker (48 kHz PCM16) ◀──────────┼◀─ binary ───│  Thinker, 1 step / 80 ms (graphed)     │
 │  reply / yield / tool_call ◀───────┼◀─ JSON ─────│  dots.tts Talker, 160 ms patches       │
 │  agent notices, typed text ────────┼── JSON ────▶│  optional session recording            │
 └────────────────────────────────────┘             └────────────────────────────────────────┘
```

Contents: [Quick start](#quick-start) · [1. GPU sizing](#1-gpu-requirements-and-sizing) ·
[2. Environment](#2-python-environment) · [3. Models](#3-models-and-checkpoints) ·
[4. Server](#4-run-the-server) · [5. Tunnel](#5-the-ssh-tunnel) ·
[6. Client](#6-connect-a-client) · [7. Optional features](#7-optional-features-and-evaluation) ·
[Prerecorded audio](#evaluate-prerecorded-audio) ·
[8. Recordings](#8-recordings-and-debugging) · [9. Troubleshooting](#9-troubleshooting) ·
[10. Code map](#10-code-map)

Deep dives: [batched engine](../docs/models/amphionlive1/batched-engine.md) ·
[SGLang-Omni](../docs/models/amphionlive1/sglang-omni.md) ·
[long sessions](../docs/models/amphionlive1/long-session.md) ·
[conversation runtime](../docs/models/amphionlive1/conversation-runtime.md)

## Quick start

Launches a single-session **AmphionLive-1.0-9B** BF16 server (requires ≥ 32 GiB free VRAM;
for 16–28 GiB GPUs, pick a smaller checkpoint or quantization under
[Choose settings for your GPU](#choose-settings-for-your-gpu) first).

1. On the GPU node, clone the repo and download a merged checkpoint plus the shared encoder
   and Talker (install `huggingface_hub[cli]` if `hf` is missing):

   ```bash
   git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive/model_serving
   hf download AmphionLive/AmphionLive-1.0-9B --local-dir weights/amphionlive-9b
   hf download nvidia/nemotron-3.5-asr-streaming-0.6b nemotron-3.5-asr-streaming-0.6b.nemo \
     --local-dir weights/nemotron-3.5-asr-streaming-0.6b
   hf download AmphionLive/AmphionLive-1.0-Talker --local-dir weights/amphionlive-1.0-talker
   ```

2. Point [`config/model.yaml`](config/model.yaml) at the shared Talker and disable the
   Thinker-to-Talker bridge:

   ```yaml
   encoder_path: weights/nemotron-3.5-asr-streaming-0.6b/nemotron-3.5-asr-streaming-0.6b.nemo
   dots_path: weights/amphionlive-1.0-talker
   talker_bridge: false
   ```

3. Build the Python environment once (10–20 min) and start the server:

   ```bash
   export CKPT=weights/amphionlive-9b
   bash scripts/setup_env.sh                       # creates ./.env and runs scripts/check_env.py
   conda activate ./.env
   bash scripts/start_server.sh
   tail -f runs/server_$(hostname)_8765.log        # ready at "listening on ws://127.0.0.1:8765" (5-15 min)
   ```

4. On your laptop, open an [SSH tunnel](#5-the-ssh-tunnel) and start the
   [browser client](../docs/get-started/hosts/web.md#run-it) in a second terminal:

   ```bash
   ssh -N -L 8765:127.0.0.1:8765 user@gpu-host
   # In a second terminal on your laptop:
   cd AmphionLive && node harness/hosts/web/serve.mjs --model ws://127.0.0.1:8765
   ```

Open the printed URL for a live Q&A call. To connect Pi, Claude Code, Codex CLI, or DSH
instead, see [6. Connect a client](#6-connect-a-client) (end the browser call first on the
single-session server).

## 1. GPU requirements and sizing

- **Hardware:** Linux with one BF16-capable NVIDIA GPU visible to PyTorch, ≥ 4 fast CPU
  cores (the 80 ms loop is Python/launch bound), ~15 GB disk for `./.env`, and ~26 GB for
  9B + encoder + Talker.
- **Software:** `git`, conda (Miniconda is enough), and SSH access. No system CUDA toolkit
  is needed (`torch` ships `cu128`).

### Choose settings for your GPU

Check free VRAM with `nvidia-smi --query-gpu=index,name,memory.free --format=csv`
(1 GiB = 1,024 MiB). Measured peaks are cold start through one streamed reply on an 80 GB
A100 ([measurement details](https://huggingface.co/AmphionLive/AmphionLive-1.0-Talker/blob/9b3d91e0f596f7812e2c07421f0244efaf21330e/README.md#deployment-memory-by-checkpoint);
see also the [model table](../README.md#models)).

| Free VRAM | Recommended starting point (1 call) | Measured peak |
| --- | --- | ---: |
| 8–12 GiB | Use a remote GPU server or [Apple Silicon Mac](../mac/README.md) | — |
| 16 GiB | 1.7B + 4-bit NF4 Talker (`batched_server`) | 13.3 GiB |
| 20 GiB | 4B + 4-bit NF4 Talker (`batched_server`) | 18.0 GiB |
| 24 GiB | [9B FP8 Thinker](https://huggingface.co/AmphionLive/AmphionLive-1.0-9B-FP8) on SGLang-Omni, or 4B BF16 native | 22.83 GiB / 19.9 GiB |
| 28 GiB | 9B + 4-bit NF4 Talker (idle GPU), or 4B BF16 for headroom | 26.5 GiB / 19.9 GiB |
| 32 GiB+ | 9B BF16; for multiple callers, raise `--max-sessions` and measure | 28.4 GiB |

Single-call low-VRAM launch on `batched_server` (append `--talker-llm-quantization nf4`
after installing `bitsandbytes==0.49.2` to pack Talker attention/MLP weights in 4-bit NF4
with BF16 compute):

```bash
python -m amphionlive1.batched_server --checkpoint /path/to/checkpoint \
  --max-sessions 1 --max-slots 8192 --talker-procs 1 --talker-mode thread \
  --batched-dots --batched-dit --dit-rows 1 --dit-patches 64 --no-user-asr
```

For **9B FP8 on 24 GiB**, download the prequantized FP8 Thinker and set `quantization: fp8`
with `max_sessions: 1` in [SGLang-Omni](../docs/models/amphionlive1/sglang-omni.md)
(measured at 22.83 GiB peak on A100 Marlin weight-only FP8; physical 24 GiB cards and
native FP8 kernels need separate verification, and the AmphionLive SGLang-Omni branch
currently requires repository access).

## 2. Python environment

`scripts/setup_env.sh` creates a Python 3.12 conda env at `./.env` (pass a path as `$1` to
change it, or set `CONDA=/path/to/conda`) and runs `scripts/check_env.py`:

```bash
CKPT=weights/amphionlive-9b bash scripts/setup_env.sh
```

It pins `torch==2.10.0` + `torchaudio==2.10.0` (`cu128`), `transformers==5.14.1` (for
MiMo-V2.6 / Qwen3.5) and `numpy==1.26.4` via `requirements.txt`/`constraints.txt`, NeMo
(`NVIDIA-NeMo/Speech@097dfe9e2f` with `--no-deps` + `requirements-nemo.txt`), and
`dots.tts` (`rednote-hilab/dots.tts@b65ca71` cloned to `third_party/dots.tts` and imported
from source to avoid its `numpy>=2` pin). Re-check anytime:

```bash
python scripts/check_env.py --checkpoint /path/to/checkpoint   # ends with "all good"
```

## 3. Models and checkpoints

### The checkpoint

Pick a [merged BF16 release](../README.md#models): `AmphionLive-1.0-9B`, `4B`, `1.7B`, or
`0.6B`. All four share `nvidia/nemotron-3.5-asr-streaming-0.6b` and
`AmphionLive/AmphionLive-1.0-Talker` (see [Quick start](#quick-start) for download commands
and `config/model.yaml`).

Pass the checkpoint directory via `--checkpoint` or `CKPT`. A merged release bundles its own
Thinker and tokenizer (`mimo_path` is ignored); keep `config.json`, tokenizer files,
`model.safetensors` (or sharded index + shards), `audio_proj.safetensors`,
`heads.safetensors`, and `duplex_config.json` together. Restart the server to switch Hub
checkpoints.

<details>
<summary><b>LoRA adapters and native training checkpoints (.pt)</b></summary>

- **Hugging Face LoRA adapters** (`lora.safetensors`, `audio_proj.safetensors`,
  `heads.safetensors`): pass the folder to `--checkpoint` and set `mimo_path` in
  `config/model.yaml` to the matching local backbone (`XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B`
  or `Qwen/Qwen3-{4B,1.7B,0.6B}`). Adapters merge at startup (rank 64, alpha 32 unless
  `duplex_config.json` overrides them). For dense Qwen3 offline runs, set
  `mimo_template_tokenizer` to a local MiMo tokenizer directory. Both Hub formats default to
  the [V5.1 contract](config/frontend_contract_v5_1.json).
- **Native `.pt` training directories:** require `lm.pt` or `lora.pt` (`lm.pt` wins if both
  exist), `audio_proj.pt`, `heads.pt`, and `duplex_config.json` (for LoRA), with optional
  `bridge.pt` + `dots_core.pt`. Set `mimo_path` even for `lm.pt` (9B defaults:
  `weights/MiMo-V2.6-Distill-Qwen-9B` and `weights/dots.tts-soar`). Use
  `--thinker-base pretrained|/path/to/lm.pt` if `init_from` is absent on this machine, and
  `--talker-from /path/to/dir` to load a Talker donor. Keep `train_config.yaml` beside the
  checkpoint to auto-resolve `header_frames`, `talker_number_words`, and
  `speech_delay_frames`.
- **Legacy YAML presets (`--config`):**
  [`config/model.finetuned-talker.yaml`](config/model.finetuned-talker.yaml) (LoRA +
  `talker-v2-14000/` donor), [`config/model.text-talker.yaml`](config/model.text-talker.yaml)
  (text-only Talker in `weights/paralinguistic-talker/`), and
  [`config/model.paralinguistic.yaml`](config/model.paralinguistic.yaml) (same with
  paralinguistic tags).

</details>

## 4. Run the server

| Server | Command | Concurrency | Key differences |
| --- | --- | --- | --- |
| Single-session | `bash scripts/start_server.sh` (`amphionlive1.server`) | 1 call | Records by default (`runs/recordings/`) |
| Batched | `python -m amphionlive1.batched_server` | Multi-call (`--max-sessions`) | NF4 Talker, `/healthz`, `/status`, `session.update`, draining (`SIGUSR2`), recording off by default ([details](../docs/models/amphionlive1/batched-engine.md)) |

Single-session and batched launch examples (from `model_serving/`):

```bash
# Single-session (default port 8765, GPU 0; logs to runs/server_<host>_<port>.log)
CKPT=weights/amphionlive-9b bash scripts/start_server.sh
CKPT=weights/amphionlive-9b PORT=8766 GPU=1 bash scripts/start_server.sh --start-pad-bias 0
bash scripts/stop_server.sh

# Batched multi-session
CUDA_VISIBLE_DEVICES=0 python -m amphionlive1.batched_server \
  --checkpoint weights/amphionlive-9b --port 8765 --max-sessions 4 --max-slots 8192 \
  --talker-procs 1 --talker-mode thread
```

- **Cold warm-up takes 5–15 min** (CUDA graph capture + `dots.tts` compile); wait for
  `listening on ws://127.0.0.1:PORT`. Measured p50 frame loop while speaking is ~30 ms on
  A800 (EPYC 7763) and ~60 ms on shared A100 (EPYC 7742)—must average < 80 ms for real time.
- **Loopback bind (`127.0.0.1`):** reach from your laptop over SSH. Single-session refuses a
  second caller (`another session is running`); batched returns `server full`.

### Settings

Defaults match the AmphionLive-1.0 release (`--decode-preset auto` selects `v4.1` for all
released checkpoints: `--yield-readout null --yield-threshold 0.005 --yield-window 3
--min-user-speech-frames 3 --yield-speech-grace-frames 3 --start-pad-bias -1.5
--bias-window 10 38`). Explicit CLI flags override presets, and clients can override decode
keys per session via `session.start.decode`. Run `--help` for the full list, or see
[tuning/README.md](tuning/README.md) and
[batched-engine.md](../docs/models/amphionlive1/batched-engine.md).

| Flag | Default | What it does |
| --- | --- | --- |
| `--decode-preset` | `auto` | Selects `v4.1` (null-state yield head) or `v3`, or forces a preset. |
| `--start-pad-bias`, `--bias-window` | `-1.5`, `10 38` (`v4.1`) | Lowers stay-silent logit after user speech ends (`0` disables; batched adds `--opening-pad-bias`). |
| `--force-reply-after` / `--force-result-after` | `1.6` / `1.5` | Seconds of silence after user speech (≥ 0.4 s) or a backend final result before forcing a reply (`0` disables). |
| `--yield-window`, `--yield-threshold` | `3`, `0.005` (`v4.1`) | Stops speech when combined yield probability `1 - prod(1 - p)` over `W` frames hits threshold. |
| `--min-user-speech-frames` | `3` (`v4.1`) | Consecutive 80 ms user-speech blocks required to confirm barge-in (with `--yield-speech-grace-frames 3`). |
| `--replay-barge-in` | on | Replays user audio spoken over an interrupted reply (`--no-replay-barge-in` disables). |
| `--voice-ref`, `--voices-dir` | `voices/ts004-reference.wav`, `voices/` | Default voice reference and named voices directory. |
| `--talker-llm-quantization` | `none` | Batched only: `nf4` packs Talker attention/MLP weights in 4-bit NF4 (`bitsandbytes==0.49.2`). |
| `--reply-overlap`, `--reply-gap-ms` | `queue`, `200` | `queue` finishes the active reply before starting the next; `cut` interrupts immediately. |
| `--prompt-profile`, `--prompt-language` | `auto`, `en` | Selects [prompt profile](#training-prompts-and-benchmark-reproduction) and default language (`en` / `zh`). |
| `--memory-tool` / `--no-memory-tool` | auto | Enables saved notes/edits (`--memory-tool`) or omits the `memory` definition (`--no-memory-tool`). |
| `--hold-tool-while-speaking-ms` | `600` | Holds incoming tool notices until the user is quiet for this duration, up to 6 s (`0` disables; both servers). |
| `--user-asr` | off | Streams live user captions as `user.text` (runs a second cold encoder pass under default priming). |
| `--delegation-asr-socket` | off | Connects a local [Qwen ASR worker](#qwen-asr-for-spoken-delegation-text) (requires `--user-asr`). |
| `--no-greeting`, `--greetings-dir` | greetings on, `greetings/` | Disables connection greetings or points at custom clips. |
| `--idle-pause` / `--no-idle-pause` | on | Pauses encoder/Thinker after 3 s of post-reply silence; wakes on Silero VAD. |
| `--max-slots` | `16384` | Thinker cache slots per session (~20 min). |
| `--record-dir` | `runs/recordings` / off | Output folder for recordings (`--record-dir ''` disables on single-session). |

Both servers prime the frozen encoder with `encoder_prime_frames: 76` (6.08 s silence) once
at startup (`0` disables for cold-start tests; keep even). Clients may opt into
`playback_feedback: true` on `session.start` ([details](../docs/architecture/frontends.md#playback-feedback)).

### Voices and connection greetings

The default voice is `voices/ts004-reference.wav` (**Amphion Female**). Built-in named
voices are `serena`, `vivian`, `sohee`, `ono_anna`, and `ryan` (selected via
`session.start.voice` or `/live voice`). Add custom voices by placing a 5–10 s 16 kHz mono
WAV in `voices/` as `NAME_ref_16k.wav` (longer clips use the middle 9.92 s).

**Connection greetings (optional).** If a client requests `greeting: true` in
`session.start`, the server plays a pre-rendered clip in the active voice while keeping the
mic live (15 English and 15 Chinese clips ship in `greetings/` and `greetings/zh/` for all
six built-in voices). Disable with `--no-greeting`. Voices without clips connect immediately
without error; generate clips for custom voices with:

```bash
python scripts/generate_greetings.py --dots-path weights/amphionlive-1.0-talker \
  --voices-dir voices --output-dir greetings --language en
```

Wire-level greeting fields live in
[frontends.md](../docs/architecture/frontends.md#the-frame-protocol).

## 5. The SSH tunnel

On your laptop, keep a loopback tunnel open to the GPU node (adjust `-p` if needed):

```bash
ssh -N -o ServerAliveInterval=15 -L 8765:127.0.0.1:8765 -p 22 user@gpu-host
```

The first port is local; the second matches the server's `PORT`. Verify with the
[browser client](../docs/get-started/hosts/web.md#run-it) (`node harness/hosts/web/serve.mjs
--model ws://127.0.0.1:8765`).

## 6. Connect a client

All hosts use the `amphionlive-1` frontend (`harness/provider/amphionlive1`) and share
`~/.config/amphionlive/config.json`:

- **Browser client (no build):** `node harness/hosts/web/serve.mjs --model ws://127.0.0.1:8765`
  for Q&A or local delegation ([web.md](../docs/get-started/hosts/web.md)).
- **Coding hosts (Pi, Claude Code, Codex CLI, DSH):** install per
  [install.md](../docs/get-started/install.md) or
  [from-source.md](../docs/get-started/from-source.md), then configure (no API key needed):

  ```json
  {"frontend": {"provider": "amphionlive-1", "websocketUrl": "ws://127.0.0.1:8765"}}
  ```

  Use `AMPHIONLIVE_CONFIG=/path/to/config.json` for an alternate file; remove `frontend` to
  revert to the default voice login.

Quick checks after starting voice (`/live`, `$live` in Codex CLI, **Ctrl+Shift+L** in Pi,
pet/mic in DSH):

- `/live status` should show `amphionlive-1 (configured) ... duplex-websocket · ws://127.0.0.1:8765`.
- `/live voice <name>` switches voices for the session (`/live config voice <name>` saves it).
- Coding hosts always run `delegation` using your agent's configured model/account
  ([backend setup](../docs/get-started/install.md#configure-your-coding-agent)); use the
  browser client for voice-only `qa`.
- Typed editor input sends `[USER TEXT #n]` to correct misheard words mid-call. Use
  headphones if speaker output loops back into the mic.

Guides: [Pi](../docs/get-started/hosts/pi.md) ·
[Claude Code](../docs/get-started/hosts/claude-code.md) ·
[Codex CLI](../docs/get-started/hosts/codex-cli.md) ·
[DSH](../docs/get-started/hosts/dsh.md) ·
[Browser](../docs/get-started/hosts/web.md) ·
[Voice frontends](../docs/user-guide/voice-frontends.md)

## 7. Optional features and evaluation

### Qwen ASR for spoken delegation text

Both native servers can pair with a local `Qwen3-ASR-0.6B` worker to place a clean
transcript of the user's spoken request into `delegate.arguments.text` (tagged
`delegate_text_source: "qwen_asr"`). The Thinker still decides whether and when to delegate;
raw `text`, `user.text` captions, and routing stay intact, and no extra weights load unless
you pass `--delegation-asr-socket`.

Start the worker in a separate venv on a CUDA GPU with spare memory (`QWEN_ASR_DIR` pointing
to a local [Qwen/Qwen3-ASR-0.6B](https://huggingface.co/Qwen/Qwen3-ASR-0.6B) snapshot), then
pass `--user-asr --delegation-asr-socket` to the server:

```bash
install -d -m 700 runs/delegation-asr
python -m venv runs/delegation-asr/venv
runs/delegation-asr/venv/bin/python -m pip install torch==2.8.0 transformers==4.57.6 qwen-asr==0.0.6 \
  numpy==2.2.6 faster-whisper==1.2.1 ctranslate2==4.9.2 onnxruntime==1.23.2
runs/delegation-asr/venv/bin/python scripts/delegation_asr_server.py \
  --model-dir "$QWEN_ASR_DIR" --socket "$PWD/runs/delegation-asr/worker.sock" --device cuda:0

# Once the worker prints "ready":
python -m amphionlive1.batched_server --checkpoint "$CKPT" \
  --user-asr --delegation-asr-socket "$PWD/runs/delegation-asr/worker.sock"
```

- Uses Silero VAD + Qwen ASR over the private Unix socket (16 s buffer, 14 s max span, 6
  in-flight). Applies only to spoken tasks with an unconsumed transcript ≤ 5 s old that
  passes validation; typed input, pasted text, images, and other tools stay untouched.
- If the worker is busy or ambiguous, the server forwards the model's text immediately.
  Recordings keep the original model event.
- Disabled automatically for MLX, offline decoders, `--no-delegation-asr`,
  `--prompt-profile reproduction|9b_reproduction`, and `session.start` with
  `delegation_asr: false` or `benchmark: true`.

### Training prompts and benchmark reproduction

With `--prompt-profile auto`, both servers choose a profile from the Thinker architecture
and contract ([config/README.md](config/README.md)):

| Profile | Selection and source |
| --- | --- |
| `training` | Default for 0.6B, 1.7B, 4B: [training fields](config/prompts/reproduction.json) + `delegate(text, kind)`. |
| `reproduction` | Same fields with shorter `delegate` schema and memory off by default. |
| `9b_reproduction` | Default for 9B: [archived benchmark delegation template](https://github.com/AmphionTeam/AmphionLive/blob/ddce3b70938289f53f5b07f434b7c7bac85ba6ea/model_serving/config/serving_delegation_prompts_v5_1.json) over shared Q&A/frontend prompts. |
| `9b_deployment` | [9B deployment prompts](config/prompts/9b_deployment.json) in EN/ZH (`9b_override` alias). |

- All sizes emit `delegate_mode: steer` (keeping `kind` for diagnostics).
- In `training` and both 9B profiles, `memory` appears in ordinary delegation to match
  training format, but saved notes are discarded and generated `memory` calls are silently
  dropped (`memory_enabled: false`) unless `--memory-tool` is set (`--no-memory-tool` omits
  it). Plain Q&A has no tools.
- Send `show_prompt: true` in `session.start` to inspect the rendered prompt and tool list
  in `session.ready`.

<details>
<summary><b>Benchmark reproduction prompts and hashes</b></summary>

Disable [Qwen delegation ASR](#qwen-asr-for-spoken-delegation-text) when reproducing
published benchmarks:

| Benchmark | System prompt and tools |
| --- | --- |
| Standalone VoiceBench, OpenAudioBench, archived FDB v1.5 | English Q&A, empty tool block, literal `qa_system_prompt` below. |
| FDB v1.0 timing | English Q&A, empty tool block: `"You are AmphionLive, a full-duplex voice agent developed by Amphion Team. You talk with the user by voice and answer their questions directly."` |
| FDB v3 | Archived English [delegation prompt](https://github.com/AmphionTeam/AmphionLive/blob/ddce3b70938289f53f5b07f434b7c7bac85ba6ea/model_serving/config/serving_delegation_prompts_v5_1.json) + 12 benchmark tools + `delegate`. |
| VoiceBench / OpenAudioBench + delegation | Same archived prompt, blank line, and `"Use the delegate tool to consult the backend for every user question, then give the user your answer."` Tool block: `delegate`. |
| τ-Voice | Archived domain policy and tools. |

Literal standalone Q&A prompt (SHA-256
`66cab32dc55d5415130e79feea0b386829a63186e0118556ed51851854585be4`; empty-tools JSON pair:
`5aab2a115c148ade6c4aa1521bfe2cf67270513c1f098bc616edc65b4e2e2f28`; archived
delegate-enabled Q&A text:
`a65b5bfac19c2dc80685ead9c3e639a070ceeb367b1d98a0206d69bbe174550b`):

```text
You are a helpful voice assistant. You talk with the user by voice and answer their questions directly.
```

Start `batched_server` with `--allow-prompt-overrides` to pass this text as `qa_system` on
`session.start` (`prompt_language: "en"`).

</details>

### Evaluate prerecorded audio

[Start the server](#4-run-the-server) once. For each spoken question, open a fresh
WebSocket session to reset conversation history while keeping the model loaded.
This example uses the serving environment and a mono 16 kHz PCM16 WAV.

```python
import json, time, wave
from websockets.sync.client import connect

def evaluate(source, output):
    with wave.open(source, "rb") as mic, connect("ws://127.0.0.1:8765") as ws:
        assert mic.getparams()[:3] == (1, 2, 16000)
        ws.send(json.dumps({"type": "session.start", "mode": "qa"}))
        ready = json.loads(ws.recv(timeout=30))
        if ready["type"] != "session.ready":
            raise RuntimeError(ready)
        with wave.open(output, "wb") as reply:
            reply.setparams((1, 2, ready["output_sample_rate"], 0, "NONE", ""))
            deadline = time.monotonic()
            for _ in range(0, mic.getnframes() + 30 * 16000, 1280):
                ws.send(mic.readframes(1280).ljust(2560, b"\0"))  # 80 ms, then silence
                deadline += 0.08
                while (remaining := deadline - time.monotonic()) > 0:
                    try:
                        msg = ws.recv(timeout=remaining)
                    except TimeoutError:
                        break
                    if isinstance(msg, bytes):
                        reply.writeframesraw(msg)
                    else:
                        event = json.loads(msg)
                        if event["type"] == "error":
                            raise RuntimeError(event)
                        if event["type"] == "reply.done":
                            return event["text"]
            raise TimeoutError("No completed reply within 30 seconds of the input ending")

print(evaluate("question.wav", "reply.wav"))
```

Compare the returned text with your reference answer. The WAV contains the first
reply's audio chunks concatenated without timing gaps. For FD-Bench timing, preserve
the input timeline and yield events instead of scoring this concatenated WAV.

## 8. Recordings and debugging

- **Single-session:** records every call to `runs/recordings/<YYYYmmdd-HHMMSS>_<mode>/` by
  default (`--record-dir ''` disables).
- **Batched:** off by default; enable with `--record-dir PATH` (optional `--record-stereo`).
  Rejects new calls with `recording_unavailable` if storage fails or free space drops below
  `--record-min-free-gb` (default `100` GB).

Each folder holds `user_16k.wav`, `assistant_48k.wav`, optional `stereo_48k.wav`,
`events.jsonl` (replies, yields, tools, stats), `frames.jsonl` (per-80 ms frame trace), and
`meta.json` (mode, voice, checkpoint, decode settings). Note these files contain call audio
and transcripts.

## 9. Troubleshooting

| Symptom | Fix |
| --- | --- |
| `setup_env.sh`: `CondaToSNonInteractiveError` or unreachable pip index | Use current `setup_env.sh` (`conda-forge`), or run `PIP_CONFIG_FILE=/dev/null bash scripts/setup_env.sh`. |
| `check_env.py`: Qwen3.5 missing or CUDA fails | Reinstall `requirements.txt` with `-c constraints.txt` (`transformers==5.14.1`); check `nvidia-smi` and driver version. |
| `dots.tts source not found` | Run `scripts/setup_env.sh`, or clone `rednote-hilab/dots.tts@b65ca71` and set `AMPHIONLIVE_DOTS_SRC=<clone>/src`. |
| `missing checkpoint files` | Point `CKPT` at the checkpoint folder; do not mix Hub snapshots with native `.pt` files. |
| Out of VRAM | Check free VRAM and pick a smaller model or NF4 Talker in [Choose settings for your GPU](#choose-settings-for-your-gpu). |
| Connection refused / timeout | Check the SSH tunnel and `runs/server_<host>_<port>.log` (warm-up takes 5–15 min). |
| `another session is running` / `server full` | Close the other client, use another port/GPU, or raise `--max-sessions` on `batched_server`. |
| Host uses ChatGPT voice or `/live mode qa` stays in delegation | Check `~/.config/amphionlive/config.json` + `/live status` and restart `/live`; coding hosts always delegate (use the browser for Q&A). |
| Choppy speech or slow Talker steps | Watch `input_lag_ms` (> 300 ms = CPU bound; keep `--talker process` / `thread` and `--cpu-threads 4`); check `TORCH_LOGS=recompiles` for `dots.tts` recompiles. |
| Agent fails with `unsupported_country_region_territory` | Switch your coding agent's model/provider ([backend setup](../docs/get-started/install.md#configure-your-coding-agent)). |
| Model answers itself or unexpected `[paste #1]` | Use headphones/noise suppression for echo; disable editor text forwarding with `/live text off`. |

## 10. Code map

| Path | Role |
| --- | --- |
| `amphionlive1/server.py`, `batched_server.py` | Single-session and multi-session WebSocket servers (`/healthz`, `/status`, `session.update`, draining) |
| `amphionlive1/engine.py`, `batched_engine.py` | 80 ms frame loops, yield window, start bias, barge-in replay, tool calls, graphed Thinkers |
| `amphionlive1/live_encoder.py`, `encoder.py` | Streaming Nemotron encoder, cache-aware chunks, CUDA graphs |
| `amphionlive1/talker.py`, `batched_dots.py`, `batched_dit.py` | `dots.tts` streaming Talker, worker pools, batched inference |
| `amphionlive1/checkpoint.py`, `model.py`, `run_settings.py` | Checkpoint validation, model loading, LoRA merging, Talker selection |
| `amphionlive1/layout.py`, `decode_presets.py` | [Prompt profiles](config/README.md), frontend contract checks, decode presets |
| `amphionlive1/greeting.py`, `recording.py`, `delegation_asr.py` | Greetings, batched recording storage, Qwen ASR delegation worker client |
| `config/`, `scripts/`, `tuning/`, `voice_control/` | Config/contracts, setup/launch scripts, [decode tuning](tuning/README.md), [VoiceControl server](voice_control/README.md) |

The WebSocket wire protocol uses binary frames for audio (16 kHz PCM16 in—which clocks the
80 ms loop, so send silence while muted—and 48 kHz PCM16 out) and JSON frames for control
(`session.start` / `session.ready`, `input.text`, `reply.*`, `yield`, `tool_call`, `stats`,
`session.update`, `session.end`). Full message schemas and extensions live in
[frontends.md](../docs/architecture/frontends.md#the-frame-protocol).

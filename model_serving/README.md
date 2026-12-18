# AmphionLive-1.0 model server

Serve the AmphionLive-1.0 full-duplex speech model and talk to it through your microphone
from Pi, Claude Code, Codex CLI, DSH or the browser client.

For Desktop with on-screen replies and computer control, follow the
[VoiceControl server guide](voice_control/README.md#start-the-server). From the repository root,
`bash model_serving/scripts/setup_env.sh --voice-control` prepares the CUDA environment and downloads
[AmphionLive-VoiceControl-9B](https://huggingface.co/AmphionLive/AmphionLive-VoiceControl-9B) and its streaming encoder.

The model runs as a WebSocket service on a GPU node. The harness runs on your laptop and reaches it through an SSH
tunnel. You talk and it talks back, at the same time: it listens while it speaks, stops when you interrupt, and in
delegation mode hands coding work to your coding agent and tells you what the agent found.

This directory contains the inference server. The AmphionLive-1.0 training code will be published on a dedicated
training branch of this repository (in preparation).

The [technical report](https://arxiv.org/html/2612.13684v1#S2) describes the streaming encoder, Thinker,
Talker and three stages of training.

```text
 laptop (macOS)                                              GPU node
 ┌──────────────────────────────────────┐   ssh -L 8765      ┌──────────────────────────────────────────────┐
 │ AmphionLive host (amphionlive-1)     │ ─────────────────▶ │  amphionlive1.server         127.0.0.1:8765  │
 │  mic ─ echo-cancelled PCM16 16 kHz ──┼── binary frames ──▶│  Nemotron encoder (streaming, CUDA graph)    │
 │  speaker ◀─ PCM16 48 kHz ────────────┼◀── binary frames ──│  Thinker, 1 step / 80 ms (CUDA graph)        │
 │  events: reply / yield / tool_call ◀─┼◀── JSON ───────────│  dots.tts talker, 160 ms patches (own proc.) │
 │  agent notices, typed text ──────────┼── JSON ───────────▶│  records every session                       │
 │  coding agent (Pi's model) ◀ delegate│                    └──────────────────────────────────────────────┘
 └──────────────────────────────────────┘
```

This directory is the model side of the AmphionLive repository; the client side is `harness/` at the repository
root. Checkpoints, base models, the Python environment, `third_party/`, `weights/`, `runs/` and recordings are not
committed.

Contents: [Quick start](#quick-start) · [Connection greeting](#connection-greeting) · [1. GPU node](#1-the-gpu-node) · [2. Environment](#2-python-environment) ·
[3. Models](#3-models) · [4. Server](#4-run-the-server) · [5. Tunnel](#5-the-ssh-tunnel) ·
[6. Harness](#6-the-harness-on-the-laptop) · [7. Recordings](#7-recordings-and-debugging) ·
[8. Session behavior](#8-session-behavior) · [9. Troubleshooting](#9-troubleshooting) ·
[10. Code](#10-code-map)

Further reading: [batched engine](../docs/models/amphionlive1/batched-engine.md) ·
[long sessions](../docs/models/amphionlive1/long-session.md) ·
[conversation runtime](../docs/models/amphionlive1/conversation-runtime.md)

## Quick start

On the GPU node, clone the repository and enter `model_serving/`.

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive/model_serving
```

[Download and configure the models](#the-checkpoint). Set `CKPT` to the directory
of the release you chose. The example below uses 9B.

```bash
export CKPT=weights/amphionlive-9b
bash scripts/setup_env.sh                       # Python env at ./.env, 10–20 min, once
conda activate ./.env
bash scripts/start_server.sh
tail -f runs/server_$(hostname)_8765.log        # wait for "listening on ws://127.0.0.1:8765" (5-15 min)
```

On the laptop, open an [SSH tunnel](#5-the-ssh-tunnel). Replace `user@gpu-host`
with your SSH destination and leave this terminal running.

```bash
ssh -N -L 8765:127.0.0.1:8765 user@gpu-host
```

In another terminal, run the [browser client](../docs/get-started/hosts/web.md#run-it)
from a local checkout. Open the link it prints to start a Q&A call.

```bash
cd AmphionLive
node harness/hosts/web/serve.mjs --model ws://127.0.0.1:8765
```

For a terminal host, follow [the Pi setup](#6-the-harness-on-the-laptop) or the
[other host guides](../docs/get-started/hosts/). End the browser call first when
using the single-session server.

## Connection greeting

AmphionLive clients request a short greeting on every new voice connection. The single-session and batched servers
choose one of the 15 pre-rendered English lines for the resolved voice. Both Q&A and delegation use the same clips.
The microphone continues to feed the model and the greeting plays through the client's echo-cancelled voice path.
If recording is enabled, the greeting starts the assistant track and microphone samples go to the user track.
A model yield can discard ordinary reply audio while the greeting continues.

The recordings ship in `greetings/` for the five built-in voices. To regenerate them or prepare clips for
custom references, run from `model_serving/` with the model environment active:

```bash
python scripts/generate_greetings.py --dots-path /path/to/dots.tts-soar
```

Use `--voices-dir` and `--output-dir` to generate for a custom set, then point the server's `--greetings-dir` at
that output. A reference without matching clips connects immediately. `--no-greeting` disables the feature on
the server. The `session.start` field `greeting: true` advertises the client's support for the
`session.greeting` JSON frame. Its `audio` is base64-encoded 48 kHz mono PCM16, independent of the reply transport.
For an About call with a server greeting, the Web host also sends `about_greeting: "en"` or `"zh"`. The Talker renders
the fixed welcome in the call's voice. The server can use a matching recorded connection greeting when synthesis is unavailable.

The public web demo can instead play a bundled About clip in the default voice. When a
gateway advertises `fourhz_about: 1`, the page reports changes of view and handles a
`fourhz_answered` event by focusing the selected section. The gateway owns the answer.

For browser-side lookups, an inline `read_help` call pauses model steps for at most one
second. After that the worker resumes and will still accept the matching frame for two
more seconds if the conversation has stayed quiet. A new turn, tool or reply invalidates
the late receipt. A missing lookup never adds those two seconds to the pause.

## 1. The GPU node

| Need | |
| --- | --- |
| GPU | One NVIDIA GPU visible to PyTorch. Choose the model and precision for your [available VRAM](#choose-settings-for-your-gpu). |
| CPU | the frame loop is bound by Python and kernel launches, so CPU speed matters more than GPU speed (see [speed](#speed)). Any recent server CPU works; 4 free cores are enough. |
| Disk | About 15 GB for the environment and 26 GB for the [9B checkpoint, encoder and Talker](#the-checkpoint). |
| Software | Linux, `git`, conda (Miniconda is enough), network access to PyPI, download.pytorch.org, GitHub and (for the models) Hugging Face. No CUDA toolkit needed. |
| Access | SSH from your laptop to the node (for the tunnel). |

### Choose settings for your GPU

Check free VRAM on the GPU that will run the server with
`nvidia-smi --query-gpu=index,name,memory.free --format=csv` (1 GiB = 1,024 MiB).
These are starting points for one call on a BF16-capable GPU. For a budget between the examples,
choose the largest tested configuration in the table that leaves enough room for other GPU
allocations. The [model table](../README.md#models) also lists the native BF16 peaks.

| Free VRAM (examples) | Start with | Measured peak for one call |
| --- | --- | ---: |
| 8 or 12 GiB | Connect to a hosted or remote GPU server. The smallest measured local configuration for the current releases peaked at 13.3 GiB. | — |
| 16 GiB | 1.7B with an NF4 Talker | 13.3 GiB |
| 20 GiB | 4B with an NF4 Talker | 18.0 GiB |
| 24 GiB | [Prequantized 9B FP8 Thinker](https://huggingface.co/AmphionLive/AmphionLive-1.0-9B-FP8) with the AmphionLive SGLang-Omni integration, or 4B BF16 on the native server. | 22.83 GiB for 9B FP8 (A100 Marlin), 19.9 GiB for 4B BF16. |
| 28 GiB | 9B with an NF4 Talker if the card is otherwise idle, or 4B BF16 for more headroom | 26.5 or 19.9 GiB |
| 32 GiB or more | 9B in BF16. For multiple callers, increase concurrency gradually and measure on your card. | 28.4 GiB for one call |

The native BF16 and NF4 reference runs used one 80 GB A100 from cold start through a streamed reply. The NF4 runs
used adapter-format Thinker checkpoints. The merged BF16 checkpoints matched the adapter BF16
peaks. The published 0.6B checkpoint still needs its own measurement. [Measurement details](https://huggingface.co/AmphionLive/AmphionLive-1.0-Talker/blob/9b3d91e0f596f7812e2c07421f0244efaf21330e/README.md#deployment-memory-by-checkpoint)

After setting the model paths in [section 3](#3-models), run the native batched server from
`model_serving/` with the single-call settings used for sizing:

```bash
python -m amphionlive1.batched_server --checkpoint /path/to/checkpoint \
  --max-sessions 1 --max-slots 8192 --talker-procs 1 --talker-mode thread \
  --batched-dots --batched-dit --dit-rows 1 --dit-patches 64 --no-user-asr
```

- **BF16** is the default. For the **4-bit NF4 Talker**, install `bitsandbytes==0.49.2` in the serving environment and append `--talker-llm-quantization nf4` to the command. This packs the Talker decoder's attention and MLP weights. The Thinker and Talker computation still use BF16.
- **9B FP8 with 24 GiB free.** Download the prequantized Thinker, set `quantization: fp8` and `max_sessions: 1`, and keep all three stages on one GPU. With 24,575 MiB free on an A100-SXM4-80GB, the default SGLang-Omni startup completed a spoken turn at a peak of 22.83 GiB (1,195 MiB free). The A100 used Marlin weight-only FP8. Starting from BF16 weights with the same FP8 setting ran out of memory while loading the Thinker. The unrestricted run peaked at 28.09 GiB. Both figures include the encoder, Thinker, Talker and runtime allocations sampled every 100 ms. Physical 24 GiB cards and native FP8 kernels still need separate measurements. The tested AmphionLive SGLang-Omni integration currently requires repository access. [Checkpoint and instructions](https://huggingface.co/AmphionLive/AmphionLive-1.0-9B-FP8)

## 2. Python environment

`scripts/setup_env.sh` creates a Python 3.12 conda environment and checks the model
paths before it exits. [Download the models](#the-checkpoint) first. Set `CKPT` so the
check can find the bundled Thinker in a merged release.

```bash
CKPT=weights/amphionlive-9b bash scripts/setup_env.sh
```

The environment defaults to `./.env`. To change it, pass a directory as the first
argument. If conda is outside `PATH`, set `CONDA` to the path of your conda executable.

What it installs, pinned to the versions this was tested with:

1. **torch 2.10.0 + torchaudio 2.10.0**, using the prebuilt CUDA 12.8 (`cu128`) wheels. The wheels supply the CUDA runtime libraries. The GPU node supplies the NVIDIA driver. CUDA 12.x supports minor-version compatibility on Linux, with limits for some features and JIT-compiled kernels. [NVIDIA driver compatibility](https://docs.nvidia.com/deploy/cuda-compatibility/latest/minor-version-compatibility.html)
2. **requirements.txt**: transformers 5.14.1 (MiMo-V2.6 is a Qwen3.5 model, which needs transformers 5), websockets,
   soundfile, numpy 1.26, …, with `constraints.txt` keeping torch/transformers/numpy where they are.
3. **NeMo** from github.com/NVIDIA-NeMo/Speech at commit `097dfe9e2f`: the Nemotron streaming encoder. Its `asr`
   extra pins transformers ≤ 4.52, which MiMo can't use, so NeMo is installed with `--no-deps` and its dependencies
   from `requirements-nemo.txt` (the same list without that pin).
4. **dots.tts** from github.com/rednote-hilab/dots.tts at commit `b65ca71`, cloned into `third_party/dots.tts`
   (gitignored): the talker. It is imported from `third_party/dots.tts/src`, not pip-installed, because its package
   metadata asks for numpy ≥ 2.2.6 while NeMo's numba needs numpy < 2 (the parts used here run on numpy 1.26). Its
   runtime dependencies (plus `torchdiffeq`, which it imports without declaring) are in `requirements.txt`.
5. Runs `scripts/check_env.py`.

Then activate it (`conda activate ./.env`) or point the launcher at its python (`PY=./.env/bin/python`).

To do it by hand, run the same commands as the script. Check the result any time with:

```bash
python scripts/check_env.py --checkpoint /path/to/checkpoint
```

It checks Python, CUDA, the Python packages, the frontend contract, the model paths in
`config/model.yaml` and the checkpoint files.

## 3. Models

For a published BF16 model, follow [the checkpoint setup](#the-checkpoint) below.
If you have `lora.safetensors` or `.pt` weights, see [Hub adapters](#hugging-face-lora-adapters)
or [native training checkpoints](#native-amphionlive-training-checkpoints).

### The checkpoint

Choose a [merged BF16 release](../README.md#models) that fits
[your GPU](#choose-settings-for-your-gpu). All four sizes share the same
[Nemotron encoder](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b) and
[AmphionLive Talker](https://huggingface.co/AmphionLive/AmphionLive-1.0-Talker).

From `model_serving/`, use the [Hugging Face CLI](https://huggingface.co/docs/huggingface_hub/en/guides/cli)
to download the [9B checkpoint](https://huggingface.co/AmphionLive/AmphionLive-1.0-9B)
and the two shared components. For 4B, 1.7B or 0.6B, change the model name and local
directory in the first command only.

```bash
hf download AmphionLive/AmphionLive-1.0-9B --local-dir weights/amphionlive-9b
hf download nvidia/nemotron-3.5-asr-streaming-0.6b nemotron-3.5-asr-streaming-0.6b.nemo \
  --local-dir weights/nemotron-3.5-asr-streaming-0.6b
hf download AmphionLive/AmphionLive-1.0-Talker --local-dir weights/amphionlive-1.0-talker
```

In [`config/model.yaml`](config/model.yaml), keep the default `encoder_path`, replace
`dots_path` and add `talker_bridge: false`. The shared Talker reads the reply text directly.

```yaml
encoder_path: weights/nemotron-3.5-asr-streaming-0.6b/nemotron-3.5-asr-streaming-0.6b.nemo
dots_path: weights/amphionlive-1.0-talker
talker_bridge: false
```

Pass the **Thinker directory** (`weights/amphionlive-9b` here) to either server with
`--checkpoint`, or set `CKPT` in the [quick start](#quick-start). A merged release
supplies its own Thinker and tokenizer, so the server ignores `mimo_path`.

Keep the full snapshot together. It includes the tokenizer, chat template, `config.json`,
`audio_proj.safetensors`, `heads.safetensors` and `duplex_config.json`. The Thinker weights
are either a single `model.safetensors` or the shards listed in `model.safetensors.index.json`.
Restart the server to switch Hub checkpoints.

### Hugging Face LoRA adapters

For an adapter export, point `--checkpoint` at the directory containing `lora.safetensors`,
`audio_proj.safetensors` and `heads.safetensors`. Set `mimo_path` to the matching local copy
of `XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B`, `Qwen/Qwen3-4B`, `Qwen/Qwen3-1.7B` or
`Qwen/Qwen3-0.6B`.

The server merges the adapters at startup using rank 64 and alpha 32 unless
`duplex_config.json` specifies other values. Both Hub formats default to the
[V5.1 frontend contract](config/frontend_contract_v5_1.json).

For dense Qwen3, the server adds the training audio tokens and loads MiMo's chat
template. To run offline, set `mimo_template_tokenizer` to a local MiMo tokenizer directory.

### Native AmphionLive training checkpoints

Use this layout when serving a `.pt` checkpoint directly from training. Pass the directory
containing the files below to `--checkpoint` and set `mimo_path` to the matching
[base model](#the-base-models), even when the checkpoint contains full Thinker weights.

| File | When needed | What the server loads |
| --- | --- | --- |
| `lm.pt` | Full checkpoint | Thinker weights |
| `lora.pt` | LoRA checkpoint | Thinker adapters |
| `audio_proj.pt` | Required | Projection from encoder frames to Thinker embeddings |
| `heads.pt` | Required | Control head and embeddings, plus fusion and audio yield weights when present |
| `duplex_config.json` | Required for LoRA, recommended otherwise | Frontend contract name and hash, tool call order and LoRA settings |
| `bridge.pt` and `dots_core.pt` | Optional pair | Thinker-to-Talker bridge and fine-tuned Talker core |

**Thinker.** Supply either `lm.pt` or `lora.pt`. If both exist, the server loads `lm.pt`.
For LoRA, the server reads `thinker_lora.rank` and `thinker_lora.alpha` from
`duplex_config.json` and follows `init_from` to find the training base.

If the original path is unavailable, choose the base the adapters were trained on.

- `--thinker-base pretrained` uses the weights at `mimo_path`.
- `--thinker-base /path/to/lm.pt` uses a saved Thinker.

**Talker.** The server loads the Talker and its tokenizer from `dots_path`. It then
applies the trained weights if both `bridge.pt` and `dots_core.pt` are present.
Use `--talker-from` to select another directory containing both files. The server
skips the bridge when `talker_bridge: false` and ignores `dots_tokenizer/` and
`trainer_state.pt` in the training checkpoint.

**Run settings.** Keep `train_config.yaml` in the checkpoint directory or its parent
to recover the training settings for `header_frames`, `talker_number_words` and
`speech_delay_frames`. Otherwise the server uses the model YAML. A checkpoint's
`serving.yaml` overrides these settings, and explicit [server flags](#settings) take
precedence. Both servers default to `--speech-delay-frames 0`. Use `auto` to follow
the saved delay.

With `talker_number_words` enabled, the Talker reads English arithmetic signs
(`+`, `×`, `÷`, `=`) between numbers as words. For example, `2+2=4` stays in the
transcript and the Talker says “two plus two equals four.”

**Tool calls.** When `fused_call_after_reply` is true in `duplex_config.json`, the Thinker
writes the call after the reply text while the Talker speaks. Otherwise it writes the
call before the first word.

### The base models

For a native 9B checkpoint trained with MiMo and dots.tts SOAR, download the
[Nemotron encoder](#the-checkpoint) and run these commands from `model_serving/`.
The paths match the defaults in `config/model.yaml`. Skip this step for merged releases.

```bash
hf download XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B --local-dir weights/MiMo-V2.6-Distill-Qwen-9B
hf download dots-studio/dots.tts-soar --local-dir weights/dots.tts-soar
```

If you already have the models, set `mimo_path`, `encoder_path` and `dots_path` to your
local copies. Match the architecture settings to the training run.

### Encoder priming

Serving defaults to `encoder_prime_frames: 76`, including with older model YAML files. This gives the frozen
speech encoder 6.08 seconds of synthetic silence once at model load. Each call starts from a private copy of
that state. The first microphone frame reaches the Thinker on its usual clock. Both streaming servers support
this setting. Whole-file inference uses the same prefix and discards its output frames.
Set `encoder_prime_frames: 0` for cold-start comparisons. Use an even frame count to preserve the encoder's two-frame chunk alignment. When live captions are enabled
alongside priming, captions run a second streaming encoder pass with the same weights and the original cold
initial state. Measure capacity with captions enabled before sizing a deployment.

### Post-reply idle pause

After an audible reply ends, the server waits for the queued audio to finish and for three seconds of microphone
silence. It then pauses encoder and Thinker steps. The microphone stream stays open.
[Silero VAD with an energy floor](amphionlive1/speech.py) wakes the session on speech,
with up to 160 ms of pre-roll and a reset to the configured encoder cache. The feature runs
in both serving modes. Use `--no-idle-pause` to leave inference running through silence.

### Portable presets for earlier checkpoints

Run these presets from `model_serving/`. Place the encoder and base models at the relative `weights/` paths in the
selected preset, and point `CKPT` to the Thinker checkpoint.

| Preset | Use it with |
| --- | --- |
| [Fine-tuned Talker](config/model.finetuned-talker.yaml) | A legacy LoRA checkpoint and the `talker-v2-14000/` Talker donor containing `bridge.pt` and `dots_core.pt` |
| [Text-conditioned Talker](config/model.text-talker.yaml) | A compatible Talker in `weights/paralinguistic-talker/` with text-only conditioning |
| [Paralinguistic Talker](config/model.paralinguistic.yaml) | A compatible Talker at the same relative path with paralinguistic tags enabled |

```bash
CKPT=/path/to/checkpoint
python scripts/check_env.py --checkpoint "$CKPT" --config config/model.finetuned-talker.yaml
CKPT="$CKPT" bash scripts/start_server.sh --config config/model.finetuned-talker.yaml
```

### Qwen ASR for spoken delegation text

Both native WebSocket servers can use a local Qwen3-ASR-0.6B worker to transcribe the user's
complete spoken request. The model still decides whether and when to call `delegate`. If the
transcript is ready and passes the checks below, the server sends it in `arguments.text` with
`delegate_text_source: "qwen_asr"`. The raw `text` field, native `user.text` captions, tool kind
and routing stay intact. No model weights are loaded for this feature by default.

Run the worker in a separate Python environment on a CUDA GPU with spare memory.
The following commands assume you are in `model_serving/`. Set `QWEN_ASR_DIR` to a local
[Qwen3-ASR-0.6B checkpoint](https://huggingface.co/Qwen/Qwen3-ASR-0.6B). Use a private directory
visible to the same account running both processes. Keep the worker running.

```bash
install -d -m 700 runs/delegation-asr
python -m venv runs/delegation-asr/venv
runs/delegation-asr/venv/bin/python -m pip install torch==2.8.0 transformers==4.57.6 qwen-asr==0.0.6 \
  numpy==2.2.6 faster-whisper==1.2.1 ctranslate2==4.9.2 onnxruntime==1.23.2
runs/delegation-asr/venv/bin/python scripts/delegation_asr_server.py \
  --model-dir "$QWEN_ASR_DIR" --socket "$PWD/runs/delegation-asr/worker.sock" --device cuda:0
```

Once the worker prints `ready`, add these flags to your usual single-session or batched server
command in the original serving environment.

```bash
python -m amphionlive1.batched_server --checkpoint "$CKPT" \
  --user-asr --delegation-asr-socket "$PWD/runs/delegation-asr/worker.sock"
```

The worker receives only local PCM and a sample offset over a private Unix socket.
It loads Silero VAD from `faster-whisper` and uses Qwen for transcription. The server keeps
at most 16 seconds of microphone audio per eligible call. Each final native caption starts
an asynchronous check, even if the model never delegates. A VAD span must cross a split
caption boundary before two fragments can be joined. The worker accepts up to 14 seconds
of speech and six in-flight requests.

Only a spoken task with a matching, unconsumed result at most five seconds old can use it.
The server checks script, length, repetition and attachment references. Typed input, control
calls, pasted text, images and other tools keep their original arguments. If recognition is
busy, late, unavailable or ambiguous, the server sends the model's text immediately and
never reissues a call. A short repeat of the same task keeps the selected wording so the
client can deduplicate it. Server recordings keep the original model event.

**Evaluation and MLX.** The MLX server and offline decoders never use this worker.
For benchmarks, start the native server without the socket or add `--no-delegation-asr`.
The explicit `reproduction` and `9b_reproduction` profiles always disable substitution.
A normal live server using `auto` can opt in even when the 9B checkpoint selects the same
prompt internally. On a shared live server, send `"delegation_asr": false` or
`"benchmark": true` in `session.start` to disable it for that call. A client cannot enable
a disabled worker. This switch leaves native caption settings alone.

### Training prompts and benchmark reproduction

With `--prompt-profile auto`, both native servers select a profile from the Thinker architecture and verified
frontend contract. Use `--prompt-profile <name>` to select a preset explicitly.

| Profile | Default and prompt source |
| --- | --- |
| `training` | Default for released 0.6B, 1.7B, and 4B. Uses [training prompt fields](config/prompts/reproduction.json) and original tool definitions, including both required arguments of `delegate` (`text` and `kind`). |
| `reproduction` | Uses the same prompt fields with the shorter serving definition of `delegate` and memory off by default. |
| `9b_reproduction` | Default for the released 9B checkpoint. [9B reproduction](config/prompts/9b_reproduction.json) uses the [archived benchmark Delegation template](https://github.com/AmphionTeam/AmphionLive/blob/ddce3b70938289f53f5b07f434b7c7bac85ba6ea/model_serving/config/serving_delegation_prompts_v5_1.json) and shares the Q&A and frontend-only prompts with `reproduction`. |
| `9b_deployment` | [9B deployment](config/prompts/9b_deployment.json) supplies the English and Chinese prompts previously used for serving. `9b_override` remains an alias. |

For all four model sizes, the server marks generated `delegate` calls with `delegate_mode: steer`.
The [training contract](config/frontend_contract_v5_1.json) defines `kind` as `task`, `interrupt`
or `cancel`. The server preserves the generated value for diagnostics. The frontend ignores
it when routing. By default, a request continues the running task or starts one when idle.

In `training` and both 9B profiles, ordinary delegation lists `delegate(text, kind)`, then `memory`,
then any session tools. By default, `memory` appears only to match the training format.
The server discards incoming saved notes before building the prompt or recording the session.
It silently consumes generated memory calls without dispatching them or adding a tool result.
It signals `memory_enabled: false` in `session.ready` so the client can omit the notes from its
voice log. Clients may still send notes in `session.start`.
The web and notebook clients pass built-in scene rules separately as `scene_instructions`.

Use `--memory-tool` to enable saved notes and let the client handle edits. Delegation sessions with
custom `instructions` always exclude saved notes and show `memory` only with `--memory-tool`.
Plain Q&A has no tools.

Use `--no-memory-tool` to omit the definition and restore the 9B tool list from
[#165](https://github.com/AmphionTeam/AmphionLive/pull/165), with `delegate(text, kind)` alone
before any session tools. For archived 9B benchmark runs that used the shorter `delegate` schema,
pin the original serving revision as well as the prompt text.

The training profile uses the archived Chinese text when the client selects `zh`.
To inspect what the server actually rendered, send `show_prompt: true` in `session.start`.
To match the local web host's preview before a call, pass it the native server's selected profile.

Explicit session instructions and prompt overrides take precedence. A service call with
`base_prompt: false` uses its store or domain instructions directly.

For exact benchmark prompts, use the archived checkpoint, tool schemas, decode settings, timing harness
and scoring protocol for that run. Keep [Qwen delegation text](#qwen-asr-for-spoken-delegation-text)
disabled to score the original tool arguments.

| Condition | System prompt and tools |
| --- | --- |
| Standalone VoiceBench, standalone OpenAudioBench, archived FDB v1.5 | English Q&A with an empty tool block and the contract's `qa_system_prompt`. The literal text is shown below. |
| FDB v1.0 timing | English Q&A with an empty tool block. Use “You are AmphionLive, a full-duplex voice agent developed by Amphion Team. You talk with the user by voice and answer their questions directly.” |
| FDB v3 | The English entry in the [archived delegation prompts](https://github.com/AmphionTeam/AmphionLive/blob/ddce3b70938289f53f5b07f434b7c7bac85ba6ea/model_serving/config/serving_delegation_prompts_v5_1.json) with the 12 tool schemas recorded for the benchmark plus `delegate`. |
| VoiceBench and OpenAudioBench with delegation | The same archived English delegation prompt, a blank line and “Use the delegate tool to consult the backend for every user question, then give the user your answer.” The tool block contains `delegate`. |
| τ-Voice | Use the archived policy and tools for the domain and condition under test. |

The exact standalone Q&A text is

```text
You are a helpful voice assistant. You talk with the user by voice and answer their questions directly.
```

Start the batched server with `--allow-prompt-overrides` to send this text as `qa_system` in a Q&A
`session.start`. Select `prompt_language: "en"` and use the default tool flags for an empty tool
block. The text's SHA-256 is
`66cab32dc55d5415130e79feea0b386829a63186e0118556ed51851854585be4`.
The JSON pair of that prompt and the empty tool list has SHA-256
`5aab2a115c148ade6c4aa1521bfe2cf67270513c1f098bc616edc65b4e2e2f28`.
The archived delegate-enabled QA text has SHA-256
`a65b5bfac19c2dc80685ead9c3e639a070ceeb367b1d98a0206d69bbe174550b`.

## 4. Run the server

### Start, check, stop

```bash
CKPT=/path/to/checkpoint bash scripts/start_server.sh                    # port 8765, GPU 0
CKPT=/path/to/checkpoint PORT=8766 GPU=1 bash scripts/start_server.sh    # another port / GPU
CKPT=/path/to/checkpoint bash scripts/start_server.sh --start-pad-bias 0 # extra flags go to the server
bash scripts/stop_server.sh                                                    # stop (only this server's processes)
```

`start_server.sh` uses the `python` on PATH (or `PY=/path/to/env/bin/python`), checks the checkpoint and dots.tts,
starts `python -m amphionlive1.server` detached, and logs to `runs/server_<host>_<port>.log`.

- **Loading takes 5–15 minutes.** The Thinker loads, then the talker process loads dots and compiles its fast
  path, covering every size a reply can grow to, so no live reply stalls on a compile. The server is ready when the
  log prints `listening on ws://127.0.0.1:PORT`.
- **One session at a time per server.** A second client is refused with `another session is running`. For two
  people, start two servers on two GPUs or ports.
- **It binds 127.0.0.1 only**: reach it through an SSH tunnel (section 5).
- **Restarting drops whoever is connected.**
- The log has one line per session (`session start: <mode>, voice <name>, decode {...}, N prompt tokens`), one
  `[talker] reply N: ...` line per reply (talker step times; `slow steps` lists any over 0.5 s), every tool call,
  and on close the lag percentiles and the recording directory.

### Settings

The decode settings (start bias, yield threshold and window, speech gate) default to the checkpoint family's tuned
preset, `--decode-preset auto`: `v4.1` for a checkpoint whose yield head has a null state (V4.1 on), `v3` otherwise.
A flag given explicitly wins over the preset, and the log's first lines say which preset filled which flags
(`[serve] decode preset v4.1 for yield_threshold, ...`). Both servers apply the same presets. How the presets were
tuned, and how to tune one for a new checkpoint: [tuning/README.md](tuning/README.md).
`python -m amphionlive1.server --help` lists everything.

Both servers use the AmphionLive-1.0 release settings by default. The table lists the changes from 2026-12-06.

| Flag | Old default | New default |
| --- | --- | --- |
| `--yield-readout auto` | `real` | `null` for a null-state yield head (V4.1 on), else `real` |
| `--force-reply-after` | `0` batched, `2.5` single-session | `1.6` |
| `--force-result-after` | `0` (off) | `1.5` |
| `--speech-delay-frames` | `auto` (1 for the Hub exports) | `0` |
| `--talker-trim-lead-ms` | `160` with run-ahead | `0` (no trimming) |
| `mac/export_hf_mlx.py --yield-readout` | `real` | `null` |
| Mac MLX `force_reply_after` / `force_result_after` | `0` / `0` | `1.6` / `1.5` |

Other release defaults include `--decode-preset auto` (v4.1 for the releases: threshold 0.005, window 3,
speech gate 3, grace 3, start bias −1.5 in 10–38), `--hold-tool-while-speaking-ms 600`, `--talker-run-ahead-ms 1000`,
`--reply-overlap queue`, `--reply-gap-ms 200`, `--idle-pause`, no `--continuation`, `--prompt-language en`.

The batched server offers opt-in throughput flags for concurrent replies, `--batched-dots` and `--batched-dit`. `--batched-dit` reserves
about 1.07 GB per `--dit-rows` row (8.6 GB at the default 8) in each Talker process. It also misses the equivalence
tolerance against the per-row path ([batched engine 8.1](../docs/models/amphionlive1/batched-engine.md)). Neither
flag has had an output-equivalence and memory smoke on all four release sizes in this repository yet.

| Flag | Default | What it does |
| --- | --- | --- |
| `--decode-preset auto` | auto | `v3` or `v4.1` (above), or name one to use it whatever the checkpoint. |
| `--start-pad-bias -1.5 --bias-window 6 38` | v3 (v4.1: `-1.5`, `10 38`) | The model sometimes misses the moment to start replying after you stop talking (it wanted to, by a small margin, and stays silent). This lowers the "stay silent" logit by 1.5, only 0.5–3 s after your speech ends and only until a reply starts. `--start-pad-bias 0` turns it off. |
| `--force-reply-after 1.6` | on | When you have spoken (at least 0.4 s detected by Silero VAD with an energy floor while no reply plays) and 1.6 s of silence follow without a reply, the next token is forced to `<\|im_start\|>`; the model still writes the reply. Forced starts carry `"forced": true` on `reply.started` and in the frame trace. `0` turns it off; `decode` can set it per session. |
| `--prompt-language zh` | `en` | Select the language for localized serving prompts. A client can set `prompt_language` to `en` or `zh` in `session.start`. The reproduction profile uses the checkpoint's training text verbatim. |
| `--memory-tool` / `--no-memory-tool` | auto | The `training` and 9B profiles show only the definition by default. Use `--memory-tool` to enable saved notes and memory requests or `--no-memory-tool` to remove the definition. Explicit `without_tools` exclusions still apply. |
| `--opening-pad-bias` | off | Batched server only. A stronger start bias (e.g. `-3.5`) used instead of `--start-pad-bias` until the session's first reply, then the usual bias. A lone opening "hello" otherwise waits 6–12 s for an answer; on 13 replayed calls `-3.5` brought the first reply to 2.5–3.1 s without changing later turns (a whole-call `-3.5` tripled the replies of a 70 s call). Side effect: a long pause inside the opening sentence can draw an "ok, go on". |
| `--yield-window 3 --yield-threshold 0.25` | v3 (v4.1 and the AmphionLive-1.0 release: `3`, `0.005`) | Stop talking (yield) when the combined yield probability of the last 3 frames, 1 − Π(1 − p), reaches the threshold. |
| `--yield-readout auto` | `null` (V4.1 on), else `real` | V4.1's yield head also has a learned null state for the Thinker's, read in training on dropped frames. On text-writing frames `null` reads it instead of the Thinker state (which hides interruptions while the reply is written) and `either` takes the larger of the two probabilities; other frames always read the Thinker state. Release 9B fine-tune, FDB v1.5, null vs real: interruptions 183/191 vs 187/197, backchannel false yields 2/98 vs 3/97, stop while writing text 1.08 vs 1.14 s. A typed barge-in during text writing has no user audio, so `null` misses it; `either` covers it. |
| `--min-user-speech-frames 0` | v3 (v4.1: `3`) | A stop needs this many 80 ms blocks of user speech (Silero VAD with an energy floor, one quiet block tolerated), like a VAD cascade's barge-in; a cough or a short word does not cut the reply. V4.1's low threshold relies on it: without it, false stops more than double. |
| `--yield-speech-grace-frames 0` | v3 (v4.1: `3`) | Keep confirmed user speech valid within the same reply for up to this many additional 80 ms frames. A fresh score must still cross the yield threshold. Explicit `0` disables the grace period. |
| `--talker-from`, `--thinker-base` | off | Override the Talker checkpoint directory or the [LoRA base weights](#native-amphionlive-training-checkpoints). |
| `--talker-initial-silence-patches` | `1` | The talker uses one internal silent patch as soon as stable text is available. Set to `2` for two patches or `0` to disable preroll. Playback starts after preroll. Applies to single-session and batched serving. |
| `--reply-overlap` | `queue` | A reply that starts while the previous one is still speaking (a tool result arrived, or the model added a second reply) waits: the previous reply says the rest of its text, then the new one speaks. `cut` stops the previous reply at once, as before, which the user hears as a sentence cut off and often said again. With playback feedback, a barge-in can spare the short final tail described below. Single-session and batched serving.  A reply the user talked over is cut instead, as a barge-in would, since the new reply answers them. |
| `--reply-gap-ms` | `200` | The silence between a finished reply and the queued one after it. |
| `--talker-run-ahead-ms` | `1000` | The process or batched Talker may synthesize up to this many milliseconds ahead of the Thinker when text is ready. During tool generation, the process and batched Talkers can continue generating by wall time. The single-session server forwards ready audio between tool tokens. The player can start after buffering 100 ms, and the engine reports the end of speech on its original frame. Set `0` to pace synthesis on the Thinker clock and use the player’s 200 ms default. |
| `--talker-trim-lead-ms` | `0` | Limit how much leading quiet the Talker can trim from each reply (`0`: none, the release setting; `160` was the default before 2026-12-06). The trimmer keeps up to 20 ms before the first detected sound in its packet. |
| `--speech-delay-frames` | `0` | Extra Thinker frames before the first Talker patch. `0` starts on available text. `auto` uses the saved run settings (1 for Hub releases by default). |
| `--force-result-after` | `1.5` | Seconds after a backend's final result (`result done` / `result failed`) is read with no reply playing and the user quiet, after which a reply is forced to start (the model still writes it), so a result is never read in silence. `0` turns it off. |
| `--force-yield-after` | `0` (off) | Seconds of the user talking over a speaking reply (short pauses allowed) after which the reply stops as a barge-in even when the yield score stays low, as ckpt-6000's often do. Off unless set (for example `3`). |
| `--hold-tool-while-speaking-ms` | `600` | A backend event (the agent's progress or result) that arrives while the user is talking waits until they have been quiet this long (at most 6 s), so the model reads the user's words first instead of answering the event and dropping them. `0` reads events at once. Single-session server only. |
| `--talker process` | on | dots runs in its own process on the same GPU, beside the 80 ms frame loop. `inline` is simpler but needs a fast CPU. |
| `--cpu-threads 4` | on | torch CPU threads per process. One thread per visible core (often 100+) burns a container's CPU quota and throttles the frame loop. Applied before the warm-up: compiled code records the thread count, and a later change recompiles it live. |
| `--dots-optimize` | on | dots' compiled fast path. Needed for real time. |
| `--talker-cache-prefix` | off | With `--batched-dots`, prefill the fixed streaming TTS prefix into each row before serving. Each reply can process its first text token with the decode graph. |
| `--talker-llm-quantization` | `none` | `nf4` packs the Talker decoder's attention and MLP weights on GPU load, with BF16 compute. Install `bitsandbytes` in the CUDA serving environment (tested with 0.49.2). Benchmark first audio on the target GPU when choosing this memory-saving mode. |
| `--voice-ref`, `--voices-dir` | `voices/ts004-reference.wav`, `voices/` | The default voice, and where named voices live. |
| `--delegation-asr-socket PATH` | off | [Use local Qwen ASR for spoken tasks](#qwen-asr-for-spoken-delegation-text) with `--user-asr`. `--no-delegation-asr` disables it. |
| `--user-asr` | off | Send live user captions as `user.text` events on either server. |
| `--record-dir` | `runs/recordings` on the single-session server, off on the batched server | Set a directory to record each session or pass `--record-dir ''` to disable [recording](#7-recordings-and-debugging). |
| `--eos-threshold 0.8` | | When dots ends a reply's speech. |
| `--max-slots 16384` | | Thinker cache length: one slot per 80 ms frame plus prompt, typed text and tool calls (about 20 min of talk per session). |
| `--no-cuda-graph` | off | The eager Thinker (41 ms a frame instead of 16), for debugging. |

The `v4.1` preset (checkpoint-6000 tuned on held-out traces, not on the benchmarks; threshold 0.03 there, 0.005 for
the release) with the default readout is, written out:

```bash
--yield-readout null --yield-threshold 0.005 --yield-window 3 --min-user-speech-frames 3 \
--yield-speech-grace-frames 3 \
--start-pad-bias -1.5 --bias-window 10 38
```

These historical results used V4.1 checkpoint-6000 at threshold `0.03`. They compare it
with `--yield-readout either --yield-threshold 0.25 --start-pad-bias 0` on 75 held-out
simulated sessions and 23 AmphionLive recordings.

- Barge-ins stopped within 1.6 s: 85% → 96%, 1.02 → 0.87 s after the user starts.
- Stops on distractors and backchannels: 0.10 → 0.07 per minute of model speech. Both settings also stop three times
  inside the user's own turn, after a reply that started in their pause; that's the right call.
- Recorded turns answered: 78% → 87%. Replies started inside the user's turn: 3.1% → 4.1%.

`--yield-threshold 0.10` trades barge-ins for fewer false stops: 92% within 0.98 s, with 0.02 per minute on
distractors and backchannels.

Checkpoint-10000's yield scores run lower: 0.03 catches 92% of barge-ins there, and 0.10 catches 79%.

How the start bias was chosen: four real delegation sessions (85 user turns, counting short ones like "okay")
replayed into one server under each setting:

| Setting | User turns answered | Unprompted replies | "Bye" replies |
| --- | --- | --- | --- |
| no bias | 13/85 (15%) | 2 | 0 |
| **−1.5, frames 6–38 (v3 default)** | **34/85 (40%)** | **0** | **2** |
| −1.0, frames 6–38 | 34/85 (40%) | 1 | 4 |
| −1.5, frames 8–16 | 33/85 (39%) | 1 | 2 |
| −1.0, frames 8–20 | 29/85 (34%) | 2 | 5 |

A client can override these for one session without a restart:
`{"type": "session.start", ..., "decode": {"start_pad_bias": -1.0, "bias_window": [8, 20]}}` (keys:
`start_pad_bias`, `opening_pad_bias` (batched server), `bias_window`, `yield_window`, `yield_threshold`,
`min_user_speech_frames`; logged and saved in each recording's
`meta.json`). The table above compares the same recording replayed under several settings.

### Interrupting queued speech

The single and batched servers accept `"playback_feedback": true` on `session.start`.
The player receives `audio.end` after the last audio packet and replies with
`playback.drained` and the same string `id` when playback drains or the estimated
text left in a playing reply fits about three seconds of speech. The marker
carries `samples` from the first sound of the reply and `finish_samples` computed from normalized
spoken text. Until then the model can still interrupt the queued reply. A
missing acknowledgement expires after 30 seconds. See the
[frame protocol](../docs/architecture/frontends.md#playback-feedback) for relay
ordering, interruptions and compatibility with older players.

### Voices

The server uses `voices/ts004-reference.wav` by default. The Web preset **Amphion Female** follows
the server's `--voice-ref`. Clients can still select `serena`, `vivian`, `sohee`, `ono_anna`, or `ryan`
by name with `session.start.voice` or AmphionLive's `/live voice`.

To add a named voice, place a 16 kHz mono WAV of 5–10 seconds of clean speech in `voices/` as
`NAME_ref_16k.wav`. The speaker encoder hears at most 10 seconds. For longer recordings it uses
the same middle 62 patches (9.92 seconds) on every run.

### Speed

A frame must take under 80 ms on average. Measured with the defaults:

| Node | Frame loop p50 (while talking) | Talker step (per 160 ms patch) |
| --- | --- | --- |
| A800, AMD EPYC 7763 | 30 ms | 54 ms |
| A100, EPYC 7742 2.25 GHz, busy shared host | ~60 ms | 55–90 ms |

The Thinker's per-frame step and the encoder's chunk step replay from CUDA graphs (the Thinker on a static KV cache
with sdpa attention), so most of the remaining time is Python and kernel launches.

## 5. The SSH tunnel

On the laptop, replace `user@gpu-host` with your SSH destination. The example uses
SSH port 22. Change `-p 22` if your host uses another port.

```bash
ssh -N -o ServerAliveInterval=15 -L 8765:127.0.0.1:8765 -p 22 user@gpu-host
```

Leave this terminal running. The first `8765` is the local port the client uses.
The second is the model server's `PORT` on the remote host.

To check the tunnel with a Q&A call, run the [browser client](../docs/get-started/hosts/web.md#run-it)
from the repository root on the laptop. You only need Node.js for this step.

```bash
node harness/hosts/web/serve.mjs --model ws://127.0.0.1:8765
```

Open the local link printed in the terminal, start a call and ask a question.
End the call before connecting another client to a single-session server.

## 6. The harness on the laptop

The `amphionlive-1` frontends live in `harness/provider/amphionlive1`. This section uses Pi; the other hosts take the
same `frontend` configuration ([hosts](../docs/get-started/hosts)), and the browser client needs no build at all
([web](../docs/get-started/hosts/web.md)).

### Build

Needs Node.js 22.19+ (or 24+), pnpm 9+, and Rust (`cargo`) for the audio engine.

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
pnpm install && pnpm build
pnpm audio:package            # builds the audio engine; the raw-PCM transport this frontend uses needs a recent build
```

The harness runs inside Pi. Pi loads it from `harness/hosts/pi`: check that `~/.pi/agent/settings.json` lists
`"packages": ["<path>/AmphionLive/harness/hosts/pi"]`, or run `pi install ./harness/hosts/pi` once. **Restart Pi
after every rebuild**: it loads the extension at startup.

### Configure the voice frontend

Set the `frontend` field in [your configuration](../docs/reference/configuration.md#config-files-and-lookup-order).
For a new `~/.config/amphionlive/config.json`, create its parent directory first.
To return to the default voice login, remove just the `frontend` field.

```json
{"frontend": {"provider": "amphionlive-1", "websocketUrl": "ws://127.0.0.1:8765"}}
```

To keep your usual setup, put it in another file and start Pi with `AMPHIONLIVE_CONFIG=/path/to/config.json pi` instead.
No API key is needed for this frontend.

### The coding agent (delegation mode)

In delegation mode the model's `delegate` calls go to Pi's own coding agent, which uses Pi's current model. That
model must be reachable from your network. OpenAI/Codex logins fail from some regions with
`unsupported_country_region_territory`; DeepSeek works, for example:

```bash
security add-generic-password -a "$USER" -s pi-deepseek -w '<deepseek api key>' -U      # macOS Keychain
```

then in `~/.pi/agent/auth.json` add

```json
"deepseek": {"type": "api_key", "key": "!security find-generic-password -ws 'pi-deepseek'"}
```

and choose the model in Pi with `/model`, or set `"defaultProvider": "deepseek", "defaultModel": "deepseek-flash"`
in `~/.pi/agent/settings.json`. Check with `pi auth check --provider deepseek` (prints `ready`). The env var
`DEEPSEEK_API_KEY=... pi` also works.

### Use

Start `pi` in the project you want to work on, then:

| In Pi | |
| --- | --- |
| `/live` (Ctrl+Shift+L) | voice on / off |
| `/live mode` | Show delegation mode. For voice-only Q&A, open the [browser client](../docs/get-started/hosts/web.md#run-it). |
| `/live voice` | pick a voice: a new voice session with it. Typed: `/live voice ryan`. |
| `/live status` | which frontend and endpoint this Pi uses, e.g. `AmphionLive · amphionlive-1 (ready) · ... · duplex-websocket · ws://127.0.0.1:8765` |
| `/live mute`, `/live ptt on` | mute the microphone; push-to-talk (F8) |
| `/live text off` | stop sending what you type in Pi's editor to the model (on by default while voice is on) |

`/live voice` lasts until Pi exits. Use `/live config voice <name>` to save your choice.
Each session starts with an empty context.

Echo cancellation and noise suppression on the Mac normally keep the model's own voice out of the microphone, so
laptop speakers work. If the model starts answering itself (repeating its own last line), noise suppression was
off: use headphones.

## 7. Recordings and debugging

The **single-session server** saves each call in `runs/recordings/<YYYYmmdd-HHMMSS>_<mode>/`
under `model_serving/` by default. Use `--record-dir ''` to disable recording.

The **batched server** starts with [recording](amphionlive1/recording.py) off. To enable it,
create a writable directory and pass its path with `--record-dir PATH`.
Recording is mandatory once enabled. If storage is unavailable or free space drops below
`--record-min-free-gb` (100 GB by default), the server rejects new calls with
`recording_unavailable` before `session.ready`. Add `--record-stereo` for the stereo mix.

| File | Contents |
| --- | --- |
| `user_16k.wav` | Microphone audio as received by the server |
| `assistant_48k.wav` | The model's speech |
| `stereo_48k.wav` | User on the left and model on the right. Optional on the batched server. |
| `events.jsonl` | Timestamped events, including replies, yields, tool calls and text inputs |
| `frames.jsonl` | One row per 80 ms frame, including the selected token, pad margin and yield probability |
| `meta.json` | Mode, voice, checkpoint and decoding settings |

To inspect a completed call, set `session` to its directory and check the event times
alongside the frame trace. These files can contain speech, typed input and tool results.

```bash
session=/path/to/recorded-session
cat "$session/meta.json"
tail -n 10 "$session/events.jsonl"
tail -n 5 "$session/frames.jsonl"
```

## 8. Session behavior

- Choose `mode: "qa"` for direct answers or `mode: "delegation"` to make tools available.
- To correct something the model heard, send typed text with `input.text` and `role: "user"`. It reaches the
  model as `[USER TEXT #n]`.
- Select the system prompt language with `prompt_language`.
- Use `--memory-tool` only with a client that handles memory requests.

## 9. Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| `setup_env.sh`: `CondaToSNonInteractiveError` | an older copy of the script: it now creates the env from conda-forge. Or run the two `conda tos accept ...` commands it prints. |
| `setup_env.sh`: pip keeps retrying a host (`NameResolutionError`, `Retrying ...`) | the node's pip config (`pip config list`) names an index it can't reach: `PIP_CONFIG_FILE=/dev/null bash scripts/setup_env.sh`, or set your mirror with `PIP_INDEX_URL=...`. |
| `check_env.py`: transformers without Qwen3.5 | transformers older than 5: reinstall with `-c constraints.txt`. |
| `check_env.py`: CUDA GPU fails | Run `nvidia-smi` on the GPU node and check which devices are visible to the serving process. In its conda environment, run `python -c "import torch; print(torch.version.cuda, torch.cuda.get_device_name(0))"` to check the PyTorch build and CUDA initialization. If initialization reports an insufficient driver, update the NVIDIA driver for that GPU. |
| `dots.tts source not found` | `third_party/dots.tts` is missing: run `scripts/setup_env.sh`, or clone it at `b65ca71` and set `AMPHIONLIVE_DOTS_SRC=<clone>/src`. |
| `missing checkpoint files` | Point `CKPT` or `--checkpoint` at the directory containing the weights. Keep each [Hub snapshot](#the-checkpoint) separate from [native checkpoints](#native-amphionlive-training-checkpoints). |
| Out of GPU memory while loading or during a call | Check free VRAM on the chosen GPU and try the [single-call settings](#choose-settings-for-your-gpu). Fewer concurrent sessions, a smaller model or a quantized Talker can reduce the peak. |
| `AmphionLive-1.0 server did not get ready in time` or connection refused | Check the tunnel and the server log. The model may still be loading. |
| `AmphionLive-1.0 server refused the session: another session is running` | Close the other client or start another instance of the single-session server. |
| `AmphionLive-1.0 server closed the connection` | Check the server log for a crash or restart. |
| You hear the default ChatGPT voice | Pi found no frontend config: check `~/.config/amphionlive/config.json`; `/live status` must name `amphionlive-1`. A session started before the config took effect keeps its frontend: `/live` off and on. |
| `Realtime API key is missing` | AmphionLive older than main: pull and rebuild. |
| `/live mode qa` leaves Pi in delegation mode | Pi always delegates. Use the [browser client](../docs/get-started/hosts/web.md#run-it) for voice Q&A. |
| Choppy or late speech | the stats (`input_lag_ms`) and the log's `packet_to_frames` / `collect` lines: above ~300 ms the node is too slow. Use `--talker process` and `--cpu-threads 4` (the defaults), or a node with a faster CPU. |
| `[talker] reply N: ... slow steps` with multi-second steps | dots recompiled during a reply. Restart with `TORCH_LOGS=recompiles` in the environment; the log names the guard that failed. |
| `OAuth refresh failed ... unsupported_country_region_territory` | Pi's coding agent can't reach OpenAI: switch it to DeepSeek (section 6). |
| The model answers itself / repeats its own last line | its voice reaches your microphone: headphones, or turn macOS noise suppression on. |
| `[paste #1]` in a delegation you didn't paste | text typed in Pi's editor goes to the model while voice is on: `/live text off`. |

## 10. Code map

| File | Role |
| --- | --- |
| `amphionlive1/server.py` | WebSocket server: one session at a time, voices, per-session settings, stats, `SessionRecorder` |
| `amphionlive1/engine.py` | `LiveDuplexSession`: the frame loop (one Thinker step per 80 ms of microphone audio, the yield window, the gated start bias, typed text and agent notices read between frames, tool calls); `GraphedThinker` (static cache + CUDA graph) |
| `amphionlive1/live_encoder.py` | streaming Nemotron encoding: mel frames as their audio arrives, cache-aware chunks, CUDA graphs |
| `amphionlive1/talker.py` | dots.tts reply by reply (`DotsTurn`, `TalkerWorker`), inline or in its own process (`ProcessTalker`), warm-ups |
| `amphionlive1/checkpoint.py` | Checkpoint format detection, file validation and metadata |
| `amphionlive1/model.py` | Model loading, LoRA merging and Talker selection |
| `amphionlive1/run_settings.py` | Training settings and serving overrides |
| `amphionlive1/layout.py` | [prompt profile selection](config/README.md), frontend contract validation, message formatting |
| `amphionlive1/encoder.py` | the Nemotron encoder (NeMo) |
| `amphionlive1/decode_presets.py` | the tuned decode settings per checkpoint family (`--decode-preset`) |
| `config/model.yaml` | base-model paths and architecture |
| `tuning/` | decode tuning for a new checkpoint: traces, scoring, the selection rule ([tuning/README.md](tuning/README.md)) |
| `scripts/` | `setup_env.sh`, `check_env.py`, `start_server.sh`, `stop_server.sh` |
| `amphionlive1/batched_server.py`, `amphionlive1/recording.py` | Batched sessions, recording storage checks and per-call files |

### WebSocket protocol

JSON text messages for control, binary messages for audio. The microphone is the model's clock: a frame runs when
its audio has arrived, so audio must keep flowing (AmphionLive sends silence while muted).

| Direction | Message | Fields |
| --- | --- | --- |
| client → server | `session.start` (first) | `mode: "qa" \| "delegation"`, `memories` (saved notes), `voice`, optional `decode` overrides |
| server → client | `session.ready` | `mode`, `input_sample_rate` 16000, `output_sample_rate` 48000, `frame_ms` 80; or `error` |
| client → server | binary | microphone audio, PCM16 LE mono 16 kHz, any packet size |
| client → server | `input.text` | `role: "user"` (typed text, as `[USER TEXT #n]\n...`) or `"tool"` (agent notices: `progress\n...`, `result done\n...`, `result failed`, `result stopped`), `text` |
| client → server | `session.update` | batched server: `session_tools` (with `without_tools`) and/or `voice` (`default`: the server's own voice, or a voices-dir name) or `voice_sample` (base64 16 kHz PCM16, 1.5-12 s) change the call without hanging up; `session.ready` `session_update` lists what this call can change. An invalid one gets `error` code `session_update_invalid` (not fatal); the single-session server answers `session_update_unsupported` |
| server → client | `session.updated` | `session_tools` (names) or `voice` (`clone`, `default` or the reference's name), `frame`: the change took effect. New tools come at a quiet point, after `session.continued` reason `tools_changed`; a new voice between replies |
| server → client | binary | speech, PCM16 LE mono 48 kHz, one 160 ms patch per message |
| server → client | `user.text` | With `--user-asr`, partial `delta` updates followed by `final: true` and `text` |
| server → client | `reply.started`, `reply.text` (`delta`), `reply.done` (`reason`, `text`) | the reply being spoken |
| server → client | `yield` | you cut in and the talker stopped: drop queued speech |
| server → client | `tool_call` | `name`, `arguments`, `text` (raw `<tool_call>`), optional `delegate_text_source: "qwen_asr"` for a selected transcript |
| server → client | `stats` | `frame`, `backlog_frames`, `input_lag_ms`, `frame_ms_p50`, `frame_ms_max`, every 2 s |
| client → server | `session.end` | |

When `session.ready` advertises `agent_event_queue`, the gateway can include
`agent_event: {"call_id": "...", "kind": "progress" | "result"}` on a tool input
for a delegation. Use the validated `conversation.call_id` from the original
delegation. The gateway's `ConversationRuntime.agent_voice_input` constructs
the frame after the agent response is accepted. A result supersedes unread
progress for that call and is accepted once per voice session. Tool inputs
without `agent_event` use their existing delivery path.

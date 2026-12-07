# AmphionLive-V1 model server

Serve AmphionLive-V1 (the FlexiSLM full-duplex speech model) live, and talk to it through your microphone from any
AmphionLive host: Pi, Claude Code, Codex CLI, DSH or the browser client.

The model runs as a WebSocket service on a GPU node. The harness runs on your laptop and reaches it through an SSH
tunnel. You talk and it talks back, at the same time: it listens while it speaks, stops when you interrupt, and in
delegation mode hands coding work to your coding agent and tells you what the agent found.

This directory serves the model; it does not train it. The training code for AmphionLive-V1 will be published on a
dedicated training branch of this repository (in preparation).

> **Changing the shared H20 deployment (from 2026-11-24): cold-start and verify first, then switch.**
> The H20 serves users all day. Nothing that can affect its availability (restart, switch, config, deploy) happens
> without the owner's explicit approval in the conversation first. Before you replace the model, its config or launch flags:
> 1. Take the lock: write who / what / start / rollback to `/data2/livecode-duplex/operations/CHANGE-LOCK`; if the file
>    exists, stop and talk to its owner.
> 2. Start the candidate from a new `releases/` directory on a spare port (for example 8790) while production keeps
>    serving; wait for `/status` ready and verify it there: QA and delegation smoke calls, the interruption matrix against
>    the production baseline (same harness), the instance's real config.
> 3. If the GPU cannot hold both (a single V4.2 checkpoint takes about 58 GiB, two about 76 GiB of 97 GiB), do not push
>    production out to try: verify on another GPU host, or switch in an announced maintenance window.
> 4. Switch once, check real public calls, and roll back at the first failure; never restart production repeatedly.
>
> The full rules, with rollback commands, are in the liveCode repository: `deployment/duplex-h20/SWITCHING.md`. Why: on
> 2026-11-24 a dual-checkpoint release was switched straight onto production and restarted three times; calls failed
> with a model-unavailable error for about 15 minutes.

```text
 laptop (macOS)                                              GPU node
 ┌──────────────────────────────────────┐   ssh -L 8765      ┌──────────────────────────────────────────────┐
 │ AmphionLive host (amphionlive-1)   │ ─────────────────▶ │ amphionlive1.server         127.0.0.1:8765 │
 │  mic ─ echo-cancelled PCM16 16 kHz ──┼── binary frames ──▶│  Nemotron encoder (streaming, CUDA graph)    │
 │  speaker ◀─ PCM16 48 kHz ────────────┼◀── binary frames ──│  MiMo Thinker, 1 step / 80 ms (CUDA graph)   │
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
[8. Behaviour](#8-what-to-expect-from-checkpoint-4000) · [9. Troubleshooting](#9-troubleshooting) ·
[10. Code](#10-code-map)

Further reading: [batched engine](../docs/models/amphionlive1/batched-engine.md) ·
[long sessions](../docs/models/amphionlive1/long-session.md) ·
[conversation runtime](../docs/models/amphionlive1/conversation-runtime.md)

## Quick start

On the GPU node:

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive/model_serving
# Download the checkpoint, encoder and Talker, then edit config/model.yaml (section 3).
CKPT=/path/to/checkpoint bash scripts/setup_env.sh  # Python env at ./.env: 10-20 min, once
conda activate ./.env
CKPT=/path/to/checkpoint bash scripts/start_server.sh
tail -f runs/server_$(hostname)_8765.log        # wait for "listening on ws://127.0.0.1:8765" (5-15 min)
```

On the laptop:

```bash
ssh -N -L 8765:127.0.0.1:8765 -p <ssh port> <user>@<gpu node>     # leave it running
cd AmphionLive && pnpm install && pnpm build && pnpm audio:package
echo '{"frontend": {"provider": "amphionlive-1", "websocketUrl": "ws://127.0.0.1:8765", "voice": "serena"}}' \
  > ~/.config/livecode/config.json
pi                                               # then type /live and talk
```

The rest of this guide explains each step.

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

## 1. The GPU node

| Need | |
| --- | --- |
| GPU | One NVIDIA GPU visible to PyTorch. Choose the model and precision for your [available VRAM](#choose-settings-for-your-gpu). |
| CPU | the frame loop is bound by Python and kernel launches, so CPU speed matters more than GPU speed (see [speed](#speed)). Any recent server CPU works; 4 free cores are enough. |
| Disk | ~15 GB for the environment, ~30 GB for the base models, plus the checkpoint (~27 GB). |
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

`scripts/setup_env.sh` builds everything from nothing into a conda environment (Python 3.12):

```bash
bash scripts/setup_env.sh                    # at ./.env
bash scripts/setup_env.sh /data/envs/flexislm-serve      # anywhere else
CONDA=/opt/miniconda3/bin/conda bash scripts/setup_env.sh  # if conda is not on PATH
```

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
python scripts/check_env.py --checkpoint /path/to/checkpoint-4000
```

It checks Python, CUDA, the Python packages, the frontend contract, the model paths in `config/model.yaml`,
and the checkpoint files. Pass `CKPT=/path/to/checkpoint` to `setup_env.sh` to check a merged export
with its bundled Thinker.

## 3. Models

### The checkpoint

To serve an AmphionLive 1.0 [Hugging Face export](https://huggingface.co/AmphionLive), download it and
pass the local directory to either server:

```bash
hf download AmphionLive/AmphionLive-1.0-9B --local-dir /data/models/amphionlive-9b
python -m amphionlive1.batched_server --checkpoint /data/models/amphionlive-9b --config config/model.yaml
```

The merged Hugging Face exports bundle the BF16 Thinker, its tokenizer and chat template,
`audio_proj.safetensors`, `heads.safetensors`, and `duplex_config.json`. The Thinker can be a single
`model.safetensors` or a sharded model with `model.safetensors.index.json`. Download the full snapshot.
The server takes the Thinker and tokenizer from `--checkpoint`. Set `encoder_path` to the Nemotron
`.nemo` file and `dots_path` to the [shared TS004 Talker](https://huggingface.co/AmphionLive/AmphionLive-1.0-Talker).
Set `talker_bridge: false` for TS004. The Talker README gives peak GPU and host memory by checkpoint.

For earlier Hub exports with `lora.safetensors`, set `mimo_path` to the matching local Thinker backbone.
Use `XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B`, `Qwen/Qwen3-4B`, `Qwen/Qwen3-1.7B`, or
`Qwen/Qwen3-0.6B`, respectively. For dense Qwen3 the server adds the training audio tokens and loads
MiMo's chat template. For offline adapter serving set `mimo_template_tokenizer` to the local MiMo model
or tokenizer directory. Adapters merge at startup with rank 64 and alpha 32 by default.
Both export formats use the V5.1 frontend defaults, with overrides from `duplex_config.json` and serving
flags. Restart to switch Hub checkpoints.

The fine-tuned FlexiSLM checkpoint is a directory (for example `checkpoint-4000/`) with:

| File | What |
| --- | --- |
| `lm.pt` | the Thinker (MiMo text stack), ~18 GB |
| `audio_proj.pt` | the projector from encoder frames to Thinker embeddings |
| `heads.pt` | the user-channel fusion and the yield head |
| `bridge.pt` | the Thinker → talker bridge |
| `dots_core.pt` | the talker (dots.tts), ~9 GB |
| `dots_tokenizer/`, `trainer_state.pt` | not read by the server |
| `duplex_config.json` | the frontend contract it was trained on, its talker delay and (LoRA checkpoints) the adapters' rank, alpha and base |

LoRA checkpoints (V4.1 on) hold `lora.pt` (the Thinker's adapters) in place of `lm.pt`. The server merges the
adapters into the base they were trained on when it loads: `duplex_config.json` names it (`init_from`: an ASR
LoRA checkpoint whose own base is MiMo as released, or a Stage-3 checkpoint's `lm.pt`). A copied checkpoint
whose base path does not exist on this machine needs `--thinker-base pretrained` (or `--thinker-base
/path/to/lm.pt`). Checkpoints trained without speech (V4.1) have no `bridge.pt` or `dots_core.pt`: dots.tts then
speaks as released, reading the reply text with a zero bridge, unless `--talker-from` names another checkpoint
whose talker to use.

Tool calls come in two orders, read from `duplex_config.json`:
- **Call first (V4.1).** The reply's call is written on its decision frame, before its first word. The server writes
  the whole call within that one frame, so a delegation reply's speech waits for it: about 1.1–1.7 s for a
  34-token call.
- **Speak first (`fused_call_after_reply`, V4.2 on).** The call follows the reply's words as a tool-only message.
  The server writes it while the reply keeps speaking.

In both orders the talker allocates a reply at its decision frame. The interleave prefix and first text token
are decoded together, matching V2 serving; the prefix is not prefilled separately before the first word.

### The base models

The shared frozen speech encoder is required for all checkpoint formats. The merged Hub releases use
the shared TS004 Talker and supply their own Thinker. The following legacy setup uses MiMo as the base
Thinker and the public dots.tts SOAR Talker. Download the required assets with the Hugging Face CLI
(`pip install -U "huggingface_hub[cli]"` if `hf` is missing):

```bash
hf download XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B --local-dir /data/models/MiMo-V2.6-Distill-Qwen-9B     # ~18 GB
hf download nvidia/nemotron-3.5-asr-streaming-0.6b --local-dir /data/models/nemotron-3.5-asr-streaming-0.6b  # ~5 GB
hf download dots-studio/dots.tts-soar --local-dir /data/models/dots.tts-soar                         # ~5 GB
```

Then set the paths in `config/model.yaml` (the encoder path is the `.nemo` file inside its folder):

```yaml
mimo_path: /data/models/MiMo-V2.6-Distill-Qwen-9B
encoder_path: /data/models/nemotron-3.5-asr-streaming-0.6b/nemotron-3.5-asr-streaming-0.6b.nemo
dots_path: /data/models/dots.tts-soar
```

The rest of `config/model.yaml` is the architecture the checkpoint was trained with; leave it as it is. If the
models are already on shared storage, point at those copies instead of downloading.

Serving defaults to `encoder_prime_frames: 76`, including with older model YAML files. This gives the frozen
speech encoder 6.08 seconds of synthetic silence once at model load. Each call starts from a private copy of
that state. The first microphone frame reaches the Thinker on its usual clock. Both streaming servers support
this setting. Whole-file inference uses the same prefix and discards its output frames.
Set `encoder_prime_frames: 0` for cold-start comparisons. Use an even frame count to preserve the encoder's two-frame chunk alignment. When live captions are enabled
alongside priming, captions run a second streaming encoder pass with the same weights and the original cold
initial state. Measure capacity with captions enabled before sizing a deployment.

### Post-reply idle pause

After an audible reply ends, the server waits for the queued audio to finish and for three seconds of microphone
silence. It then pauses encoder and Thinker steps. The microphone stream stays open. WebRTC VAD wakes the
session on speech, with up to 160 ms of pre-roll and a reset to the configured encoder cache. The feature runs
in both serving modes. Use `--no-idle-pause` to leave inference running through silence.

### V4.1 checkpoint-6000 on SRIBD

For a deployment on our shared server, use the `v4.1-serving` branch in your own checkout and run on
an allocated GPU node with `/F00120260003` mounted. The checkpoint and base models already exist there;
use [config/model.sribd-v4.1.yaml](config/model.sribd-v4.1.yaml).

| Artifact | Existing server path |
| --- | --- |
| V4.1 main checkpoint-6000 | `/F00120260003/flexislm_project/jiaqi/checkpoint_outputs/train_duplex_streaming_ml_alldata_v4_1/checkpoint-6000` |
| MiMo base | `/F00120260003/flexislm_project/model/MiMo-V2.6-Distill-Qwen-9B` |
| Nemotron encoder | `/F00120260003/flexislm_project/Duplex/model/nemotron-3.5-asr-streaming-0.6b/nemotron-3.5-asr-streaming-0.6b.nemo` |
| dots.tts base (tokenizer, vocoder, speaker encoder) | `/F00120260003/flexislm_project/model/dots.tts-soar` |
| Trained V2 checkpoint-14000 Talker | `/F00120260003/flexislm_project/jiaqi/checkpoint_outputs/train_duplex_streaming_ml_alldata_v2/checkpoint-14000` |

The shared configuration sets `thinker_base: pretrained`, matching this checkpoint's LoRA, and pins
`talker_from` to V2 checkpoint-14000 (`bridge.pt` and `dots_core.pt`). Missing donor files fail loading rather than
falling back to released dots.tts. It also records the
37-frame fusion window, header mode and one-frame speech delay. The server automatically uses yield threshold
**0.005** (the AmphionLive-1.0 release setting; V4.1 checkpoint-6000 was tuned at 0.03), window **3**, a three-frame speech gate and **real** readout.

From your checkout's `model_serving/`, reuse the existing server environment and dots source:

```bash
# Choose your allocated GPU and a free port.
export GPU=0 PORT=8765
export PY=/F00120260003/flexislm_project/jiaqi/envs/fslm-stream/bin/python
export CKPT=/F00120260003/flexislm_project/jiaqi/checkpoint_outputs/train_duplex_streaming_ml_alldata_v4_1/checkpoint-6000
export FLEXISLM_DOTS_SRC=/F00120260003/flexislm_project/jiaqi/flexislm-serve/third_party/dots.tts/src
export LD_LIBRARY_PATH=/F00120260003/flexislm_project/miniconda3/envs/duplex/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}

CUDA_VISIBLE_DEVICES="$GPU" "$PY" scripts/check_env.py \
  --checkpoint "$CKPT" --config config/model.sribd-v4.1.yaml
bash scripts/start_server.sh --config config/model.sribd-v4.1.yaml
```

The check should print `all good`. The launcher prints the log path; wait for `listening on ws://127.0.0.1:PORT`
before connecting. The SSH tunnel and client connection are described in section 5 below. These shared paths
were checked on 2026-11-16; the runtime check verifies access and packages on the GPU node you actually use.

### V4.1 checkpoint-6000 on COS

The verified inference package is in `ap-guangzhou` under
`cos://<private-bucket>/livecode/` (request the bucket name privately):

| Artifact | Key under `livecode/` |
| --- | --- |
| Checkpoint and saved training config | `checkpoint-6000-v4.1/` |
| Thinker base | `weights/MiMo-V2.6-Distill-Qwen-9B/` |
| User-audio encoder | `weights/nemotron-3.5-asr-streaming-0.6b/` |
| dots.tts base (tokenizer, vocoder, speaker encoder) | `weights/dots.tts-soar/` |
| Trained V2 checkpoint-14000 Talker | `talker-v2-14000/` (`bridge.pt`, `dots_core.pt`, provenance) |
| AmphionLive serving source package | `AmphionLive-v4.1-serving.tar.gz` |
| Portable model paths | `model-v4.1-6000.yaml` |
| SHA256/CRC64 inventory | `manifest-v4.1-6000.json` |
| Restore instructions | `RESTORE-v4.1-6000.md` |

Download the checkpoint, `weights/`, `talker-v2-14000/` and portable YAML into `model_serving/`, preserving their relative layout.
This LoRA applies directly to released MiMo; the portable YAML sets `thinker_base: pretrained` and
`talker_from: talker-v2-14000`. The same portable settings are in
[config/model.cos-v4.1.yaml](config/model.cos-v4.1.yaml). V4.1 has no saved speech weights, so this explicit
donor is required to use the selected trained Talker. From
`model_serving/`, after installing the serving environment:

```bash
CKPT="$PWD/checkpoint-6000-v4.1" bash scripts/start_server.sh --config "$PWD/model-v4.1-6000.yaml"
```

`--decode-preset auto` selects threshold **0.005** (the release setting since 2026-12-04; V4.1's tuning was 0.03), window **3**, three-frame speech gate and start bias
**−1.5** in frames **10–38**; `--yield-readout auto` selects **null** (V4.1 on). Explicit flags override the preset.
The base package was verified by size and whole-file COS CRC64 on 2026-11-16; the V2-14000 donor and
updated deployment package were added on 2026-11-17. `manifest-v4.1-6000.json` records the current files,
sizes and checksums. This is an inference checkpoint; its completion marker records no optimizer states.

## 4. Run the server

### Start, check, stop

```bash
CKPT=/path/to/checkpoint-4000 bash scripts/start_server.sh                    # port 8765, GPU 0
CKPT=/path/to/checkpoint-4000 PORT=8766 GPU=1 bash scripts/start_server.sh    # another port / GPU
CKPT=/path/to/checkpoint-4000 bash scripts/start_server.sh --start-pad-bias 0 # extra flags go to the server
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

The defaults are the AmphionLive-1.0 release settings (the H20 production launcher), so a first deployment needs no
behaviour flags. Changed on 2026-12-06 (both servers unless noted):

| Flag | Old default | New default |
| --- | --- | --- |
| `--yield-readout auto` | `real` | `null` for a null-state yield head (V4.1 on), else `real` |
| `--force-reply-after` | `0` batched, `2.5` single-session | `1.6` |
| `--force-result-after` | `0` (off) | `1.5` |
| `--speech-delay-frames` | `auto` (checkpoint: 1 for the Hub exports) | `0` (`auto` still reads the checkpoint) |
| `--talker-trim-lead-ms` | `160` with run-ahead | `0` (no trimming) |
| `mac/export_hf_mlx.py --yield-readout` | `real` | `null` |
| Mac MLX `force_reply_after` / `force_result_after` | `0` / `0` | `1.6` / `1.5` |

Unchanged and already equal to production: `--decode-preset auto` (v4.1 for the releases: threshold 0.005, window 3,
speech gate 3, grace 3, start bias −1.5 in 10–38), `--hold-tool-while-speaking-ms 600`, `--talker-run-ahead-ms 1000`,
`--reply-overlap queue`, `--reply-gap-ms 200`, `--idle-pause`, no `--continuation`, `--prompt-language en`.

Still off by default although H20 turns them on: `--batched-dots` and `--batched-dit` (batched server only). They are
throughput settings for many concurrent replies, not part of the conversational behaviour. `--batched-dit` reserves
about 1.07 GB per `--dit-rows` row (8.6 GB at the default 8) in each Talker process. It also misses the equivalence
tolerance against the per-row path ([batched engine 8.1](../docs/models/amphionlive1/batched-engine.md)). Neither
flag has had an output-equivalence and memory smoke on all four release sizes in this repository yet.

| Flag | Default | What it does |
| --- | --- | --- |
| `--decode-preset auto` | auto | `v3` or `v4.1` (above), or name one to use it whatever the checkpoint. |
| `--start-pad-bias -1.5 --bias-window 6 38` | v3 (v4.1: `-1.5`, `10 38`) | The model sometimes misses the moment to start replying after you stop talking (it wanted to, by a small margin, and stays silent). This lowers the "stay silent" logit by 1.5, only 0.5–3 s after your speech ends (microphone energy) and only until a reply starts. `--start-pad-bias 0` turns it off. |
| `--force-reply-after 1.6` | on | When you have spoken (WebRTC VAD, at least 0.4 s while no reply plays) and 1.6 s of silence follow without a reply, the next token is forced to `<|im_start|>`; the model still writes the reply. It catches turns the start bias cannot: V4.2 checkpoint-4000 never answers 「你帮我写个贪吃蛇的小游戏在这个网站」 (it waits for the phrase to go on) and answers it this way once you stop (2.5 s until 2026-12-05, 1.6 s since). Forced starts carry `"forced": true` on `reply.started` and in the frame trace. `0` turns it off; `decode` can set it per session. |
| `--prompt-language zh` | `en` | Select the system prompt language for new calls. A client may set `prompt_language` to `en` or `zh` in `session.start`. The server echoes the selection in `session.ready`. Both Q&A and delegation support this setting. |
| `--memory-tool` | off | Include the `memory` tool in delegation prompts. Batched QA can also expose it when `--qa-assistant-prompt` is enabled. Explicit `without_tools` exclusions still apply to delegation calls, except `delegate` (below). This flag controls tool availability in the prompt. |
| `--opening-pad-bias` | off | Batched server only. A stronger start bias (e.g. `-3.5`) used instead of `--start-pad-bias` until the session's first reply, then the usual bias. A lone opening "hello" otherwise waits 6–12 s for an answer; on 13 replayed calls `-3.5` brought the first reply to 2.5–3.1 s without changing later turns (a whole-call `-3.5` tripled the replies of a 70 s call). Side effect: a long pause inside the opening sentence can draw an "ok, go on". |
| `--yield-window 3 --yield-threshold 0.25` | v3 (v4.1 and the AmphionLive-1.0 release: `3`, `0.005`) | Stop talking (yield) when the combined yield probability of the last 3 frames, 1 − Π(1 − p), reaches the threshold. |
| `--yield-readout auto` | `null` (V4.1 on), else `real` | V4.1's yield head also has a learned null state for the Thinker's, read in training on dropped frames. On text-writing frames `null` reads it instead of the Thinker state (which hides interruptions while the reply is written) and `either` takes the larger of the two probabilities; other frames always read the Thinker state. Release 9B fine-tune, FDB v1.5, null vs real: interruptions 183/191 vs 187/197, backchannel false yields 2/98 vs 3/97, stop while writing text 1.08 vs 1.14 s. A typed barge-in during text writing has no user audio, so `null` misses it; `either` covers it. |
| `--min-user-speech-frames 0` | v3 (v4.1: `3`) | A stop needs this many 80 ms blocks of user speech (microphone energy, one quiet block tolerated), like a VAD cascade's barge-in; a cough or a short word does not cut the reply. V4.1's low threshold relies on it: without it, false stops more than double. |
| `--yield-speech-grace-frames 0` | v3 (v4.1: `3`) | Keep confirmed user speech valid within the same reply for up to this many additional 80 ms frames. A fresh score must still cross the yield threshold. Explicit `0` disables the grace period. |
| `--talker-from`, `--thinker-base` | off | Another checkpoint's talker, and the base a LoRA checkpoint merges into ([The checkpoint](#the-checkpoint)). |
| `--talker-initial-silence-patches` | `1` | The talker uses one internal silent patch as soon as stable text is available. Set to `2` for two patches or `0` to disable preroll. Playback starts after preroll. Applies to single-session and batched serving. |
| `--reply-overlap` | `queue` | A reply that starts while the previous one is still speaking (a tool result arrived, or the model added a second reply) waits: the previous reply says the rest of its text, then the new one speaks. `cut` stops the previous reply at once, as before, which the user hears as a sentence cut off and often said again. A barge-in (yield) still stops everything. Single-session and batched serving.  A reply the user talked over is cut instead, as a barge-in would, since the new reply answers them. |
| `--reply-gap-ms` | `200` | The silence between a finished reply and the queued one after it. |
| `--talker-run-ahead-ms` | `1000` | The process or batched Talker may synthesize up to this many milliseconds ahead of the Thinker when text is ready. The player can start after buffering 100 ms, and the engine reports the end of speech on its original frame. Set `0` to pace synthesis on the Thinker clock and use the player’s 200 ms default. |
| `--talker-trim-lead-ms` | `0` | Limit how much leading quiet the Talker can trim from each reply (`0`: none, the release setting; `160` was the default before 2026-12-06). The trimmer keeps up to 20 ms before the first detected sound in its packet. |
| `--speech-delay-frames` | `0` | Extra Thinker frames before a reply's first Talker patch is due. `0` starts on available text (the release setting); `auto` reads the checkpoint's training setting (1 for the Hub exports). |
| `--force-result-after` | `1.5` | Seconds after a backend's final result (`result done` / `result failed`) is read with no reply playing and the user quiet, after which a reply is forced to start (the model still writes it), so a result is never read in silence. `0` turns it off. |
| `--force-yield-after` | `0` (off) | Seconds of the user talking over a speaking reply (short pauses allowed) after which the reply stops as a barge-in even when the yield score stays low, as ckpt-6000's often do. Off unless set (for example `3`). |
| `--hold-tool-while-speaking-ms` | `600` | A backend event (the agent's progress or result) that arrives while the user is talking waits until they have been quiet this long (at most 6 s), so the model reads the user's words first instead of answering the event and dropping them. `0` reads events at once. Single-session server only. |
| `--talker process` | on | dots runs in its own process on the same GPU, beside the 80 ms frame loop. `inline` is simpler but needs a fast CPU. |
| `--cpu-threads 4` | on | torch CPU threads per process. One thread per visible core (often 100+) burns a container's CPU quota and throttles the frame loop. Applied before the warm-up: compiled code records the thread count, and a later change recompiles it live. |
| `--dots-optimize` | on | dots' compiled fast path. Needed for real time. |
| `--talker-cache-prefix` | off | With `--batched-dots`, prefill the fixed streaming TTS prefix into each row before serving. Each reply can process its first text token with the decode graph. |
| `--talker-llm-quantization` | `none` | `nf4` packs the Talker decoder's attention and MLP weights on GPU load, with BF16 compute. Install `bitsandbytes` in the CUDA serving environment (tested with 0.49.2). Benchmark first audio on the target GPU when choosing this memory-saving mode. |
| `--voice-ref`, `--voices-dir` | `voices/serena_en_ref_16k.wav`, `voices/` | The default voice, and where named voices live. |
| `--record-dir` | `runs/recordings` | Every session is recorded (section 7). `--record-dir ''` turns it off. |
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

Against `--yield-readout either --yield-threshold 0.25 --start-pad-bias 0`, on 75 held-out simulated sessions and 23
LiveCode recordings:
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
| **−1.5, frames 6–38 (default)** | **34/85 (40%)** | **0** | **2** |
| −1.0, frames 6–38 | 34/85 (40%) | 1 | 4 |
| −1.5, frames 8–16 | 33/85 (39%) | 1 | 2 |
| −1.0, frames 8–20 | 29/85 (34%) | 2 | 5 |

A client can override these for one session without a restart:
`{"type": "session.start", ..., "decode": {"start_pad_bias": -1.0, "bias_window": [8, 20]}}` (keys:
`start_pad_bias`, `opening_pad_bias` (batched server), `bias_window`, `yield_window`, `yield_threshold`,
`min_user_speech_frames`; logged and saved in each recording's
`meta.json`). Replaying one recording under several settings is how the table above was made
(`tools/live_replay_check.py`, section 7).

### Voices

`voices/` holds five reference recordings, picked by name per session (LiveCode's `/live voice`):
`serena`, `vivian`, `sohee`, `ono_anna` (English, female) and `ryan` (English, male). The default is `serena`. To add a
voice, drop a 16 kHz mono WAV of 5–10 s of clean speech into `voices/` as `NAME_ref_16k.wav`. Voices the model was
not trained with work, but the trained five sound most natural. The speaker encoder hears at most 10 s: of a longer
recording (the `voice_ref` of a release, a cloned voice up to 12 s) it hears the 62 patches (9.92 s) in the middle,
the same every time, so one recording is one voice across restarts and replays.

### Speed

A frame must take under 80 ms on average. Measured with the defaults:

| Node | Frame loop p50 (while talking) | Talker step (per 160 ms patch) |
| --- | --- | --- |
| A800, AMD EPYC 7763 | 30 ms | 54 ms |
| H20, Xeon Platinum 8558 | 27 ms | 52 ms |
| A100, EPYC 7742 2.25 GHz, busy shared host | ~60 ms | 55–90 ms |

The Thinker's per-frame step and the encoder's chunk step replay from CUDA graphs (the Thinker on a static KV cache
with sdpa attention), so most of the remaining time is Python and kernel launches.

## 5. The SSH tunnel

From the laptop, keep this running while you use LiveCode:

```bash
ssh -N -o ServerAliveInterval=15 -L 8765:127.0.0.1:8765 -p <ssh port> <user>@<gpu node>
```

The local port (first 8765) is what LiveCode connects to; the second is the server's `PORT`. With a password login,
install your key once (`ssh-copy-id -p <port> <user>@<node>`) so the tunnel can reconnect. A recreated container has
a new host key: `ssh-keygen -R "[<host>]:<port>"`.

Check the tunnel and the server without LiveCode (needs `websockets`, `numpy`, `soundfile` on the laptop):

```bash
python tools/live_replay_check.py some_16k_mono.wav ws://127.0.0.1:8765 qa
```

It prints `session.ready`, then each reply as it happens, and per reply whether the speech kept up with real time.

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

`~/.config/livecode/config.json` (the file Pi reads by default; delete it to go back to Pi's own voice):

```json
{"frontend": {"provider": "amphionlive-1", "websocketUrl": "ws://127.0.0.1:8765", "voice": "serena"}}
```

To keep your usual setup, put it in another file and start Pi with `LIVECODE_CONFIG=<file> pi` instead.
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
| `/live mode` | pick `delegation` (hands coding work to the agent) or `qa` (plain voice assistant): a new voice session in that mode. Typed: `/live mode qa`, `/live qa`, `/live delegation`. |
| `/live voice` | pick a voice: a new voice session with it. Typed: `/live voice ryan`. |
| `/live status` | which frontend and endpoint this Pi uses, e.g. `LiveCode · amphionlive-1 (ready) · ... · duplex-websocket · ws://127.0.0.1:8765` |
| `/live mute`, `/live ptt on` | mute the microphone; push-to-talk (F8) |
| `/live text off` | stop sending what you type in Pi's editor to the model (on by default while voice is on) |

`/live mode` and `/live voice` last until Pi exits; `/live config voice <name>` writes the file. Each session starts
from an empty context.

Echo cancellation and noise suppression on the Mac normally keep the model's own voice out of the microphone, so
laptop speakers work. If the model starts answering itself (repeating its own last line), noise suppression was
off: use headphones.

## 7. Recordings and debugging

Every session is saved in `runs/recordings/<YYYYmmdd-HHMMSS>_<mode>/`:

| File | |
| --- | --- |
| `user_16k.wav` | the microphone exactly as the server received it |
| `assistant_48k.wav`, `stereo_48k.wav` | the model's speech, each patch at the frame that produced it; stereo = you on the left, the model on the right |
| `events.jsonl` | every event with wall time: `reply.started` / `reply.done`, `yield`, `tool_call`, `client.input.text` (what LiveCode sent: typed text, agent notices), `stats` |
| `frames.jsonl` | one line per 80 ms frame: `tok` (the Thinker's token), `pad_margin` (how much "stay silent" beat the runner-up: near 0 = it almost spoke), `alt` (the runner-up), `p_yield`, `inserted` (text read before the frame) |
| `meta.json` | mode, voice, checkpoint, settings, microphone level per second |

Tools:

```bash
# what was actually said: Whisper transcripts with timestamps, written to user_transcript.json (GPU, ~3 GB)
WHISPER=openai/whisper-large-v3 python tools/transcribe_live_recordings.py runs/recordings/<session>
# per user turn: replied after how long, or how close it came; every tool call, yield and reply
python tools/live_recording_report.py runs/recordings/<session>
# replay a recording into a server at real time (on the laptop through the tunnel, or on the node)
python tools/live_replay_check.py runs/recordings/<session>/user_16k.wav ws://127.0.0.1:8765 delegation
```

The report shows each of your turns with the delay before the reply, or `NO REPLY (closest: pad by X over
'<|im_start|>')` when the model almost started. Replaying the same `user_16k.wav` into servers with different
settings or checkpoints compares them on identical input.

## 8. What to expect from checkpoint-4000

The serving pipeline runs in real time. These are behaviours of the model itself, seen in live sessions:

- **Reply starts.** Replies start 0.6–1.4 s after you stop talking. Without the start bias it often doesn't reply
  at all; with it, it answers most questions, but occasionally replies to an unclear sound, often with
  "Bye, talk soon."
- **Mishearing.** "Oh, I mean… the file" was delegated as "Oh, I mean the docs folder"; "Please search for the
  weather today" became "Presearch for the water today". Typing the corrected word works: typed text goes to the
  model (as `[USER TEXT #n]`) and on to the agent.
- **Over-delegating.** It sometimes sends small talk to the agent ("Yeah, good, thanks.").
- **Repeats.** It can send the same request twice in a row; LiveCode drops a delegation that repeats the previous
  one within 30 s.
- **Memory.** It rarely saves a standing instruction ("from now on, call me …") as a memory.
- **Languages.** It follows the language you speak (English and Chinese tested).

## 9. Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| `setup_env.sh`: `CondaToSNonInteractiveError` | an older copy of the script: it now creates the env from conda-forge. Or run the two `conda tos accept ...` commands it prints. |
| `setup_env.sh`: pip keeps retrying a host (`NameResolutionError`, `Retrying ...`) | the node's pip config (`pip config list`) names an index it can't reach: `PIP_CONFIG_FILE=/dev/null bash scripts/setup_env.sh`, or set your mirror with `PIP_INDEX_URL=...`. |
| `check_env.py`: transformers without Qwen3.5 | transformers older than 5: reinstall with `-c constraints.txt`. |
| `check_env.py`: CUDA GPU fails | Run `nvidia-smi` on the GPU node and check which devices are visible to the serving process. In its conda environment, run `python -c "import torch; print(torch.version.cuda, torch.cuda.get_device_name(0))"` to check the PyTorch build and CUDA initialization. If initialization reports an insufficient driver, update the NVIDIA driver for that GPU. |
| `dots.tts source not found` | `third_party/dots.tts` is missing: run `scripts/setup_env.sh`, or clone it at `b65ca71` and set `FLEXISLM_DOTS_SRC=<clone>/src`. |
| `missing <checkpoint>/lm.pt` from the launcher | `CKPT` must be the checkpoint directory itself. |
| Out of GPU memory while loading or during a call | Check free VRAM on the chosen GPU and try the [single-call settings](#choose-settings-for-your-gpu). Fewer concurrent sessions, a smaller model or a quantized Talker can reduce the peak. |
| LiveCode: `FlexiSLM server did not get ready in time` / connection refused | the tunnel is down, or the server is still loading (its log). |
| `FlexiSLM server refused the session: another session is running` | one session per server: close the other client, or start a second server. |
| `FlexiSLM server closed the connection` | the server was restarted or crashed: read its log. |
| You hear Pi's built-in voice instead | Pi found no frontend config: check `~/.config/livecode/config.json`; `/live status` must name `amphionlive-1`. A session started before the config took effect keeps its frontend: `/live` off and on. |
| `Realtime API key is missing` | LiveCode older than main: pull and rebuild. |
| `/live mode` or `/live voice` does nothing | LiveCode older than main, or Pi not restarted after the rebuild. |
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
| `amphionlive1/model.py` | the model and checkpoint loading |
| `amphionlive1/layout.py` | system prompts per mode, the frontend contract (`config/frontend_contract.json`), message formatting |
| `amphionlive1/encoder.py` | the Nemotron encoder (NeMo) |
| `amphionlive1/decode_presets.py` | the tuned decode settings per checkpoint family (`--decode-preset`) |
| `config/model.yaml` | base-model paths and architecture |
| `tuning/` | decode tuning for a new checkpoint: traces, scoring, the selection rule ([tuning/README.md](tuning/README.md)) |
| `scripts/` | `setup_env.sh`, `check_env.py`, `start_server.sh`, `stop_server.sh` |
| `tools/` | recording report, Whisper transcripts, replay check |

### WebSocket protocol

JSON text messages for control, binary messages for audio. The microphone is the model's clock: a frame runs when
its audio has arrived, so audio must keep flowing (LiveCode sends silence while muted).

| Direction | Message | Fields |
| --- | --- | --- |
| client → server | `session.start` (first) | `mode: "qa" \| "delegation"`, `memories` (saved notes), `voice`, optional `decode` overrides |
| server → client | `session.ready` | `mode`, `input_sample_rate` 16000, `output_sample_rate` 48000, `frame_ms` 80, `ignored_without_tools` when `without_tools` named `delegate` (see below); or `error` |
| client → server | binary | microphone audio, PCM16 LE mono 16 kHz, any packet size |
| client → server | `input.text` | `role: "user"` (typed text, as `[USER TEXT #n]\n...`) or `"tool"` (agent notices: `progress\n...`, `result done\n...`, `result failed`, `result stopped`), `text` |
| client → server | `session.update` | batched server: `session_tools` (with `without_tools`) and/or `voice` (`default`: the server's own voice, or a voices-dir name) or `voice_sample` (base64 16 kHz PCM16, 1.5-12 s) change the call without hanging up; `session.ready` `session_update` lists what this call can change. An invalid one gets `error` code `session_update_invalid` (not fatal); the single-session server answers `session_update_unsupported` |
| server → client | `session.updated` | `session_tools` (names, with `ignored_without_tools` as in `session.ready`) or `voice` (`clone`, `default` or the reference's name), `frame`: the change took effect. New tools come at a quiet point, after `session.continued` reason `tools_changed`; a new voice between replies |
| server → client | binary | speech, PCM16 LE mono 48 kHz, one 160 ms patch per message |
| server → client | `reply.started`, `reply.text` (`delta`), `reply.done` (`reason`, `text`) | the reply being spoken |
| server → client | `yield` | you cut in and the talker stopped: drop queued speech |
| server → client | `tool_call` | `name`, `arguments`, `text` (raw `<tool_call>`) |
| server → client | `stats` | `frame`, `backlog_frames`, `input_lag_ms`, `frame_ms_p50`, `frame_ms_max`, every 2 s |
| client → server | `session.end` | |

`delegate` always stays in the tools block of a session that has tools of its own (`session_tools`): the model was
trained with it beside a client's tools, and prompts without it made its tool use worse. A `without_tools` that names
`delegate` (session.start or session.update) still applies its other entries (e.g. `memory`); the `delegate` entry is
dropped with a server warning, and `session.ready` / `session.updated` carry `"ignored_without_tools": ["delegate"]`.
A client with no computer behind the call answers a `delegate` call itself (`result failed` with a short reason) and
can say so in its `instructions`.

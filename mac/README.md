# AmphionLive on Mac (Apple Silicon, MLX)

Run **AmphionLive-1.0** offline on Apple Silicon with MLX. All three AmphionLive-1.0 MLX
bundles (1.7B, 4B, and **9B recommended**) use Kokoro-82M by default for English and
Mandarin speech.

- **Stage 0 Perception:** Pure-MLX `Nemotron-3.5-ASR-Streaming-0.6B` FastConformer (`[56, 1]`
  window, 76-frame silence priming), 8-bit by default (~9–10 ms per 80 ms frame, `cos = 0.999989`).
- **Stage 1 Thinker:** Pure-MLX `Qwen3` (`1.7B`/`4B`) and `Qwen3.5` (`9B`) via `mlx-lm`,
  with AmphionLive `DuplexHeads` (barge-in replay and `<tool_call>` support).
- **Stage 2 Talker:** `mlx-community/Kokoro-82M-bf16` via `mlx-audio` (48 kHz streaming);
  bundled Dots Talker available for offline evaluation.
- **Audio & APIs:** CPU Silero VAD (ONNX Runtime), built-in WebRTC AEC3 (`--no-aec` for
  headsets), and local FastAPI WebSocket endpoints (`/ws/amphionlive` and `/v1/realtime`).

## Requirements

- Apple Silicon Mac (M1 or later), macOS 14+
- **16 GB unified memory minimum.** 9B was tested on a 24 GB M4; `mac/install.sh` recommends
  32 GB for 9B and 24 GB for 4B or 1.7B alongside other apps.
- Disk: ~7 GB (1.7B), ~8 GB (4B), or ~11 GB (9B) plus the Python venv and Kokoro weights.

## Quick Start

### 1. Install

From the repository root, install the Mac venv (Kokoro EN/ZH dependencies, Silero VAD) and
launchers (`SIZE` is required on every run: `9B`, `4B`, or `1.7B`):

```bash
SIZE=9B bash mac/install.sh
source mac/.venv/bin/activate
```

### 2. Download an MLX Bundle

Each AmphionLive-1.0 bundle contains a 4-bit MLX Thinker, duplex heads, streaming audio
encoder, and 4-bit Dots Talker (public, anonymous download):

| Size | Download | Peak MLX memory (24 GB M4, short reply) |
| --- | --- | ---: |
| **9B (recommended)** | [AmphionLive-1.0-9B-MLX-4bit](https://huggingface.co/AmphionLive/AmphionLive-1.0-9B-MLX-4bit) | 7.08 GiB |
| 4B | [AmphionLive-1.0-4B-MLX-4bit](https://huggingface.co/AmphionLive/AmphionLive-1.0-4B-MLX-4bit) | 4.41 GiB |
| 1.7B | [AmphionLive-1.0-1.7B-MLX-4bit](https://huggingface.co/AmphionLive/AmphionLive-1.0-1.7B-MLX-4bit) | 3.18 GiB |

Download the 9B bundle and Kokoro weights once while online (for 4B or 1.7B, substitute its
repo ID and the model directory printed by `install.sh`):

```bash
MODEL_DIR="${AMPHION_HOME:-$HOME/.cache/amphionlive-mlx}/mlx-v4.3-9b"
hf download AmphionLive/AmphionLive-1.0-9B-MLX-4bit --local-dir "$MODEL_DIR"
hf download mlx-community/Kokoro-82M-bf16
```

### 3. Run Locally

Default voice is `ryan` (`am_michael` EN / `zm_yunxi` ZH; use `--voice serena` for
`af_heart` / `zf_xiaoxiao`). Pass `--lang zh` for Mandarin. Grant microphone permission when
macOS prompts.

```bash
# Live mic + speaker conversation
python mac/live.py --model-dir "$MODEL_DIR" --pair-listening
python mac/live.py --model-dir "$MODEL_DIR" --pair-listening --lang zh

# Local WebSocket server (/ws/amphionlive and /v1/realtime)
PYTHONPATH=mac python -m amphionlive_mlx.server \
  --model-dir "$MODEL_DIR" --pair-listening --host 127.0.0.1 --port 8080

# Offline WAV evaluation
python mac/run_wav.py --model-dir "$MODEL_DIR" --pair-listening \
  --input input_16k.wav --output assistant_48k.wav --stereo duplex_48k.wav
```

Connect the browser client in another terminal:

```bash
node harness/hosts/web/serve.mjs --port 8790 --model ws://127.0.0.1:8080/ws/amphionlive
```

### Talker Backend Options

| Speech engine | CLI options | Notes |
| --- | --- | --- |
| Kokoro-82M (default) | *(none)* | Pass `--mlx-audio-model /path/to/Kokoro-82M-bf16` for a local copy. |
| Dots (bundled) | `--talker-backend dots --ode-steps 4` | Offline evaluation only (~1.3 RTF on 24 GB M4, too slow for live speech). |
| Text only | `--talker-backend none` | Disables speech synthesis. |

With number normalization on, `+`, `×`, `÷`, and `=` between numbers stay symbolic in
transcripts and are spoken as words.

## AmphionLive-VoiceControl-9B-MLX-4bit

For [macOS desktop voice control](../docs/get-started/hosts/desktop.md), a separate 4-bit
MLX checkpoint is published on Hugging Face:
[AmphionLive/AmphionLive-VoiceControl-9B-MLX-4bit](https://huggingface.co/AmphionLive/AmphionLive-VoiceControl-9B-MLX-4bit).

- **Contents:** affine 4-bit 9B text backbone (group size 64), separate duplex heads, and
  the converted Nemotron speech encoder ([OpenMDW-1.1](https://huggingface.co/AmphionLive/AmphionLive-VoiceControl-9B-MLX-4bit/blob/main/LICENSE-ENCODER.txt)).
  Generates on-screen text and tool-first XML calls with no Talker weights.
- **Runtime requirement:** requires a compatible VoiceControl runtime (it does not run on
  `mac/live.py` or `mac/amphionlive_mlx/server.py`, which serve AmphionLive-1.0, nor does it
  include a desktop executor). For live desktop sessions today, use the
  [VoiceControl GPU server](../model_serving/voice_control/README.md) or
  [hosted adapter](../model_serving/voice_control/HOSTED.md), and keep manual approval on
  for actions with side effects.

## Session prompts

MLX shares prompt and tool rules with native serving
([prompt profiles](../model_serving/README.md#training-prompts-and-benchmark-reproduction)):
1.7B and 4B use `training`; 9B uses the same tool policy with the bundle's localized system
text. Keep sibling `model_serving/amphionlive1` and `model_serving/config` directories in
the checkout.

- All three bundles tag `delegate` with `delegate_mode: steer` and always send the model's
  original delegation text (the [Qwen ASR worker](../model_serving/README.md#qwen-asr-for-spoken-delegation-text)
  is native GPU only).
- Ordinary delegation lists `delegate(text, kind)`, `memory`, and session tools, ignoring
  saved notes and dropping `memory` calls by default (`--memory-tool` enables;
  `--no-memory-tool` omits; custom `instructions` always omit notes). Plain Q&A has no tools.
- Select `zh` for Chinese prompts, and send `show_prompt: true` in `session.start` to
  inspect the rendered prompt and tools in `session.ready`.

## Tuning and diagnostics

### Reducing 9B microphone lag

`--pair-listening` (off by default; 9B only) moves the system prompt to session startup,
processes two 80 ms encoder frames per listening pass (up to eight when backed up, without
waiting to batch), and checks predictable delegation XML tokens in groups. Because grouped
ops can change floating-point rounding, recheck borderline turn decisions across runs.
Kokoro also holds later clauses as text while ≥ 1.28 s of synthesized audio is queued,
giving the mic headroom and limiting wasted synthesis on barge-in.

### Live sessions

- **Single call at a time** across `/ws/amphionlive` and `/v1/realtime` (second callers
  receive an error and WebSocket close `1013`).
- On `/ws/amphionlive`, `input.text` with `role: "user"` and `respond: true` requests a
  reply on the next quiet turn; omit `respond` for a context note. Supports
  [playback feedback](../docs/architecture/frontends.md#playback-feedback) and suppresses
  repeated replies within the same turn before audio becomes audible.
- Malformed tool calls emit `tool_call.rejected` (omitting generated arguments) and feed a
  failure back to the model.

### Diagnosing a missed interruption

Pass `--yield-trace /path/to/new-file.jsonl` to `mac/live.py` (one decision per frame:
timing, speech levels, reply IDs; no audio or text).

- **Speech gate:** each 80 ms block needs Silero `speech_probability >= 0.5` and RMS
  `>= 0.01` while listening or `>= 0.02` during playback (`--talk-over-rms` adjusts the
  playback RMS floor). The release preset (`1.7B`, `4B`, `9B`) requires 3 qualifying blocks
  (`min_user_speech_frames`).
- **Triage:** if `decision=speech_gate` never leads to `yield_fired`, compare `user_run`
  with `listening_run`:
  - Headphones where `listening_run == 3` but `user_run < 3`: try `--talk-over-rms 0.01`.
  - Short barge-in where both peak at 2: try `--min-user-speech-frames 2`.
  - Test one change at a time against quiet and speaker audio to avoid false triggers.
- **Tail & pacing:** `playback_drained` means queued audio had already played out;
  `finishing_tail` protects the final ~3 s (~7–8 English words or ~15 Chinese chars) of a
  playing reply ([shared policy](../docs/architecture/frontends.md#playback-feedback)). For
  audio gaps or sluggish barge-in, compare `patch_ms` (target ≤ 160 ms/patch), `compute_ms`,
  `mic_backlog_ms`, and `zero_fill_ms`.

## Benchmarks (Apple M4, 24 GB unified memory)

Short-reply runs via `mac/run_wav.py` (8-bit Perception, Kokoro, `--pair-listening` off;
synthesis RTF excludes listening and text generation):

| Bundle | Peak MLX memory | English synth RTF | Mandarin synth RTF |
| --- | ---: | ---: | ---: |
| 9B | 7.08 GiB | 0.14 | 0.14 |
| 4B | 4.41 GiB | 0.19 | 0.14 |
| 1.7B | 3.18 GiB | 0.17 | 0.11 |

A separate 9B `--pair-listening` 84.2 s readback peaked at ~8.0 GiB MLX (~11.1 GiB whole
process). PyTorch reference parity: Perception fp32 `cos_sim = 1.000000` (8-bit
`0.999989`, 2.0× faster, −1.7 GB RAM); DuplexHeads `max_diff ≤ 7.15e-6`, `p_yield ≤ 4.19e-9`.

## Project Layout

```text
mac/
├── install.sh                    # Apple Silicon environment setup
├── live.py                       # Live mic + speaker full-duplex CLI (WebRTC AEC3)
├── run_wav.py                    # Offline full-duplex WAV evaluation runner
├── export_hf_mlx.py / convert.py # Optional HF / bundle -> MLX exporters
├── assets/qwen3_amphionlive_tok/ # AmphionLive-1.0 Qwen3 tokenizer config & chat template
├── amphionlive_mlx/
│   ├── spec.py, native_prompts.py, yield_diagnostics.py
│   ├── perception.py, thinker.py, talker.py, engine.py
│   ├── aec.py, server.py         # WebRTC AEC3 + FastAPI (/ws/amphionlive, /v1/realtime)
└── tests/                        # Unit, parity, and E2E tests
```

## Building MLX Checkpoints and Running Tests

<details>
<summary><b>Export from Hugging Face (<code>mac/export_hf_mlx.py</code>) or a server bundle (<code>mac/convert.py</code>)</b></summary>

Presets: `1.7b` (`Qwen/Qwen3-1.7B`), `4b` (`Qwen/Qwen3-4B`), `9b`
(`XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B`), default LoRA `r=64, alpha=32`. Also runs on Linux
with `mlx[cpu]` + `mlx-lm` (glibc 2.35+).

```bash
python mac/export_hf_mlx.py --preset 1.7b \
  --checkpoint-repo AmphionLive/AmphionLive-1.0-1.7B --output ./amphionlive-1.7b-mlx
python mac/export_hf_mlx.py --preset 4b \
  --checkpoint-repo AmphionLive/AmphionLive-1.0-4B --reuse-from ./amphionlive-1.7b-mlx \
  --output ./amphionlive-4b-mlx
# Or convert an exported server bundle:
python mac/convert.py <EXPORTED_BUNDLE_DIR> <OUT_MLX_DIR> --bits 4
```

Both exporters use MLX group-wise affine quantization (round to nearest, 64 weights per
group by default). The Thinker output projection follows `--bits` unless you request
higher precision. To keep a 4-bit backbone and export an 8-bit output projection, start
from the original BF16 checkpoint and write to a new directory.

```bash
python mac/export_hf_mlx.py --preset 9b \
  --checkpoint-repo AmphionLive/AmphionLive-1.0-9B \
  --reuse-from "$MODEL_DIR" --bits 4 --output-bits 8 --output ./amphionlive-9b-mlx-output8
```

Here `$MODEL_DIR` is the existing 9B MLX bundle from the quick start. The exporter
reuses its encoder and Talker. On 9B only `lm_head` changes, adding 485 MiB of weights.
On 1.7B and 4B, the projection shares `embed_tokens` with the input, so both change
together. Use `--output-bits 16` to leave the projection unquantized. Converting an
existing 4-bit matrix to a wider format cannot recover the original precision.

Use `--checkpoint-dir /path/to/checkpoint` for local weights. With `mac/export_hf_mlx.py`,
pass `--reuse-from /path/to/mlx-bundle` to reuse the encoder and Talker from a released
MLX bundle. Rebuilding Dots voice conditioning from scratch requires PyTorch, audio
dependencies and the `sglang_omni.models.amphionlive.dots_native` reference modules.

</details>

```bash
PYTHONPATH=mac pytest -v mac/tests/
```

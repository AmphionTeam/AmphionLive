# AmphionLive-1.0 on Mac (Apple Silicon, MLX)

Run **AmphionLive-1.0** (`1.7B`, `4B`, and `9B`) offline on Apple Silicon. The speech encoder, Thinker and Talker use MLX. The native server and Mac share a CPU Silero voice detector that runs through ONNX Runtime.

## Highlights

- **Stage 0 Perception**: Pure-MLX `Nemotron-3.5-ASR-Streaming-0.6B` FastConformer (`[56, 1]` attention window, 76-frame silence priming), 8-bit quantized by default (~9–10 ms per 80 ms frame, `cos = 0.999989`).
- **Stage 1 Thinker**: Pure-MLX `Qwen3` (`1.7B` / `4B`) and `Qwen3.5` (`9B`, hybrid GatedDeltaNet + Full Attention) via `mlx-lm`, paired with AmphionLive `DuplexHeads` (`AudioProjector`, `UserChannelFusion`, `CausalAudioYieldHead`, barge-in replay, and `<tool_call>` support).
- **Stage 2 Talker (`mlx-audio`, default)**: Uses **`Qwen3-TTS-12Hz-0.6B-CustomVoice-4bit`** by default with short-clause streaming, zero-click stateful overlap-save 24 kHz → 48 kHz resampling, native Chinese & English voices (`serena`, `vivian`, `ryan`, `sohee`, `ono_anna`), and instant barge-in `yield` (`RTF ≈ 0.34`, ~55 ms per 160 ms patch). Also supports `Kokoro-82M` and an optional pure-MLX `dots.tts` backend (`--talker-backend dots`, suitable for offline evaluation or M Max/Ultra Macs).
- **Audio & Protocols**:
  - Built-in WebRTC AEC3 echo cancellation for speaker + mic calls (`--no-aec` for headsets).
  - Local FastAPI WebSocket server exposing `/ws/amphionlive` (compatible with `harness/hosts/web`) and `/v1/realtime` (OpenAI Realtime compatible).

## Requirements

- Apple Silicon Mac (M1 or later), macOS 14+
- **16 GB unified memory minimum.** We recommend the 4B bundle for a 16 GB Mac. A 24–36 GB Mac provides more headroom for 9B.
- Allow about 7 GB for the 1.7B bundle, 8 GB for 4B or 11 GB for 9B, plus space for the Python environment and any additional downloads.

## Session prompts

MLX uses the [native training profile](../model_serving/README.md#training-prompts-and-benchmark-reproduction) for the 1.7B and 4B bundles.
For a verified 9B bundle, MLX uses the same tool policy and keeps the bundle's localized system text.
9B `delegate` calls carry `delegate_mode: steer` over WebSocket, so the frontend ignores the generated kind when routing.
Keep the sibling `model_serving/amphionlive1` and `model_serving/config` directories in the checkout.
The shared prompt code uses the Python standard library.

MLX always sends the model's original delegation text. The optional
[Qwen ASR delegation worker](../model_serving/README.md#qwen-asr-for-spoken-delegation-text)
runs only with native GPU serving.

On all three released bundles, ordinary delegation lists `delegate(text, kind)`, then `memory`, then any session tools.
By default, MLX ignores saved notes and silently consumes memory calls without sending them to the client.
Use `--memory-tool` to enable saved notes and client edits or `--no-memory-tool` to omit the definition.
Sessions with custom `instructions` always omit saved notes and show `memory` only with `--memory-tool`.
Plain Q&A has no tools.

Select `zh` for Chinese prompts.
For `/ws/amphionlive`, send `show_prompt: true` in `session.start` to inspect the effective prompt and tools.
To preview the tool list locally, run `serve.mjs` with `--prompt-profile training` for 1.7B or 4B and `--prompt-profile 9b_reproduction` for 9B.
The 9B preview uses native wording. Check `session.ready` for the exact localized text from the MLX bundle.

## Quick Start

### 1. Install

```bash
bash mac/install.sh
source mac/.venv/bin/activate
```

For an existing Mac installation, rerun the installer or add the detector to the current environment from the repository root. The Silero package includes the model weights and depends on PyTorch and torchaudio.

```bash
uv pip install --python mac/.venv/bin/python 'silero-vad==6.2.1' 'onnxruntime>=1.18'
```

### 2. Download an MLX Bundle

Each bundle contains a 4-bit MLX Thinker, the duplex heads, the streaming audio encoder, and the Dots Talker with a 4-bit language model. The bundles are public and can be downloaded anonymously.

| Size | Download |
| --- | --- |
| 1.7B | [AmphionLive-1.0-1.7B-MLX-4bit](https://huggingface.co/AmphionLive/AmphionLive-1.0-1.7B-MLX-4bit) |
| 4B | [AmphionLive-1.0-4B-MLX-4bit](https://huggingface.co/AmphionLive/AmphionLive-1.0-4B-MLX-4bit) |
| 9B | [AmphionLive-1.0-9B-MLX-4bit](https://huggingface.co/AmphionLive/AmphionLive-1.0-9B-MLX-4bit) |

```bash
SIZE=1.7B  # 1.7B, 4B, or 9B
MODEL_DIR="$(hf download --quiet "AmphionLive/AmphionLive-1.0-${SIZE}-MLX-4bit")"
```

### 3. Run Locally

The Mac live player, WAV runner and WebSocket server use `ryan` by default. Pass `--voice serena` to use Serena, or set `voice` for an individual WebSocket session.

Select `dots` to use the bundled Talker and run offline after downloading. Allow microphone access when macOS prompts for it.

The bundled `dots` Talker needs an M Max/Ultra chip for live calls: on a base M4 (24 GB) it generates speech at RTF ≈ 1.3, so a live call falls behind, while `run_wav.py` is unaffected. There, use `--talker-backend mlx-audio` for live calls (RTF ≈ 0.4 on the same Mac; its public weights download on first use).

```bash
# Live full-duplex microphone and speaker conversation
python mac/live.py --model-dir "$MODEL_DIR" --talker-backend dots --lang zh

# Local WebSocket server (/ws/amphionlive + /v1/realtime)
PYTHONPATH=mac python -m amphionlive_mlx.server \
  --model-dir "$MODEL_DIR" \
  --talker-backend dots \
  --host 127.0.0.1 \
  --port 8080

# Offline full-duplex WAV inference
python mac/run_wav.py \
  --model-dir "$MODEL_DIR" \
  --talker-backend dots \
  --input input_16k.wav \
  --output assistant_48k.wav \
  --stereo duplex_48k.wav
```

To use the official web client with the local server:

```bash
node harness/hosts/web/serve.mjs --port 8790 --model ws://127.0.0.1:8080/ws/amphionlive
```

### Reducing 9B microphone lag

Try `--pair-listening` with the 9B MLX bundle on a bandwidth-limited Mac. For example, with `MODEL_DIR` set to the downloaded 9B bundle, run either command below.

```bash
python mac/live.py --model-dir "$MODEL_DIR" --pair-listening --talker-backend mlx-audio
PYTHONPATH=mac python -m amphionlive_mlx.server --model-dir "$MODEL_DIR" --pair-listening --port 8080
```

This option moves the system prompt into session startup. The encoder supplies two 80 ms frames together. While listening, including while a finished answer is playing, the model can process both in one pass. If microphone input has backed up, `mac/live.py` and `/ws/amphionlive` can process up to eight already available frames together. Neither waits for more input to fill a batch. Each frame still gets its own speech and interruption checks. A new reply or intervening text invalidates unused predictions.

For long answers, the live player receives speech as soon as it is available. On quiet input, Qwen3-TTS can generate one extra 160 ms chunk between model steps to build about a second of playback headroom. This can add microphone lag while the model is still writing a reply. Monitor the peak lag, especially on a busy Mac.

For long answers on an M4, try the optional Kokoro backend. It uses a different voice. The `ryan` preset maps to `am_michael` for English and `zm_yunxi` for Chinese. With paired listening, the language pipeline loads during session setup. Once at least 1.28 s of synthesized speech is waiting to be sent, later clauses stay as text until the queue drains below that level. This leaves time to process microphone input and avoids generating the rest of an interrupted answer.

```bash
python mac/live.py --model-dir "$MODEL_DIR" --pair-listening \
  --talker-backend mlx-audio --mlx-audio-model mlx-community/Kokoro-82M-bf16
```

For Mandarin with Kokoro, install the optional Chinese pronunciation package in the Mac environment and pass `--lang zh`. Paired listening initializes Mandarin word segmentation before the live clock starts.

```bash
uv pip install --python mac/.venv/bin/python 'misaki[zh]'
mac/.venv/bin/python mac/live.py --model-dir "$MODEL_DIR" --pair-listening --lang zh \
  --mlx-audio-model mlx-community/Kokoro-82M-bf16
```

Paired listening also checks predictable parts of a delegation's XML in groups. The model generates the argument values. If any proposed token differs from the model's greedy choice, decoding resumes one token at a time. Grouped operations can change floating-point rounding. Recheck borderline turn decisions when comparing runs.

For an offline comparison, run `mac/run_wav.py` twice with the same input and enough tail silence for the answer to finish. Add `--pair-listening` on the second run. Compare `session_start_ms` separately from `wall_s`. The estimated peak and final backlog in milliseconds assume an input every 80 ms and exclude setup. Offline rendering follows the input clock and does not simulate a live player.

For a live comparison, give `mac/live.py` a separate `--yield-trace` file for each run. Compare total `compute_ms` over consecutive pairs against 160 ms and watch `mic_backlog_ms` across a full exchange. A long tool call or simultaneous text and audio generation can still delay microphone processing.

### Live sessions

The Mac server accepts one call at a time across `/ws/amphionlive` and `/v1/realtime`. A second call receives an error and WebSocket close code 1013. Retry after the first call ends.

On `/ws/amphionlive`, send `input.text` with `role: "user"` and `respond: true` to request an answer on the next quiet turn. Omit `respond` for a context note. Keep sending microphone audio or silence to advance the model. The [frame protocol](../docs/architecture/frontends.md#the-frame-protocol) describes how the server queues task results and drops outdated progress.

With no tools in the prompt, the model cannot open a tool call. If a generated call is malformed, the server reports `tool_call.rejected` with a reason and token count and feeds a failure back to the model. Rejection diagnostics omit the generated arguments.

Live playback suppresses a repeated answer within the same user turn when the full text is known before the first audio patch. The transcript stays visible. The local player and clients with `playback_edits` can also discard a streamed repeat while the entire segment is still queued. Once audible, the segment plays through. The Talkers share spoken text rules for decimal amounts, prices and temperatures. Dots also expands Chinese years and classifiers.

### Diagnosing a missed interruption

Add `--yield-trace /path/to/new-file.jsonl` to `mac/live.py` to record one decision per input frame. Use a new filename for each run. The trace contains timing, speech levels and reply IDs, with no audio or transcript.

Check `speech_probability` for the microphone block used in the decision. Each 80 ms block needs a Silero probability of at least 0.5 and an RMS level of at least 0.01 while listening or 0.02 during playback. Each call starts with fresh detector state. Changing `--talk-over-rms` adjusts only the volume threshold.

A high `yield_prob` alone cannot interrupt a reply. If `decision=speech_gate`, check the next few frames for `yield_fired`. If the interruption was missed, compare `user_run` (speech detected over playback) with `listening_run` (the same blocks evaluated at the listening threshold). Both counts stop at `min_user_speech_frames`. The 4B preset requires three qualifying 80 ms blocks.

- If `listening_run` reaches three but `user_run` falls short during speech with headphones, try `--talk-over-rms 0.01`. This keeps three-block confirmation.
- If both counts reach only two during a short interruption, try `--min-user-speech-frames 2`.

Try one change at a time. Both settings can increase false interruptions from noise or speaker echo. Check quiet and speaker-only audio before keeping either setting. A `playback_drained` decision means the last queued audio had already left the player before this frame's decision.

The local player keeps a long queue interruptible after synthesis ends. When about three seconds of spoken text remain in a reply already playing, the trace shows `finishing_tail`. The player estimates the remaining words or characters from normalized speech and the fraction of the reply still queued. The [shared policy](../docs/architecture/frontends.md#playback-feedback) allows roughly seven to eight English words or 15 Chinese characters. Those samples play out while the model listens. A short buffer during ongoing synthesis remains interruptible. When a reply supersedes an old one, `mlx-audio` discards any unprotected samples from the old reply.

During live playback, the streaming Qwen3 and Dots Talkers estimate how much audio remains from the samples sent and elapsed time. When less than 240 ms remains, an already playing reply can produce its next patch early. At the end of a delegation message the Talker can send up to two extra patches before the next header. While the Thinker writes a tool call, the Talker checks the lead after each patch and returns to the tool after at most six patches. The player starts at its usual threshold.

Check both clocks in a trace. A 160 ms patch must arrive every 160 ms on average to sustain speech. Compare cumulative `patch_ms` and `compute_ms` during a continuous utterance and check whether `mic_backlog_ms` grows. A tool frame can send several patches before it finishes. On a busy Mac, prioritizing those patches can delay the tool result and processing of microphone input.

If audio runs out mid-reply, playback fades out and back in over about 5 ms each way. The echo canceller receives the same faded signal. You may still hear a pause if synthesis falls behind. For gaps, inspect `patch_ms`, `queued_before_ms`, `queued_after_ms` and `zero_fill_ms` together. Zero filling includes intentional silence between replies.

The `/ws/amphionlive` endpoint also supports [playback feedback](../docs/architecture/frontends.md#playback-feedback). Offline WAV inference and the OpenAI-compatible endpoint keep their existing completion timing.

### Talker Backend Options

With number normalization enabled, both `mlx-audio` and `dots` read `+`, `×`, `÷` and `=` as words between numbers in the same English clause. For example, the transcript keeps `2 + 2 equals 4.` while the voice says “two plus two equals four.”

- **Default CLI backend (`Qwen3-TTS-12Hz-0.6B-CustomVoice-4bit` via `mlx-audio`)** downloads its public weights on first use:
  ```bash
  --talker-backend mlx-audio \
  --mlx-audio-model mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-4bit
  ```
- **Alternative `mlx-audio` model (e.g. `Kokoro-82M`)**:
  ```bash
  --talker-backend mlx-audio \
  --mlx-audio-model mlx-community/Kokoro-82M-bf16
  ```
- **Bundled native `dots.tts` (48 kHz)**:
  ```bash
  --talker-backend dots --ode-steps 4
  ```

## Benchmarks (Apple M3 Pro, 36 GB Unified Memory)

Measured end-to-end with 8-bit Perception, 4-bit Thinker, and `Qwen3-TTS-12Hz-0.6B-4bit` Talker:

| Configuration | Cold Load | Perception (ms/80ms) | Thinker (ms/80ms) | Thinker tok/s | Talker (ms/160ms) | Peak Mem |
|---|---:|---:|---:|---:|---:|---:|
| **1.7B** + `Qwen3-TTS-0.6B-4bit` | ~3.0 s | 9.0 ms | 17.7 ms | 58.2 | ~54 ms (RTF 0.34) | ~4.2 GB |
| **4B** + `Qwen3-TTS-0.6B-4bit` | 3.07 s | 9.5 ms | 27–31 ms | 33.4 | ~55 ms (RTF 0.34) | ~5.5 GB |
| **9B** + `Qwen3-TTS-0.6B-4bit` | 4.55 s | 9.5 ms | 48.9 ms | 21.0 | 56.7 ms (RTF 0.38) | 8.10 GB |

Parity vs. PyTorch reference:
- **Perception**: fp32 `cos_sim = 1.000000` (`max_diff = 2.68e-7`); default 8-bit `cos_sim = 0.999989` (2.0× faster, -1.7 GB RAM).
- **DuplexHeads**: `audio_proj max_diff = 7.15e-6`, `fusion max_diff = 7.15e-6`, `p_yield max_diff = 4.19e-9`.
- **Stateful 24 kHz → 48 kHz resampler**: `max_diff < 1e-5` vs. full-utterance `resample_poly` (zero boundary clicks).

## Project Layout

```text
mac/
├── install.sh                    # Apple Silicon environment setup
├── live.py                       # Live mic + speaker full-duplex CLI (WebRTC AEC3)
├── run_wav.py                    # Offline full-duplex WAV evaluation runner
├── export_hf_mlx.py              # Optional: merged HF or LoRA+heads checkpoint -> MLX exporter
├── convert.py                    # Optional: exported server bundle -> MLX converter
├── assets/qwen3_amphionlive_tok/ # AmphionLive-1.0 Qwen3 tokenizer config & chat template
├── amphionlive_mlx/
│   ├── spec.py                   # Manifest, FrontendContract, SessionPromptLayout
│   ├── perception.py             # Pure-MLX Nemotron-3.5-0.6B FastConformer
│   ├── thinker.py                # Pure-MLX Qwen3 / Qwen3.5 + DuplexHeads + 80 ms FSM
│   ├── talker.py                 # mlx-audio Flash TTS (Qwen3-TTS / Kokoro) + optional dots.tts
│   ├── engine.py                 # 3-stage AmphionLiveMLXEngine
│   ├── aec.py                    # WebRTC AEC3 echo canceller
│   └── server.py                 # FastAPI WebSocket server (/ws/amphionlive & /v1/realtime)
└── tests/                        # Unit, parity, and E2E tests
```

## Building MLX Checkpoints from Source (Optional)

Pre-built MLX checkpoints run directly without conversion. For maintainers or custom fine-tunes, two conversion tools are included:

<details>
<summary><b>Export from a Hugging Face checkpoint (<code>mac/export_hf_mlx.py</code>)</b></summary>

The exporter quantizes a merged checkpoint directly, or first applies `lora.safetensors` to the matching base model for a LoRA checkpoint. It packages `audio_proj.safetensors` and `heads.safetensors` as the separate duplex heads.

| Preset | Default Base LLM | Default LoRA |
|---|---|---|
| `1.7b` | `Qwen/Qwen3-1.7B` | `r=64, alpha=32` |
| `4b` | `Qwen/Qwen3-4B` | `r=64, alpha=32` |
| `9b` | `XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B` | `r=64, alpha=32` |

```bash
# Full 4-bit export from the merged 1.7B checkpoint
python mac/export_hf_mlx.py \
  --preset 1.7b \
  --checkpoint-repo AmphionLive/AmphionLive-1.0-1.7B \
  --output ./amphionlive-1.7b-mlx

# Reuse the shared encoder, Talker, and voices for 4B
python mac/export_hf_mlx.py \
  --preset 4b \
  --checkpoint-repo AmphionLive/AmphionLive-1.0-4B \
  --reuse-from ./amphionlive-1.7b-mlx \
  --output ./amphionlive-4b-mlx
```

For 9B, select `--preset 9b` and `AmphionLive/AmphionLive-1.0-9B`. Use `--checkpoint-dir /path/to/checkpoint` when the checkpoint is already on disk.

The same exporter runs on a Linux server with the [MLX CPU backend](https://ml-explore.github.io/mlx/build/html/install.html#cpu-only-linux) and glibc 2.35 or newer. Use a separate conversion environment and install `mlx[cpu]` and `mlx-lm` there. The resulting bundle uses the same MLX format on Apple Silicon.

To rebuild the bundled Dots voice conditioning from scratch, install PyTorch and its audio dependencies and make the [AmphionLive SGLang reference](../docs/models/amphionlive1/sglang-omni.md) available, or reuse the Talker from a released MLX bundle.

</details>

<details>
<summary><b>Convert a Full Exported Bundle (<code>mac/convert.py</code>)</b></summary>

```bash
python mac/convert.py <EXPORTED_BUNDLE_DIR> <OUT_MLX_DIR> --bits 4
```

</details>

## Running Tests

```bash
PYTHONPATH=mac pytest -v mac/tests/
```

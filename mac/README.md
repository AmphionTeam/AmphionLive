# AmphionLive-1.0 on Mac (Apple Silicon, MLX)

We recommend **AmphionLive-1.0 9B with Kokoro** on Apple Silicon. All three MLX bundles (1.7B, 4B and 9B) use Kokoro by default for English and Mandarin. You can run offline after downloading the weights and language packages.

## Highlights

- **Stage 0 Perception**: Pure-MLX `Nemotron-3.5-ASR-Streaming-0.6B` FastConformer (`[56, 1]` attention window, 76-frame silence priming), 8-bit quantized by default (~9–10 ms per 80 ms frame, `cos = 0.999989`).
- **Stage 1 Thinker**: Pure-MLX `Qwen3` (`1.7B` / `4B`) and `Qwen3.5` (`9B`, hybrid GatedDeltaNet + Full Attention) via `mlx-lm`, paired with AmphionLive `DuplexHeads` (`AudioProjector`, `UserChannelFusion`, `CausalAudioYieldHead`, barge-in replay, and `<tool_call>` support).
- **Stage 2 Talker** uses `mlx-community/Kokoro-82M-bf16` through `mlx-audio` and streams 48 kHz audio. The [bundled Dots Talker](#talker-backend-options) is available for evaluation.
- **Voice activity detection** uses the same CPU Silero model and ONNX Runtime as the native server.
- **Audio & Protocols**:
  - Built-in WebRTC AEC3 echo cancellation for speaker + mic calls (`--no-aec` for headsets).
  - Local FastAPI WebSocket server exposing `/ws/amphionlive` (compatible with `harness/hosts/web`) and `/v1/realtime` (OpenAI Realtime compatible).

## Requirements

- Apple Silicon Mac (M1 or later), macOS 14+
- **16 GB unified memory minimum.** Tested 9B on a 24 GB M4. The installer recommends 32 GB for 9B and 24 GB for 4B or 1.7B when running other apps. If memory is tight, 4B and 1.7B use less.
- Allow about 7 GB for the 1.7B bundle, 8 GB for 4B or 11 GB for 9B, plus space for the Python environment and any additional downloads.

## Quick Start

### 1. Install

From the repository root, install the Mac environment (including Kokoro's English and Mandarin dependencies and the Silero speech detector) and the 9B launchers.

```bash
SIZE=9B bash mac/install.sh
source mac/.venv/bin/activate
```

The installer requires an explicit `SIZE` on every run. Use `SIZE=4B` or `SIZE=1.7B` for a smaller bundle. If the size is missing or invalid, the installer exits before making changes. Download the weights separately.

### 2. Download an MLX Bundle

Each bundle contains a 4-bit MLX Thinker, the duplex heads, the streaming audio encoder, and the Dots Talker with a 4-bit language model. The bundles are public and can be downloaded anonymously.

| Size | Download |
| --- | --- |
| **9B (recommended)** | [AmphionLive-1.0-9B-MLX-4bit](https://huggingface.co/AmphionLive/AmphionLive-1.0-9B-MLX-4bit) |
| 4B | [AmphionLive-1.0-4B-MLX-4bit](https://huggingface.co/AmphionLive/AmphionLive-1.0-4B-MLX-4bit) |
| 1.7B | [AmphionLive-1.0-1.7B-MLX-4bit](https://huggingface.co/AmphionLive/AmphionLive-1.0-1.7B-MLX-4bit) |

Download the recommended bundle to the 9B launcher's model directory. Kokoro has its own weights and voices. Download them once while online to avoid a first-use download.

```bash
MODEL_DIR="${AMPHION_HOME:-$HOME/.cache/amphionlive-mlx}/mlx-v4.3-9b"
hf download AmphionLive/AmphionLive-1.0-9B-MLX-4bit --local-dir "$MODEL_DIR"
hf download mlx-community/Kokoro-82M-bf16
```

For a smaller model, use its repository ID from the table and the model directory printed by the installer.

### 3. Run Locally

The live client, WebSocket server and WAV runner use the `ryan` preset by default. Kokoro maps it to `am_michael` for English and `zm_yunxi` for Mandarin. Use `--voice serena` for `af_heart` and `zf_xiaoxiao`, or set `voice` per WebSocket session. Set `--lang zh` for a Mandarin session. Allow microphone access when macOS prompts for it.

```bash
# English or Mandarin microphone and speaker conversation
python mac/live.py --model-dir "$MODEL_DIR" --pair-listening
python mac/live.py --model-dir "$MODEL_DIR" --pair-listening --lang zh

# Local WebSocket server (/ws/amphionlive and /v1/realtime)
PYTHONPATH=mac python -m amphionlive_mlx.server \
  --model-dir "$MODEL_DIR" --pair-listening --host 127.0.0.1 --port 8080

# Offline WAV inference
python mac/run_wav.py --model-dir "$MODEL_DIR" --pair-listening \
  --input input_16k.wav --output assistant_48k.wav --stereo duplex_48k.wav
```

To use the official web client with the local server, run this command in another terminal.

```bash
node harness/hosts/web/serve.mjs --port 8790 --model ws://127.0.0.1:8080/ws/amphionlive
```

### Talker Backend Options

With number normalization enabled, both `mlx-audio` and `dots` read `+`, `×`, `÷` and `=` as words between numbers in the same English clause. For example, the transcript keeps `2 + 2 equals 4.` while the voice says “two plus two equals four.”

| Speech engine | CLI options |
| --- | --- |
| Kokoro-82M (default) | No speech flags required |
| Dots (included in the MLX bundle) | `--talker-backend dots --ode-steps 4` |
| Text only | `--talker-backend none` |

The `mlx-audio` backend runs Kokoro only. Omit `--mlx-audio-model` to use the default Hub snapshot, or pass `--mlx-audio-model /path/to/Kokoro-82M-bf16` for a local copy containing the model configuration, weights and voices.

Dots is useful for offline evaluation. On a base M4 with 24 GB of memory, its measured real-time factor was about 1.3, too slow for sustained live speech.

## Session prompts

MLX uses the [native training profile](../model_serving/README.md#training-prompts-and-benchmark-reproduction) for the 1.7B and 4B bundles.
For a verified 9B bundle, MLX uses the same tool policy and keeps the bundle's localized system text.
All three bundles send `delegate_mode: steer` on generated `delegate` calls over WebSocket.
The frontend ignores the generated `kind` when routing.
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

## Tuning and diagnostics

### Reducing 9B microphone lag

The examples above enable `--pair-listening` for 9B. This option is off by default and has no effect on 1.7B or 4B.

This option moves the system prompt into session startup. The encoder supplies two 80 ms frames together. While listening, including while a finished answer is playing, the model can process both in one pass. If microphone input has backed up, `mac/live.py` and `/ws/amphionlive` can process up to eight already available frames together. Neither waits for more input to fill a batch. Each frame still gets its own speech and interruption checks. A new reply or intervening text invalidates unused predictions.

Kokoro prepares the language pipeline at session startup on every model size. The live client and `/ws/amphionlive` keep later clauses as text while at least 1.28 s of synthesized speech is waiting to be sent. This gives the microphone more processing time and limits wasted synthesis if you interrupt. On a busy Mac, long answers can still delay interruptions.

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

A high `yield_prob` alone cannot interrupt a reply. If `decision=speech_gate`, check the next few frames for `yield_fired`. If the interruption was missed, compare `user_run` (speech detected over playback) with `listening_run` (the same blocks evaluated at the listening threshold). Both counts stop at `min_user_speech_frames`. The release preset (`1.7B`, `4B`, and `9B`) requires three qualifying 80 ms blocks.

- If `listening_run` reaches three but `user_run` falls short during speech with headphones, try `--talk-over-rms 0.01`. This keeps three-block confirmation.
- If both counts reach only two during a short interruption, try `--min-user-speech-frames 2`.

Try one change at a time. Both settings can increase false interruptions from noise or speaker echo. Check quiet and speaker-only audio before keeping either setting. A `playback_drained` decision means the last queued audio had already left the player before this frame's decision.

The local player keeps a long queue interruptible after synthesis ends. When about three seconds of spoken text remain in a reply already playing, the trace shows `finishing_tail`. The player estimates the remaining words or characters from normalized speech and the fraction of the reply still queued. The [shared policy](../docs/architecture/frontends.md#playback-feedback) allows roughly seven to eight English words or 15 Chinese characters. Those samples play out while the model listens. A short buffer during ongoing synthesis remains interruptible. When a reply supersedes an old one, `mlx-audio` discards any unprotected samples from the old reply.

During live playback, the engine estimates how much audio remains from samples sent and elapsed time. Dots can produce its next patch early when less than 240 ms remains. At the end of a delegation message the Talker can send up to two extra patches before the next header. While the Thinker writes a tool call, the Talker checks the lead after each patch and returns to the tool after at most six patches. The player starts at its usual threshold.

Check both clocks in a trace. A 160 ms patch must arrive every 160 ms on average to sustain speech. Compare cumulative `patch_ms` and `compute_ms` during a continuous utterance and check whether `mic_backlog_ms` grows. A tool frame can send several patches before it finishes. On a busy Mac, prioritizing those patches can delay the tool result and processing of microphone input.

If audio runs out mid-reply, playback fades out and back in over about 5 ms each way. The echo canceller receives the same faded signal. You may still hear a pause if synthesis falls behind. For gaps, inspect `patch_ms`, `queued_before_ms`, `queued_after_ms` and `zero_fill_ms` together. Zero filling includes intentional silence between replies.

The `/ws/amphionlive` endpoint also supports [playback feedback](../docs/architecture/frontends.md#playback-feedback). Offline WAV inference and the OpenAI-compatible endpoint keep their existing completion timing.

## Benchmarks (Apple M4, 24 GB unified memory)

Each 4-bit MLX bundle answered the same two recorded questions, one in English and one in Mandarin. Each answer lasted 2.5 seconds. We used `mac/run_wav.py` with cached weights, the default 8-bit Perception encoder, Kokoro and seven seconds of trailing silence. Paired listening was off. The table shows the higher of the two MLX memory peaks. These short runs do not measure sustained streaming speed.

| Bundle | Peak MLX memory | English synthesis RTF | Mandarin synthesis RTF |
| --- | ---: | ---: | ---: |
| 9B | 7.08 GiB | 0.14 | 0.14 |
| 4B | 4.41 GiB | 0.19 | 0.14 |
| 1.7B | 3.18 GiB | 0.17 | 0.11 |

The synthesis real-time factor (RTF) measures seconds of speech synthesis per second of audio. It excludes listening and text generation.

In a separate 9B test with `--pair-listening`, a 231-word English readback produced 84.2 seconds of audio. Peak MLX memory was about 8.0 GiB. macOS reported a peak footprint of 11.1 GiB for the whole process, including MLX. Leave additional memory for macOS and other applications. This test used a typed request and simulated microphone input.

### Parity with the PyTorch reference

- **Perception**: fp32 `cos_sim = 1.000000` (`max_diff = 2.68e-7`); default 8-bit `cos_sim = 0.999989` (2.0× faster, -1.7 GB RAM).
- **DuplexHeads**: `audio_proj max_diff = 7.15e-6`, `fusion max_diff = 7.15e-6`, `p_yield max_diff = 4.19e-9`.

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
│   ├── native_prompts.py         # Native prompt profile resolution and tool schemas
│   ├── perception.py             # Pure-MLX Nemotron-3.5-0.6B FastConformer
│   ├── thinker.py                # Pure-MLX Qwen3 / Qwen3.5 + DuplexHeads + 80 ms FSM
│   ├── talker.py                 # Kokoro via mlx-audio + optional dots.tts
│   ├── engine.py                 # 3-stage AmphionLiveMLXEngine
│   ├── yield_diagnostics.py      # Per-frame yield trace recording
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

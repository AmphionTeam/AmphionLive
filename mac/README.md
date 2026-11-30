# AmphionLive-1.0 on Mac (Apple Silicon, MLX)

Run **AmphionLive-1.0** (`1.7B`, `4B`, and `9B`) offline and locally on Apple Silicon using pure MLX.

## Highlights

- **Stage 0 Perception**: Pure-MLX `Nemotron-3.5-ASR-Streaming-0.6B` FastConformer (`[56, 1]` attention window, 76-frame silence priming), 8-bit quantized by default (~9–10 ms per 80 ms frame, `cos = 0.999989`).
- **Stage 1 Thinker**: Pure-MLX `Qwen3` (`1.7B` / `4B`) and `Qwen3.5` (`9B`, hybrid GatedDeltaNet + Full Attention) via `mlx-lm`, paired with AmphionLive `DuplexHeads` (`AudioProjector`, `UserChannelFusion`, `CausalAudioYieldHead`, barge-in replay, and `<tool_call>` support).
- **Stage 2 Talker (`mlx-audio`, default)**: Uses **`Qwen3-TTS-12Hz-0.6B-CustomVoice-4bit`** by default with short-clause streaming, zero-click stateful overlap-save 24 kHz → 48 kHz resampling, native Chinese & English voices (`serena`, `vivian`, `ryan`, `sohee`, `ono_anna`), and instant barge-in `yield` (`RTF ≈ 0.34`, ~55 ms per 160 ms patch). Also supports `Kokoro-82M` and an optional pure-MLX `dots.tts` backend (`--talker-backend dots`, suitable for offline evaluation or M Max/Ultra Macs).
- **Audio & Protocols**:
  - Built-in WebRTC AEC3 echo cancellation for speaker + mic calls (`--no-aec` for headsets).
  - Local FastAPI WebSocket server exposing `/ws/amphionlive` (compatible with `harness/hosts/web`) and `/v1/realtime` (OpenAI Realtime compatible).

## Requirements

- Apple Silicon Mac (`M1` / `M2` / `M3` / `M4`), macOS 14+
- **16 GB unified memory minimum** (`1.7B` 4-bit ~4.2 GB; `4B` 4-bit ~5.5 GB; `9B` 4-bit ~8.1 GB; 24–36 GB recommended)
- ~6–10 GB free disk per quantized MLX bundle

## Quick Start

### 1. Install

```bash
bash mac/install.sh
source mac/.venv/bin/activate
```

### 2. Run with a Pre-built MLX Checkpoint

Download a pre-built AmphionLive-1.0 MLX checkpoint (`1.7B`, `4B`, or `9B`) to `<MODEL_DIR>`, then run:

```bash
# Live full-duplex microphone + speaker conversation (defaults to Qwen3-TTS-0.6B-4bit)
python mac/live.py --model-dir <MODEL_DIR> --lang zh --voice serena

# Local WebSocket server (/ws/amphionlive + /v1/realtime)
PYTHONPATH=mac python -m amphionlive_mlx.server \
  --model-dir <MODEL_DIR> \
  --host 127.0.0.1 \
  --port 8080 \
  --voice serena

# Offline full-duplex WAV inference
python mac/run_wav.py \
  --model-dir <MODEL_DIR> \
  --input input_16k.wav \
  --output assistant_48k.wav \
  --stereo duplex_48k.wav
```

To use the official web client with the local server:

```bash
node harness/hosts/web/serve.mjs --port 8790 --model ws://127.0.0.1:8080/ws/amphionlive
```

### Talker Backend Options

- **Default (`Qwen3-TTS-12Hz-0.6B-CustomVoice-4bit` via `mlx-audio`)**:
  ```bash
  --talker-backend mlx-audio \
  --mlx-audio-model mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-4bit
  ```
- **Alternative `mlx-audio` model (e.g. `Kokoro-82M`)**:
  ```bash
  --talker-backend mlx-audio \
  --mlx-audio-model mlx-community/Kokoro-82M-bf16
  ```
- **Optional native `dots.tts` (48 kHz, recommended for offline evaluation or M Max/Ultra)**:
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
├── export_hf_mlx.py              # Optional: HF/ModelScope LoRA+heads -> MLX exporter
├── convert.py                    # Optional: exported server bundle -> MLX converter
├── assets/qwen3_flexislm_tok/    # FlexiSLM Qwen3 tokenizer config & chat template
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
<summary><b>Export from Hugging Face LoRA + Heads (<code>mac/export_hf_mlx.py</code>)</b></summary>

Merges `lora.safetensors`, `audio_proj.safetensors`, and `heads.safetensors` into the matching base LLM and quantizes to MLX (`group_size=64`):

| Preset | Default Base LLM | Default LoRA |
|---|---|---|
| `1.7b` | `Qwen/Qwen3-1.7B` | `r=64, alpha=32` |
| `4b` | `Qwen/Qwen3-4B` | `r=64, alpha=32` |
| `9b` | `XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B` | `r=64, alpha=32` |

```bash
# Full export (add --base-source modelscope for ModelScope base mirrors)
python mac/export_hf_mlx.py \
  --preset 1.7b \
  --adapter-repo <HF_ADAPTER_REPO> \
  --output <OUT_DIR>

# Reuse encoder/talker/voices from an existing bundle (APFS clone on macOS)
python mac/export_hf_mlx.py \
  --preset 4b \
  --adapter-repo <HF_ADAPTER_REPO> \
  --reuse-from <EXISTING_MLX_DIR> \
  --output <OUT_DIR>
```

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

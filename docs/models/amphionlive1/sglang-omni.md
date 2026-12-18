# Serve AmphionLive-1.0 with SGLang-Omni

Run AmphionLive-1.0 (9B, 4B, and 1.7B) as a native 80 ms full-duplex server on
[SGLang-Omni](https://github.com/sgl-project/sglang-omni) with drop-in compatibility for
the AmphionLive coding hosts and browser client.

## Overview

The SGLang-Omni integration runs AmphionLive-1.0 as a three-stage streaming pipeline over
ZeroMQ IPC while exposing the exact `/ws/amphionlive` binary PCM16 protocol used by the
existing server and web client:

```text
WebSocket PCM16 (16 kHz, 80 ms) -> Perception (Nemotron) -> Thinker (SGLang + Fusion/Yield) -> Talker (Dots.TTS, 48 kHz) -> WebSocket PCM16
```

- **Perception stage**: Streaming cache-aware FastConformer (Nemotron) audio encoder.
- **Thinker stage**: SGLang runtime hosting either Qwen3.5 hybrid (`9B`, 24 Gated DeltaNet
  + 8 full-attention layers) or Qwen3 dense (`4B`, `1.7B`), paired with batched audio-text
  fusion and barge-in yield heads.
- **Talker stage**: Native Dots.TTS (`talker_backend: native_dots`) streaming audio synthesizer running at
  48 kHz with `ode_steps=10` (default), compiled CUDA-graphed `BatchedDiT` and
  `BatchedPatchEncoder` (`torch.compile(fullgraph=True)`), and pre-warmed cached
  `BatchVocoder`.

| Variant | Backbone | Thinker CUDA Graph | Default `max_sessions` | Typical VRAM (A100-80GB) |
| --- | --- | --- | ---: | ---: |
| `AmphionLive-1.0-9B` | Qwen3.5-9B Hybrid | 1-token full CUDA Graph (`DecodeCudaGraphRunner`) | 8 | ~40 GiB |
| `AmphionLive-1.0-4B` | Qwen3-4B Dense | Prefill CUDA Graph (`O4`) | 16 | ~46 GiB |
| `AmphionLive-1.0-1.7B` | Qwen3-1.7B Dense | Prefill CUDA Graph (`O4`) | 24 | ~40 GiB |

## 1. Export a native training checkpoint

Use the [AmphionLive branch of SGLang-Omni](https://github.com/AmphionTeam/amphionlive-sglang-omni/tree/feat/amphionlive)
(repository access is currently required).

```bash
git clone -b feat/amphionlive https://github.com/AmphionTeam/amphionlive-sglang-omni.git
cd amphionlive-sglang-omni
```

The [exporter](https://github.com/AmphionTeam/amphionlive-sglang-omni/blob/a48a2b53db40fb77bf0d20a98ff03752a4e71fa3/scripts/export_amphionlive.py)
reads a native training directory containing `duplex_config.json`, `heads.pt`,
`audio_proj.pt` and either `lm.pt` or `lora.pt`. LoRA also needs `thinker_lora.rank`
and `thinker_lora.alpha` in the config. For a merged Hugging Face release, use the
[native server quick start](../../../model_serving/README.md#quick-start).

For a fresh export, supply the encoder directory and the frontend contract used in
training. Replace the paths below with your local copies. `--base-model` and
`--dots-base` supply the original Thinker and Talker paths when training paths are
unavailable. `--voices-dir` adds optional reference audio.

```bash
python scripts/export_amphionlive.py \
  --checkpoint /path/to/native-checkpoint \
  --base-model /path/to/thinker-base \
  --dots-base /path/to/dots-base \
  --encoder-dir /path/to/encoder \
  --contract /path/to/frontend_contract_v5_1.json \
  --voices-dir /path/to/voices \
  --copy-assets \
  --output /path/to/exported-amphionlive-9b

python scripts/export_amphionlive.py \
  --verify \
  --output /path/to/exported-amphionlive-9b
```

The bundle root holds `model*.safetensors`, `config.json`, `tokenizer.json`,
`amphionlive.json`, `duplex_heads.safetensors` and `frontend_contract.json`.
The other assets live in `encoder/`, `talker/dots_base/` and, if supplied, `voices/`.
Use `--copy-assets` when moving the bundle to another machine. The default export
uses symbolic links, which can pass `--verify` while their source paths are available.

## 2. Start the SGLang-Omni server

From the `amphionlive-sglang-omni` checkout, choose the config for your model.

- `examples/configs/amphionlive_9b.yaml`
- `examples/configs/amphionlive_4b.yaml`
- `examples/configs/amphionlive_1_7b.yaml`

Launch a single-GPU instance serving `/v1/realtime`:

```bash
sgl-omni serve --enable-realtime \
  --config examples/configs/amphionlive_9b.yaml \
  --model-path /path/to/exported-amphionlive-9b \
  --host 127.0.0.1 \
  --port 8080
```

Verify readiness once startup finishes (~4–6 minutes on first cold start including
SGLang CUDA Graph capture, `BatchedDiT` / `BatchedPatchEncoder` Inductor compilation, and
`BatchVocoder` pre-warmup):

```bash
curl -s http://127.0.0.1:8080/health
```

Expected result: HTTP `200`.

### Keep `ode_steps=10`

`ode_steps=10` is the only recommended default. Human A/B listening and UTMOS evaluation
showed clear audio degradation at `ode_steps=6` and `ode_steps=4`; do not lower `ode_steps`
in production.

### Single-GPU 9B FP8

For a single call with 24 GiB free, use the prequantized 9B Thinker with `max_sessions: 1` and `quantization: fp8`. On an A100 with 24 GiB available, this configuration peaked at 22.83 GiB from cold start through the first complete audio reply. The model card includes a script to prepare an inference directory from an existing 9B SGLang-Omni export. [Checkpoint and setup](https://huggingface.co/AmphionLive/AmphionLive-1.0-9B-FP8)

### H20 and multi-GPU tuning

Both FP8 quantization and multi-GPU stage placement are config-only changes in the YAML:

```yaml
# FP8 Thinker quantization on Hopper / H20
quantization: fp8

# Split Talker onto a dedicated second GPU to raise concurrent speaking capacity
stages:
  perception:
    gpu: 0
    gpu_memory_fraction: 0.10
  thinker:
    gpu: 0
    gpu_memory_fraction: 0.55
  talker:
    gpu: 1
    gpu_memory_fraction: 0.60
```

## 3. Connect an AmphionLive host

The AmphionLive web client uses the binary PCM endpoint `/ws/amphionlive` rather than
`/v1/realtime`. Run a FastAPI launcher that mounts it with
`sglang_omni.models.amphionlive.amphion_ws.mount_amphion_ws(app, client=client, pipeline_config=pipeline_config)`
on port `8080` (using the running pipeline's client and configuration), then start the
web host from the AmphionLive repository root:

```bash
node harness/hosts/web/serve.mjs \
  --port 8790 \
  --model ws://127.0.0.1:8080/ws/amphionlive
```

Open `http://localhost:8790/app/` and start a call. The PCM endpoint sends
`session.ready` with `input_sample_rate: 16000`, `output_sample_rate: 48000`,
and `frame_ms: 80`.

## 4. Run benchmarks

A standalone SGLang-Omni serving parity and real-time latency test harness (separate from the official evaluation suite) lives in `model_serving/benchmarks/sglang_omni/`:

```bash
PYTHONPATH=model_serving/benchmarks/sglang_omni python model_serving/benchmarks/sglang_omni/bench_sglang_omni.py run \
  --manifest /path/to/manifest.json \
  --v10-root /path/to/FD-Bench-v1 \
  --v15-root /path/to/FD-Bench-v1.5 \
  --url ws://127.0.0.1:8080/ws/amphionlive \
  --protocol amphion_ws \
  --audio-clock wall \
  --concurrency 1 \
  --concurrency-sweep 2 4 8 \
  --output-dir ./bench_out \
  --report-json ./bench_report.json
```

See [the SGLang-Omni benchmark report](../../lab/amphionlive_sglang_omni_report.md) for full
accuracy parity, wall-clock latency, concurrency scaling, and ablation results.

## Known limitations

- On a single A100-80GB GPU sharing Perception, Thinker, and Talker, 9B sustains real-time
  audio up to 4 concurrent speakers (`audio_rtf` `0.949`, `frame_ms` `77.3 ms` with compiled
  `BatchedDiT` and `BatchedPatchEncoder`) and completes 8 concurrent speakers (`8/8`,
  `audio_rtf` `1.182`). Beyond 4 simultaneous speakers, multi-process GPU time-slicing
  between Talker and Thinker becomes the primary bottleneck; move `stages.talker.gpu` to a
  second GPU to unlock the full standalone Talker throughput (`18.6x` real-time at `N=16`).
- Initial cold start takes ~4–6 minutes due to SGLang CUDA Graph capture, `BatchedDiT` /
  `BatchedPatchEncoder` `torch.compile` warmup, and `BatchVocoder` graph capture.

## Verified on

- NVIDIA A100-SXM4-80GB, CUDA 12/13, Python 3.12, SGLang-Omni (`feat/amphionlive`).
- Official AmphionLive web client (`harness/hosts/web/serve.mjs`) over `/ws/amphionlive`.

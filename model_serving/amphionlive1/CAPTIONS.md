# Optional Qwen caption server

Standalone service that transcribes 16 kHz mono PCM16 into captions, decoupled from the
duplex model, yield head, tool calls, and intent routing. Do not replace model-driven
interruption with captions or external energy segmentation. Off by default with no impact on
model serving.

## Install and start

Install `qwen-asr==0.0.6` in a separate virtual environment (verified with
`transformers==4.57.6` and `torch==2.8.0+cu128`) so it does not modify `transformers` in the
main serving environment. Download the official Apache-2.0 `Qwen/Qwen3-ASR-0.6B` snapshot
(keep its model card; do not commit weights).

```bash
python3 -m venv /opt/amphionlive-caption-env
/opt/amphionlive-caption-env/bin/pip install qwen-asr==0.0.6 transformers==4.57.6 torch==2.8.0
/opt/amphionlive-caption-env/bin/python -m model_serving.amphionlive1.caption_server \
  --model /models/Qwen3-ASR-0.6B --device cpu --threads 4 --port 8802
curl -f http://127.0.0.1:8802/healthz
```

Run from the repository root. The server binds loopback (`127.0.0.1`) only after warm-up
succeeds (`ready=true`); do not expose it publicly. Under systemd, consider `Nice=10`,
`CPUQuota=600%`, and `MemoryMax=8G`. `--device` accepts only `cpu` or `cuda:0`; to target
another GPU, map it with `CUDA_VISIBLE_DEVICES` and verify free VRAM so it does not contend
with live serving.

## Protocol and capacity

- `GET /healthz`: returns `ready` and `model=qwen3-asr-0.6b`.
- `POST /transcribe`: body is raw little-endian 16 kHz mono PCM16, 640–640,000 bytes (even
  length); returns JSON `{text, model, elapsed_ms}`.
- Allows at most 4 in-flight requests with serialized inference. Excess requests or queue
  waits over 15 s return `429`; inference errors return `503`. Callers should fall back to
  default captions without blocking voice.
- Audio and transcripts are never persisted and user text is excluded from access logs.

CPU mode is a reproducible trial setup, not a low-latency SLA. On an H20 host (4 CPU threads,
two ~5 s synthetic clips streamed frame-by-frame), Qwen first-token latency was ~3.9–4.4 s
and final captions arrived at ~10.6–12.3 s from clip start (vs ~0.33 s first token for
Nemotron). Two synthetic clips do not represent real-user accuracy.

## Verification and rollback

```bash
python3 -m unittest model_serving.amphionlive1.test_caption_server
```

Unit tests cover `/healthz`, input bounds, failure recovery, the 4-request cap, and
serialized inference. Production rollout still requires matched-audio accuracy, latency, and
gateway integration tests. To revert to default captions without restarting the duplex model,
disable the gateway's Qwen setting or stop this service. Web, auth, and gateway integration
live outside this repository.

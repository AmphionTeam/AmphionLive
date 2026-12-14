#!/usr/bin/env python3
"""Local mic + speaker full-duplex CLI loop for AmphionLive-1.0 MLX on Apple Silicon.

Matches the sophon-realtime/mac live.py UX:
- Streams 16 kHz microphone audio in 80 ms frames through Perception -> Thinker -> Talker
- Built-in WebRTC AEC3 echo cancellation so speakers work out-of-the-box (--no-aec for headsets)
- Instant playback clear on model barge-in yield

Usage:
  python mac/live.py --model-dir ~/.cache/amphionlive-mlx/mlx-v4.3-1.7b [--lang en|zh] [--voice serena]
"""

from __future__ import annotations

import argparse
import collections
import os
import queue
import sys
import threading
import time
from pathlib import Path

import numpy as np
import sounddevice as sd

MAC_DIR = Path(__file__).resolve().parent
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.aec import EchoCanceller
from amphionlive_mlx.engine import AmphionLiveMLXEngine
from amphionlive_mlx.spec import (
    FRAME_SAMPLES,
    INPUT_SAMPLE_RATE_HZ,
    OUTPUT_SAMPLE_RATE_HZ,
    PCM16_AMPLITUDE_SCALE,
)
from amphionlive_mlx.talker import resample_audio_np


def main() -> None:
    ap = argparse.ArgumentParser(description="Talk live to AmphionLive-1.0 locally on Mac (MLX).")
    ap.add_argument(
        "--model-dir",
        default=os.environ.get(
            "AMPHIONLIVE_MLX_MODEL",
            str(Path.home() / ".cache/amphionlive-mlx/mlx-v4.3-1.7b"),
        ),
    )
    ap.add_argument("--mode", choices=("qa", "delegation"), default="qa")
    ap.add_argument("--memory-tool", action=argparse.BooleanOptionalAction, default=None,
                    help="Enable saved notes and edits, or omit the tool with --no-memory-tool (training default: definition only)")
    ap.add_argument("--lang", choices=("en", "zh"), default="en")
    ap.add_argument("--voice", default="serena")
    ap.add_argument("--talker-backend", choices=("mlx-audio", "dots", "none"), default="mlx-audio")
    ap.add_argument("--ode-steps", type=int, default=4)
    ap.add_argument(
        "--mlx-audio-model",
        default="mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-4bit",
    )
    ap.add_argument("--no-aec", action="store_true", help="Disable WebRTC AEC3 (use with headsets)")
    ap.add_argument("--delay-ms", type=int, default=0, help="Extra speaker->mic delay hint for AEC3")
    ap.add_argument("--in", dest="din", default=None, help="Input audio device")
    ap.add_argument("--out", dest="dout", default=None, help="Output audio device")
    ap.add_argument("--list", action="store_true", help="List audio devices and exit")
    args = ap.parse_args()

    if args.list:
        print(sd.query_devices())
        return

    try:
        sd.check_input_settings(device=args.din, samplerate=INPUT_SAMPLE_RATE_HZ, channels=1)
    except Exception as exc:  # noqa: BLE001
        sys.exit(f"No usable microphone ({exc}). Use --list to inspect devices and --in to pick one.")

    print("Loading AmphionLive-1.0 MLX engine...", flush=True)
    t0 = time.perf_counter()
    engine = AmphionLiveMLXEngine(
        args.model_dir,
        talker_backend=args.talker_backend,  # type: ignore[arg-type]
        ode_steps=args.ode_steps,
        default_voice=args.voice,
        memory_tool=args.memory_tool,
        mlx_audio_model=args.mlx_audio_model,
    )
    session = engine.open_session("live-mic", mode=args.mode, language=args.lang, voice=args.voice)
    print(f"Ready in {time.perf_counter() - t0:.1f}s. Speak whenever you like; Ctrl+C to quit.", flush=True)

    # Audio queues at 16 kHz (320-sample = 20 ms callbacks, 4 callbacks = 80 ms frame)
    cb_frames = 320
    spk_buf: collections.deque[float] = collections.deque()
    spk_lock = threading.Lock()
    played_q: queue.Queue[np.ndarray] = queue.Queue(maxsize=500)
    mic_q: queue.Queue[np.ndarray] = queue.Queue(maxsize=500)

    def enqueue_playback(pcm16_bytes: bytes | None, sr: int) -> None:
        with spk_lock:
            if pcm16_bytes is None:
                spk_buf.clear()
                return
            arr = np.frombuffer(pcm16_bytes, dtype="<i2").astype(np.float32) / PCM16_AMPLITUDE_SCALE
            arr_16k = resample_audio_np(arr, sr, INPUT_SAMPLE_RATE_HZ)
            spk_buf.extend(arr_16k.tolist())

    def out_cb(outdata: np.ndarray, frames: int, _t: object, _status: object) -> None:
        with spk_lock:
            n = min(frames, len(spk_buf))
            y = (
                np.fromiter((spk_buf.popleft() for _ in range(n)), dtype=np.float32, count=n)
                if n
                else np.zeros(0, dtype=np.float32)
            )
        if n < frames:
            y = np.pad(y, (0, frames - n))
        outdata[:, 0] = y
        try:
            played_q.put_nowait(y.copy())
        except queue.Full:
            pass

    def in_cb(indata: np.ndarray, _frames: int, _t: object, _status: object) -> None:
        try:
            mic_q.put_nowait(indata[:, 0].copy())
        except queue.Full:
            pass

    ins = sd.InputStream(
        device=args.din, samplerate=INPUT_SAMPLE_RATE_HZ, channels=1, blocksize=cb_frames, dtype="float32", callback=in_cb
    )
    outs = sd.OutputStream(
        device=args.dout, samplerate=INPUT_SAMPLE_RATE_HZ, channels=1, blocksize=cb_frames, dtype="float32", callback=out_cb
    )

    aec: EchoCanceller | None = None
    if not args.no_aec:
        lat_ms = int(round((ins.latency + outs.latency) * 1000)) + args.delay_ms
        aec = EchoCanceller(delay_ms=lat_ms)
        if aec.enabled:
            print(f"WebRTC AEC3 active (device delay hint: {lat_ms} ms).", flush=True)

    mic_accum = np.zeros(0, dtype=np.float32)
    far_accum = np.zeros(0, dtype=np.float32)

    with ins, outs:
        try:
            while True:
                chunk = mic_q.get()
                if aec is not None and aec.enabled:
                    while far_accum.size < chunk.size:
                        try:
                            far_accum = np.concatenate([far_accum, played_q.get(timeout=0.05)])
                        except queue.Empty:
                            far_accum = np.concatenate([far_accum, np.zeros(cb_frames, dtype=np.float32)])
                    far_seg = far_accum[: chunk.size]
                    far_accum = far_accum[chunk.size :]
                    chunk = aec.process(chunk, far_seg)
                mic_accum = np.concatenate([mic_accum, chunk])
                while mic_accum.size >= FRAME_SAMPLES:
                    frame = mic_accum[:FRAME_SAMPLES]
                    mic_accum = mic_accum[FRAME_SAMPLES:]
                    out = engine.step_float32_frame(session, frame, eos=False)
                    out.warn_undispatched_tools("mac/live.py")
                    if out.reply_started:
                        print("\nAssistant: ", end="", flush=True)
                    if out.text_delta:
                        print(out.text_delta, end="", flush=True)
                    if out.yield_fired:
                        enqueue_playback(None, out.output_sample_rate_hz)
                        print(" [barge-in yield]", flush=True)
                    for patch in out.pcm_patches:
                        enqueue_playback(patch, out.output_sample_rate_hz)
                    if out.reply_finished and not out.yield_fired:
                        print("", flush=True)
        except KeyboardInterrupt:
            print("\nBye.", flush=True)
            os._exit(0)


if __name__ == "__main__":
    main()

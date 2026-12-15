#!/usr/bin/env python3
"""Local mic + speaker full-duplex CLI loop for AmphionLive-1.0 MLX on Apple Silicon.

Matches the sophon-realtime/mac live.py UX:
- Streams 16 kHz microphone audio in 80 ms frames through Perception -> Thinker -> Talker
- Built-in WebRTC AEC3 echo cancellation so speakers work out-of-the-box (--no-aec for headsets)
- Barge-in clears unfinished speech and lets a short final tail play out

Usage:
  python mac/live.py --model-dir ~/.cache/amphionlive-mlx/mlx-v4.3-9b --pair-listening [--lang en|zh] [--voice ryan]
"""

from __future__ import annotations

import argparse
import collections
import json
import os
import queue
import sys
import threading
import time
from contextlib import nullcontext
from pathlib import Path

import numpy as np
import sounddevice as sd
from scipy.signal import firwin, lfilter

MAC_DIR = Path(__file__).resolve().parent
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.aec import EchoCanceller
from amphionlive_mlx.engine import MAX_INPUT_FRAMES, AmphionLiveMLXEngine
from amphionlive_mlx.spec import (
    DEFAULT_MLX_AUDIO_MODEL,
    DEFAULT_VOICE,
    FRAME_SAMPLES,
    INPUT_SAMPLE_RATE_HZ,
    OUTPUT_SAMPLE_RATE_HZ,
    PCM16_AMPLITUDE_SCALE,
    kokoro_model,
)
from amphionlive_mlx.yield_diagnostics import YieldSnapshot

UNDERRUN_FADE_SAMPLES = OUTPUT_SAMPLE_RATE_HZ * 5 // 1000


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
    ap.add_argument("--pair-listening", action="store_true",
                    help="Process two available listening frames together on the 9B bundle")
    ap.add_argument("--memory-tool", action=argparse.BooleanOptionalAction, default=None,
                    help="Enable saved notes and edits, or omit the tool with --no-memory-tool "
                         "(released models default to the definition only)")
    ap.add_argument("--lang", choices=("en", "zh"), default="en")
    ap.add_argument("--voice", default=DEFAULT_VOICE, help="Speaker voice (default: %(default)s)")
    ap.add_argument("--talker-backend", choices=("mlx-audio", "dots", "none"), default="mlx-audio")
    ap.add_argument("--ode-steps", type=int, default=4)
    ap.add_argument(
        "--mlx-audio-model",
        default=DEFAULT_MLX_AUDIO_MODEL,
        type=kokoro_model,
        help="Kokoro weights directory or the default model ID (%(default)s)",
    )
    ap.add_argument("--no-aec", action="store_true", help="Disable WebRTC AEC3 (use with headsets)")
    ap.add_argument("--delay-ms", type=int, default=0, help="Extra speaker->mic delay hint for AEC3")
    ap.add_argument("--in", dest="din", default=None, help="Input audio device")
    ap.add_argument("--out", dest="dout", default=None, help="Output audio device")
    ap.add_argument("--list", action="store_true", help="List audio devices and exit")
    ap.add_argument("--min-user-speech-frames", type=int, metavar="N",
                    help="Minimum qualifying 80 ms blocks before interrupting (default: model preset)")
    ap.add_argument("--talk-over-rms", type=float, metavar="LEVEL",
                    help="Microphone RMS floor during playback (default: 0.02). Lower only for quiet headset input")
    ap.add_argument(
        "--yield-trace", type=Path, metavar="FILE",
        help="Create a JSONL trace of interruption decisions and playback timing (no audio or transcripts)",
    )
    args = ap.parse_args()

    if args.min_user_speech_frames is not None and args.min_user_speech_frames < 1:
        ap.error("--min-user-speech-frames must be at least 1")
    if args.talk_over_rms is not None and not 0.0 < args.talk_over_rms <= 1.0:
        ap.error("--talk-over-rms must be in (0, 1]")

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
        pair_listening=args.pair_listening,
        ode_steps=args.ode_steps,
        default_voice=args.voice,
        memory_tool=args.memory_tool,
        mlx_audio_model=args.mlx_audio_model,
    )
    overrides = {}
    if args.min_user_speech_frames is not None:
        overrides["min_user_speech_frames"] = args.min_user_speech_frames
    session = engine.open_session("live-mic", mode=args.mode, language=args.lang, voice=args.voice,
                                  decode_overrides=overrides)
    session.thinker.talk_over_rms_threshold = args.talk_over_rms
    session.drops_superseded_audio = args.talker_backend == "mlx-audio"
    print(f"Ready in {time.perf_counter() - t0:.1f}s. Speak whenever you like; Ctrl+C to quit.", flush=True)

    # Mic at 16 kHz, speaker at the engine's 48 kHz, both in 20 ms callbacks (4 mic callbacks = 80 ms frame)
    cb_frames = 320
    out_ratio = OUTPUT_SAMPLE_RATE_HZ // INPUT_SAMPLE_RATE_HZ
    out_cb_frames = cb_frames * out_ratio
    # The AEC reference must be 16 kHz: low-pass and decimate the played audio with a filter whose state carries
    # across callbacks, so block edges add no clicks.
    ref_taps = firwin(96, 0.9 * INPUT_SAMPLE_RATE_HZ / 2, fs=OUTPUT_SAMPLE_RATE_HZ).astype(np.float32)
    ref_state = np.zeros(ref_taps.size - 1, dtype=np.float32)
    spk_buf: collections.deque[float] = collections.deque()
    finishing: collections.deque[float] = collections.deque()
    segment_id: int | None = None
    segment_samples = 0
    segment_muted = False
    playback_started = False
    playback_complete = False
    fade_in = np.linspace(0, 1, UNDERRUN_FADE_SAMPLES, dtype=np.float32)
    fade_out = fade_in[::-1]
    resume_left = 0
    last_sample: float | None = None
    spk_lock = threading.Lock()
    zero_fill_samples = 0
    played_q: queue.Queue[np.ndarray] = queue.Queue(maxsize=500)
    mic_q: queue.Queue[np.ndarray] = queue.Queue(maxsize=500)

    def patch_samples(patch: bytes) -> list[float]:
        return (np.frombuffer(patch, dtype="<i2").astype(np.float32) / PCM16_AMPLITUDE_SCALE).tolist()

    def enqueue(rid: int | None, samples: list[float]) -> None:
        nonlocal segment_id, segment_samples, segment_muted
        if rid != segment_id:
            segment_id, segment_samples, segment_muted = rid, 0, False
        if not segment_muted:
            spk_buf.extend(samples)
            segment_samples += len(samples)

    def play_during_tool(patch: bytes) -> None:
        samples = patch_samples(patch)
        with spk_lock:
            enqueue(session.audio_reply_id, samples)

    session.on_audio = play_during_tool

    def finish_short_tail(samples: int, allowance: int) -> bool:
        # Called under spk_lock only after the active Talker's final patch.
        # A later interruption may clear the next reply without cutting this one.
        if playback_started and 0 < len(spk_buf) < samples and len(spk_buf) <= allowance:
            finishing.extend(spk_buf)
            spk_buf.clear()
            return True
        return False

    def out_cb(outdata: np.ndarray, frames: int, _t: object, _status: object) -> None:
        nonlocal zero_fill_samples, ref_state, playback_started, resume_left, last_sample
        y = outdata[:, 0]
        with spk_lock:
            protected = min(frames, len(finishing))
            n = min(frames, protected + len(spk_buf))
            if args.yield_trace:
                # Also includes intentional silence between replies.
                zero_fill_samples += frames - n
            if n:
                y[:n] = np.fromiter(((finishing or spk_buf).popleft() for _ in range(n)), dtype=np.float32, count=n)
            y[n:] = 0
            if resume_left and n:
                count = min(resume_left, n)
                y[:count] *= fade_in[-resume_left:][:count]
                resume_left -= count
            if n > protected:
                playback_started = True
                last_sample = y[n - 1]
            if playback_complete:
                last_sample = None
            elif n < frames and last_sample is not None:
                # Fade only on a real gap. An exact block boundary becomes a gap only
                # when the next callback arrives empty, so release the last sample there.
                count = min(n - protected, UNDERRUN_FADE_SAMPLES)
                y[n - count:n] *= fade_out[:count]
                extra = min(frames - n, UNDERRUN_FADE_SAMPLES - count)
                if extra:
                    np.multiply(last_sample, fade_out[count:count + extra], out=y[n:n + extra])
                last_sample = None
                resume_left = UNDERRUN_FADE_SAMPLES
        ref, ref_state = lfilter(ref_taps, 1.0, y, zi=ref_state)
        try:
            played_q.put_nowait(ref[::out_ratio].astype(np.float32))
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
        device=args.dout,
        samplerate=OUTPUT_SAMPLE_RATE_HZ,
        channels=1,
        blocksize=out_cb_frames,
        dtype="float32",
        callback=out_cb,
    )

    aec: EchoCanceller | None = None
    if not args.no_aec:
        lat_ms = int(round((ins.latency + outs.latency) * 1000)) + args.delay_ms
        aec = EchoCanceller(delay_ms=lat_ms)
        if aec.enabled:
            print(f"WebRTC AEC3 active (device delay hint: {lat_ms} ms).", flush=True)

    mic_accum = np.zeros(0, dtype=np.float32)
    far_accum = np.zeros(0, dtype=np.float32)
    paired = args.pair_listening and engine.pair_listening
    input_limit = FRAME_SAMPLES * (MAX_INPUT_FRAMES if paired else 1)

    # Line buffering preserves the last decision even on immediate Ctrl+C exit.
    trace_file = args.yield_trace.open("x", encoding="utf-8", buffering=1) if args.yield_trace else nullcontext()
    with trace_file as trace, ins, outs:
        try:
            while True:
                while mic_accum.size < input_limit:
                    if mic_accum.size < FRAME_SAMPLES:
                        chunk = mic_q.get()
                    else:
                        # A full frame is ready. Never wait for more mic samples or
                        # an echo reference, and leave unmatched input in the queue.
                        if mic_q.empty():
                            break
                        try:
                            if aec is not None and aec.enabled:
                                while far_accum.size < cb_frames:
                                    far_accum = np.concatenate([far_accum, played_q.get_nowait()])
                            chunk = mic_q.get_nowait()
                        except queue.Empty:
                            break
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
                    active = session.thinker.active_reply
                    draining = active is not None and active.reply_id == session.draining_reply_id
                    # Snapshot the old turn before inference can replace its accounting.
                    if draining:
                        samples_sent, allowance = session.audio_samples, session.finish_samples
                    with spk_lock:
                        queued_samples = len(finishing) + len(spk_buf)
                        finishing_tail = draining and finish_short_tail(samples_sent, allowance)
                        pending = bool(spk_buf)
                    if trace:
                        queued = 1000 * queued_samples / OUTPUT_SAMPLE_RATE_HZ
                        before = YieldSnapshot.before_step(
                            session.thinker, queued, draining_reply_id=session.draining_reply_id,
                            finishing_tail=finishing_tail,
                        )
                    # Preview complete frames only. Each still takes its normal turn below.
                    preview_samples = mic_accum.size // FRAME_SAMPLES * FRAME_SAMPLES
                    if paired and preview_samples:
                        out = engine.step_float32_frame(
                            session, frame, playback_pending=pending, queued_pcm=mic_accum[:preview_samples],
                        )
                    else:
                        out = engine.step_float32_frame(session, frame, playback_pending=pending)
                    out.warn_undispatched_tools("mac/live.py")
                    if out.reply_started:
                        print("\nAssistant: ", end="", flush=True)
                    if out.text_delta:
                        print(out.text_delta, end="", flush=True)
                    # mlx-audio drops old clauses when a new reply supersedes them.
                    # Drop their queued samples too, before appending the new audio.
                    # Dots instead finishes its current turn and queues the next one.
                    superseded = (
                        args.talker_backend == "mlx-audio"
                        and out.previous_reply_done_reason == "next_reply"
                        and out.reply_started and not out.reply_finished
                    )
                    patches = [patch_samples(patch) for patch in out.pcm_patches]
                    with spk_lock:
                        if out.yield_fired or superseded:
                            # The device may have crossed the cutoff during inference.
                            if draining:
                                finish_short_tail(samples_sent, allowance)
                            spk_buf.clear()
                        if out.yield_fired or out.reply_started:
                            playback_started = False
                            resume_left = 0
                            last_sample = None
                        # A streaming repeat may be retracted only while its entire
                        # segment is still queued. Preserve earlier speech and protected tails.
                        if (out.retract_audio_id is not None and out.retract_audio_id == segment_id
                                and not segment_muted and len(spk_buf) >= segment_samples):
                            for _ in range(segment_samples):
                                spk_buf.pop()
                            segment_muted = True
                        # Publish the final patch and its completion marker together.
                        for samples in patches:
                            enqueue(out.audio_reply_id, samples)
                        playback_complete = session.draining_reply_id is not None or out.reply_finished
                    if out.yield_fired:
                        print(" [barge-in yield]", flush=True)
                    if trace:
                        with spk_lock:
                            queued = 1000 * (len(finishing) + len(spk_buf)) / OUTPUT_SAMPLE_RATE_HZ
                            zero_fill_ms = 1000 * zero_fill_samples / OUTPUT_SAMPLE_RATE_HZ
                            zero_fill_samples = 0
                        record = before.record(
                            session.thinker, out, user_frame_lag=engine.spec.user_frame_lag,
                            queued_ms=queued, zero_fill_ms=zero_fill_ms,
                            mic_backlog_ms=1000 * (mic_q.qsize() * cb_frames + mic_accum.size) / INPUT_SAMPLE_RATE_HZ,
                        )
                        print(json.dumps(record), file=trace)
                    if out.reply_finished and not out.yield_fired:
                        print("", flush=True)
        except KeyboardInterrupt:
            print("\nBye.", flush=True)
            os._exit(0)


if __name__ == "__main__":
    main()

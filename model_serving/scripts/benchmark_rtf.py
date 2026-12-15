#!/usr/bin/env python3
"""RTF baseline benchmark for the amphionlive1 batched_server.

Runs N concurrent sessions against the model WebSocket (direct 127.0.0.1, no auth),
measures three numbers per session:

  ttfa_ms    – wall-clock ms from sending the text trigger to the first audio binary frame
  audio_rtf  – wall_time / audio_duration for the full reply (< 1.0 = faster than real-time)
  frame_ms   – per-frame Thinker step time observed from stats events

Run on the GPU node where the server is live:

    python scripts/benchmark_rtf.py                         # 1 2 4 8 sessions
    python scripts/benchmark_rtf.py --sessions 1 4          # only 1 and 4
    python scripts/benchmark_rtf.py --url ws://127.0.0.1:8791  # standby

Needs: websockets (included in the runtime env)
"""
from __future__ import annotations

import argparse
import asyncio
import json
import statistics
import sys
import time
from typing import Optional

import numpy as np

try:
    from websockets.asyncio.client import connect
    from websockets.exceptions import ConnectionClosed
except ImportError:
    sys.exit("websockets not found – run inside the model serving runtime env")

# ── protocol constants ─────────────────────────────────────────────────────────
FRAME_MS = 80
INPUT_SR = 16000
OUTPUT_SR = 48000
FRAME_SAMPLES = INPUT_SR * FRAME_MS // 1000      # 1280 samples per frame
SILENCE_FRAME = np.zeros(FRAME_SAMPLES, dtype="<i2").tobytes()

# How many silence frames to send before injecting the text trigger.
# 5 × 80 ms = 400 ms lets the Thinker warm up for this session.
WARMUP_FRAMES = 5

# Text prompt: short and predictable so the model always replies.
TRIGGER_TEXT = "请用一两句话做个简单自我介绍。"

# Hard timeout: if no reply.done arrives within this many seconds, give up.
MAX_WAIT_S = 45


# ── single session ─────────────────────────────────────────────────────────────

async def one_session(url: str, idx: int) -> dict:
    ttfa_ms: Optional[float] = None
    audio_bytes = 0
    reply_wall_start: Optional[float] = None
    reply_wall_end: Optional[float] = None
    frame_ms_samples: list[float] = []
    frames_sent = 0
    trigger_time: Optional[float] = None
    done = asyncio.Event()
    error_msg: Optional[str] = None

    try:
        async with connect(url, max_size=2 ** 22, open_timeout=10) as ws:
            await ws.send(json.dumps({
                "type": "session.start", "mode": "qa",
                "delegation_asr": False,
                "memories": [], "voice": "serena",
            }))
            ready_raw = await asyncio.wait_for(ws.recv(), timeout=15)
            ready = json.loads(ready_raw)
            if ready.get("type") != "session.ready":
                return {"session": idx, "error": f"expected session.ready, got {ready}"}

            async def recv():
                nonlocal ttfa_ms, audio_bytes, reply_wall_start, reply_wall_end, error_msg
                try:
                    async for msg in ws:
                        if isinstance(msg, bytes):
                            if reply_wall_start is None:
                                reply_wall_start = time.perf_counter()
                                if trigger_time is not None:
                                    ttfa_ms = (reply_wall_start - trigger_time) * 1000
                            audio_bytes += len(msg)
                        else:
                            ev = json.loads(msg)
                            t = ev.get("type", "")
                            if t in ("reply.done", "reply.end"):
                                reply_wall_end = time.perf_counter()
                                done.set()
                                return
                            elif t == "error":
                                error_msg = ev.get("message", "unknown")
                                done.set()
                                return
                            elif t == "stats":
                                v = ev.get("frame_ms_p50")
                                if v is not None:
                                    frame_ms_samples.append(float(v))
                except ConnectionClosed:
                    done.set()

            recv_task = asyncio.create_task(recv())
            try:
                clock = time.perf_counter()
                while not done.is_set():
                    await ws.send(SILENCE_FRAME)
                    frames_sent += 1

                    if frames_sent == WARMUP_FRAMES:
                        trigger_time = time.perf_counter()
                        await ws.send(json.dumps({
                            "type": "input.text", "role": "user",
                            "text": TRIGGER_TEXT,
                        }))

                    # real-time pacing: next frame at clock + frames_sent × 80ms
                    sleep = clock + frames_sent * FRAME_MS / 1000 - time.perf_counter()
                    if sleep > 0:
                        await asyncio.sleep(sleep)

                    if time.perf_counter() - (trigger_time or clock) > MAX_WAIT_S:
                        error_msg = "timeout waiting for reply"
                        break

                await ws.send(json.dumps({"type": "session.end"}))
                await asyncio.wait_for(recv_task, timeout=5)
            finally:
                recv_task.cancel()
                await asyncio.gather(recv_task, return_exceptions=True)

    except Exception as exc:
        return {"session": idx, "error": str(exc)}

    if error_msg:
        return {"session": idx, "error": error_msg,
                "audio_bytes": audio_bytes, "ttfa_ms": ttfa_ms}

    audio_secs = audio_bytes / 2 / OUTPUT_SR
    wall = (reply_wall_end - reply_wall_start) if (reply_wall_end and reply_wall_start) else None
    audio_rtf = wall / audio_secs if (wall and audio_secs > 0) else None

    return {
        "session": idx,
        "ttfa_ms": round(ttfa_ms, 1) if ttfa_ms is not None else None,
        "audio_secs": round(audio_secs, 3),
        "wall_secs": round(wall, 3) if wall else None,
        "audio_rtf": round(audio_rtf, 3) if audio_rtf is not None else None,
        "frame_ms_p50_obs": (round(statistics.median(frame_ms_samples), 2)
                             if frame_ms_samples else None),
    }


# ── multi-session run ──────────────────────────────────────────────────────────

async def run_parallel(url: str, n: int) -> list[dict]:
    return list(await asyncio.gather(*(one_session(url, i) for i in range(n))))


def _stat(vals: list[float], label: str) -> str:
    if not vals:
        return f"{label}: –"
    mean = statistics.mean(vals)
    mn, mx = min(vals), max(vals)
    p50 = statistics.median(vals)
    return (f"{label}: mean={mean:.1f}  p50={p50:.1f}  "
            f"min={mn:.1f}  max={mx:.1f}")


def main() -> None:
    parser = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("--url", default="ws://127.0.0.1:8767",
                        help="WebSocket URL of the model server")
    parser.add_argument("--sessions", type=int, nargs="+", default=[1, 2, 4, 8],
                        help="Concurrent session counts to test, in order")
    args = parser.parse_args()

    print(f"amphionlive1 RTF baseline benchmark")
    print(f"url      : {args.url}")
    print(f"trigger  : {TRIGGER_TEXT!r}")
    print(f"sessions : {args.sessions}\n")

    summary_rows: list[dict] = []

    for n in args.sessions:
        print(f"── {n} concurrent session(s) ──────────────────────────────────")
        t0 = time.perf_counter()
        results = asyncio.run(run_parallel(args.url, n))
        wall_total = time.perf_counter() - t0

        errors = [r for r in results if "error" in r]
        ok = [r for r in results if "error" not in r]

        for r in results:
            if "error" in r:
                print(f"  [{r['session']}] ERROR: {r['error']}")
            else:
                print(f"  [{r['session']}]  ttfa={r['ttfa_ms']} ms  "
                      f"audio={r['audio_secs']} s  wall={r['wall_secs']} s  "
                      f"audio_rtf={r['audio_rtf']}  "
                      f"frame_ms={r['frame_ms_p50_obs']}")

        if ok:
            ttfas = [r["ttfa_ms"] for r in ok if r["ttfa_ms"] is not None]
            rtfs = [r["audio_rtf"] for r in ok if r["audio_rtf"] is not None]
            fms = [r["frame_ms_p50_obs"] for r in ok if r["frame_ms_p50_obs"] is not None]

            if ttfas:
                print(f"  {_stat(ttfas, 'TTFA (ms)')}")
            if rtfs:
                print(f"  {_stat(rtfs, 'audio_rtf')}")
            if fms:
                print(f"  {_stat(fms, 'frame_ms_p50_obs')}")
            print(f"  wall_total={wall_total:.1f}s  ok={len(ok)}/{n}  errors={len(errors)}")

            row = {
                "n_sessions": n,
                "ok": len(ok),
                "errors": len(errors),
                "ttfa_ms_mean": round(statistics.mean(ttfas), 1) if ttfas else None,
                "ttfa_ms_p50": round(statistics.median(ttfas), 1) if ttfas else None,
                "audio_rtf_mean": round(statistics.mean(rtfs), 3) if rtfs else None,
                "audio_rtf_max": round(max(rtfs), 3) if rtfs else None,
                "frame_ms_mean": round(statistics.mean(fms), 2) if fms else None,
            }
        else:
            row = {"n_sessions": n, "ok": 0, "errors": len(errors)}
        summary_rows.append(row)
        print()

    print("── summary ────────────────────────────────────────────────────────")
    header = f"{'N':>3}  {'ok':>4}  {'ttfa_ms p50':>12}  {'audio_rtf mean':>15}  {'frame_ms':>9}"
    print(header)
    for r in summary_rows:
        ttfa = f"{r.get('ttfa_ms_p50', '–'):>12}"
        rtf = f"{r.get('audio_rtf_mean', '–'):>15}"
        fm = f"{r.get('frame_ms_mean', '–'):>9}"
        print(f"{r['n_sessions']:>3}  {r['ok']:>4}  {ttfa}  {rtf}  {fm}")


if __name__ == "__main__":
    main()

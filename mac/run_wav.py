#!/usr/bin/env python3
"""Offline full-duplex WAV inference & Apple Silicon MLX benchmark CLI.

Usage:
  python mac/run_wav.py --model-dir ~/.cache/amphionlive-mlx/mlx-v4.3-9b --pair-listening \
    --input sample.wav --output mac/results/out.wav --stereo mac/results/duplex.wav
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import sys
from pathlib import Path

MAC_DIR = Path(__file__).resolve().parent
if str(MAC_DIR) not in sys.path:
    sys.path.insert(0, str(MAC_DIR))

from amphionlive_mlx.engine import AmphionLiveMLXEngine
from amphionlive_mlx.spec import DEFAULT_MLX_AUDIO_MODEL, DEFAULT_VOICE, kokoro_model


def main() -> None:
    ap = argparse.ArgumentParser(description="Run offline full-duplex WAV inference on AmphionLive MLX.")
    ap.add_argument(
        "--model-dir",
        default=os.environ.get(
            "AMPHIONLIVE_MLX_MODEL",
            str(Path.home() / ".cache/amphionlive-mlx/mlx-v4.3-1.7b"),
        ),
    )
    ap.add_argument("--input", required=True, help="Input user WAV file (auto-resampled to 16 kHz)")
    ap.add_argument("--output", default=None, help="Output assistant-only WAV path")
    ap.add_argument("--stereo", default=None, help="Output stereo duplex WAV path (L=user, R=assistant)")
    ap.add_argument("--mode", choices=("qa", "delegation"), default="qa")
    ap.add_argument("--pair-listening", action="store_true",
                    help="Process two available listening frames together on the 9B bundle")
    ap.add_argument("--lang", choices=("en", "zh"), default="en")
    ap.add_argument("--voice", default=DEFAULT_VOICE, help="Speaker voice (default: %(default)s)")
    ap.add_argument("--talker-backend", choices=("mlx-audio", "dots", "none"), default="mlx-audio")
    ap.add_argument("--ode-steps", type=int, default=4)
    ap.add_argument("--lead-trim-ms", type=int, default=160)
    ap.add_argument(
        "--mlx-audio-model",
        default=DEFAULT_MLX_AUDIO_MODEL,
        type=kokoro_model,
        help="Kokoro weights directory or the default model ID (%(default)s)",
    )
    ap.add_argument("--tail-silence-s", type=float, default=3.0)
    ap.add_argument("--max-seconds", type=float, default=None)
    ap.add_argument("--json-out", default=None, help="Optional JSON metrics dump path")
    ap.add_argument("--memory-tool", action=argparse.BooleanOptionalAction, default=None,
                    help="Enable saved notes and edits, or omit the tool with --no-memory-tool "
                         "(released models default to the definition only)")
    args = ap.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    engine = AmphionLiveMLXEngine(
        args.model_dir,
        talker_backend=args.talker_backend,  # type: ignore[arg-type]
        ode_steps=args.ode_steps,
        lead_trim_ms=args.lead_trim_ms,
        default_voice=args.voice,
        memory_tool=args.memory_tool,
        pair_listening=args.pair_listening,
        mlx_audio_model=args.mlx_audio_model,
    )
    report = engine.run_wav_file(
        args.input,
        output_wav=args.output,
        stereo_duplex_wav=args.stereo,
        mode=args.mode,
        language=args.lang,
        voice=args.voice,
        tail_silence_s=args.tail_silence_s,
        max_seconds=args.max_seconds,
    )
    report["load_timings_s"] = engine.load_timings_s
    report["pair_listening"] = engine.pair_listening
    report["talker_backend"] = args.talker_backend
    if args.talker_backend == "mlx-audio":
        report["mlx_audio_model"] = args.mlx_audio_model
    report["ode_steps"] = args.ode_steps
    print(json.dumps(report, indent=2, ensure_ascii=False))
    if args.json_out:
        p = Path(args.json_out)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()

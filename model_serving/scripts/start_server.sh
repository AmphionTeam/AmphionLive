#!/usr/bin/env bash
# Start the FlexiSLM duplex server on this GPU node, detached, with a log.
#
#   CKPT=/path/to/checkpoint-4000 bash scripts/start_server.sh
#   CKPT=... PORT=8766 GPU=1 bash scripts/start_server.sh
#   CKPT=... bash scripts/start_server.sh --start-pad-bias 0          # extra flags go to the server
#
# PY: the environment's python (default: python on PATH, e.g. after `conda activate <env>`).
# It binds 127.0.0.1:PORT; reach it from a laptop with `ssh -N -L 8765:127.0.0.1:PORT ...` (README).
# Loading takes 5-15 min; the log says "listening on ws://..." when it is ready. One session at a time.
# Every session is recorded under runs/recordings/.
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
PY="${PY:-python}"
CKPT="${CKPT:?set CKPT to the checkpoint directory (the one with lm.pt or lora.pt, heads.pt, ...)}"
PORT="${PORT:-8765}"
GPU="${GPU:-0}"
LOG_DIR="${LOG_DIR:-$ROOT/runs}"
mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/server_$(hostname)_${PORT}.log"

# lm.pt, or lora.pt (LoRA checkpoints); the talker files are optional (without them dots speaks as released).
[[ -f "$CKPT/lm.pt" || -f "$CKPT/lora.pt" ]] || { echo "missing $CKPT/lm.pt (or lora.pt)" >&2; exit 1; }
for f in audio_proj.pt heads.pt; do
  [[ -f "$CKPT/$f" ]] || { echo "missing $CKPT/$f" >&2; exit 1; }
done
if [[ ! -d "$ROOT/third_party/dots.tts/src" && -z "${FLEXISLM_DOTS_SRC:-}" ]]; then
  echo "missing third_party/dots.tts: run scripts/setup_env.sh (or set FLEXISLM_DOTS_SRC)" >&2
  exit 1
fi
if ss -ltn 2>/dev/null | grep -q "127.0.0.1:$PORT "; then
  echo "port $PORT is taken on this node: stop that server or set PORT" >&2
  exit 1
fi

cd "$ROOT"
CUDA_VISIBLE_DEVICES="$GPU" PYTHONPATH="$ROOT${PYTHONPATH:+:$PYTHONPATH}" setsid nohup "$PY" -W ignore \
  -m amphionlive1.server --checkpoint "$CKPT" --port "$PORT" "$@" > "$LOG" 2>&1 < /dev/null &
echo "pid $! port $PORT gpu $GPU"
echo "log $LOG   (ready when it prints: listening on ws://127.0.0.1:$PORT)"

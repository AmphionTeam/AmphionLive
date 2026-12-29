#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
export FAST_RUA_ROOT="$PWD/.runtime/Fast-RUA"
source "$FAST_RUA_ROOT/harness/.bench-data/libero-pro/env.sh"
export PYTHONPATH="$FAST_RUA_ROOT/harness/src:$FAST_RUA_ROOT"
export PYTHONHASHSEED=0 OPENAI_API_KEY=local-eval NO_PROXY=localhost,127.0.0.1
export MUJOCO_GL=osmesa PYOPENGL_PLATFORM=osmesa LP_NUM_THREADS=2
umask 077
exec "$LIBERO_BENCH_PY" live_console.py "$@"

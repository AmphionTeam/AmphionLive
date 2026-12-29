#!/usr/bin/env bash
# Fast-RUA starts the LIBERO subprocess with a single inherited RPC descriptor.
set -eu
cd "$(dirname "$0")"
[[ $# = 3 && $1 = -m && $2 = rua_harness.benches.libero.server && $3 =~ ^[0-9]+$ ]] || exit 64
export PYTHONPATH="${FAST_RUA_ROOT:?}/harness/src"
exec "${LIBERO_BENCH_PY:?}" live_camera.py "$3"

#!/usr/bin/env bash
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
exec "${PY:-python3}" "$ROOT/worker_launcher.py" "$@" --stop

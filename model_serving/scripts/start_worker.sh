#!/usr/bin/env bash
# Keep this foreground supervisor under systemd; configuration is a private JSON file.
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
exec "${PY:-python3}" "$ROOT/worker_launcher.py" "$@"

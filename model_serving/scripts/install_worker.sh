#!/usr/bin/env bash
# First installation and subsequent starts use the same idempotent bootstrap.
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
exec "$ROOT/start_worker.sh" "$@"

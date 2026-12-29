#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
revision=f95a31a55b8916001459fae9d837d9a25deca2a3
root="$PWD/.runtime/Fast-RUA"
if [[ ! -d "$root/.git" ]]; then
    if [[ -e "$root" ]]; then echo "Move the existing $root aside first" >&2; exit 1; fi
    git init -q "$root"
    git -C "$root" fetch --depth=1 https://github.com/Lavoisier7/Fast-RUA.git "$revision"
    git -C "$root" switch --detach FETCH_HEAD
fi
[[ $(git -C "$root" rev-parse HEAD) = "$revision" ]] || { echo "Unexpected Fast-RUA revision" >&2; exit 1; }
git -C "$root" diff --exit-code HEAD -- harness examples/duplex_voice serving
if [[ ${1:-} = --source-only ]]; then exit 0; fi
export BASE_PY="${BASE_PY:-python3.11}"
bash "$root/harness/scripts/setup/setup_libero.sh"
source "$root/harness/.bench-data/libero-pro/env.sh"
"$LIBERO_BENCH_PY" -m pip install -r "$root/harness/requirements.txt"
if command -v espeak-ng >/dev/null; then
    "$LIBERO_BENCH_PY" voice_inputs.py
else
    echo "Microphone only. Install espeak-ng and run voice_inputs.py for scripted speech."
fi

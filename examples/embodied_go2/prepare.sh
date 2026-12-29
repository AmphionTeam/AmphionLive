#!/usr/bin/env bash
# Build a disposable working copy. Never change an existing simulator checkout.
set -euo pipefail
cd "$(dirname "$0")"
revision=6b6fd9af5f3e6293ff15eb5ca61b4df3730199d3
if [[ -e .runtime || -L .runtime ]]; then
  echo "Move the previous .runtime directory aside before rebuilding." >&2
  exit 1
fi
work=$(mktemp -d "$PWD/.build-XXXXXXXX")
echo "Preparing simulator in $work"
if [[ -n ${GO2_UPSTREAM:-} ]]; then
  git clone --no-checkout --local -- "$GO2_UPSTREAM" "$work"
else
  git init -q "$work"
  git -C "$work" fetch --depth=1 https://github.com/syswonder/robot-unitree-go2-mujoco.git "$revision"
fi
git -C "$work" checkout --detach "$revision"
test "$(git -C "$work" rev-parse HEAD)" = "$revision"
git -C "$work" apply --unidiff-zero "$PWD/web.patch"
cp -R web/src web/tests "$work/"
(cd "$work" && npm ci --ignore-scripts --no-audit --no-fund)
mv "$work" .runtime
echo "Ready. Run python voice/server.py"

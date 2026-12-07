#!/usr/bin/env bash
# Use an isolated managed interpreter when host Python is absent/too old.
set -euo pipefail
candidate=${PY:-python3}
if command -v "$candidate" >/dev/null 2>&1 && "$candidate" -c 'import sys; assert sys.version_info >= (3,10)' >/dev/null 2>&1; then
  exec "$candidate" "$@"
fi
if [[ $(uname -s) != Linux ]]; then
  echo 'Automatic missing-Python bootstrap currently supports Linux; install Python 3.10+ on this platform.' >&2
  exit 1
fi
for command in curl tar sha256sum; do
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "Missing prerequisite: $command. Install basic host tools first; no host package manager is changed automatically." >&2
    exit 1
  fi
done
case $(uname -m) in
  x86_64) target=x86_64-unknown-linux-gnu; digest=3adbf5322471b53a61483b4a5d091e70c32231ebc63fd327fae7b844cbcd3e01 ;;
  aarch64) target=aarch64-unknown-linux-gnu; digest=a8e9e3f7e621e212d9663ea28827bd8fb9ec11c453ae88d520b48e969e9ff5db ;;
  *) echo 'Unsupported Linux architecture for automatic Python bootstrap.' >&2; exit 1 ;;
esac
cache=${AMPHIONLIVE_BOOTSTRAP_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/amphionlive-bootstrap}
mkdir -p "$cache"
chmod 0700 "$cache"
if [[ ! -x "$cache/uv-0.9.16/uv" ]]; then
  temporary=$(mktemp -d "$cache/download.XXXXXXXX")
  trap 'rm -rf "$temporary"' EXIT
  curl --fail --location --silent --show-error --retry 3 --proto '=https' --tlsv1.2 \
    "https://github.com/astral-sh/uv/releases/download/0.9.16/uv-$target.tar.gz" -o "$temporary/uv.tar.gz"
  printf '%s  %s\n' "$digest" "$temporary/uv.tar.gz" | sha256sum --check --status
  tar -xzf "$temporary/uv.tar.gz" -C "$temporary"
  mkdir -p "$cache/uv-0.9.16"
  install -m 0700 "$temporary/uv-$target/uv" "$cache/uv-0.9.16/uv"
fi
if [[ -n "${temporary:-}" ]]; then
  rm -rf "$temporary"
  trap - EXIT
fi
"$cache/uv-0.9.16/uv" python install 3.12
managed=$("$cache/uv-0.9.16/uv" python find --managed-python 3.12)
exec "$managed" "$@"

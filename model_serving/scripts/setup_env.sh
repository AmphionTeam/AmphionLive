#!/usr/bin/env bash
# Create the Python environment for flexislm-serve from nothing.
#
#   bash scripts/setup_env.sh                 # conda env at ./.env (Python 3.12)
#   bash scripts/setup_env.sh /path/to/env    # somewhere else, e.g. on shared storage
#   CONDA=/path/to/conda bash scripts/setup_env.sh
#
# Needs conda (Miniconda is enough), git, and network access to PyPI, download.pytorch.org and GitHub. No CUDA
# toolkit: every package is a prebuilt wheel. About 15 GB and 10-20 minutes.
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
PREFIX=${1:-$ROOT/.env}
CONDA=${CONDA:-conda}
cd "$ROOT"

if [[ ! -x "$PREFIX/bin/python" ]]; then
  # conda-forge only: a fresh Miniconda refuses its default channels until their terms of service are accepted
  if [[ "${AMPHIONLIVE_USE_VENV:-0}" == 1 ]]; then
    "${AMPHIONLIVE_BOOTSTRAP_PYTHON:-python3}" -m venv "$PREFIX"
  else
    "$CONDA" create -y -p "$PREFIX" --override-channels -c conda-forge python=3.12
  fi
fi
PY="$PREFIX/bin/python"
"$PY" -m pip install --upgrade pip

# torch from the CUDA 12.8 wheels (needs an NVIDIA driver for CUDA >= 12.8)
"$PY" -m pip install torch==2.10.0 torchaudio==2.10.0 --index-url https://download.pytorch.org/whl/cu128
"$PY" -m pip install -r requirements.txt -c constraints.txt

# NeMo, for the Nemotron streaming encoder (upstream NVIDIA-NeMo/Speech, pinned). Its ASR extra pins
# transformers<=4.52, which MiMo can't use: NeMo goes in without dependencies, and requirements-nemo.txt
# lists them without that pin.
"$PY" -m pip install --no-deps "nemo_toolkit @ git+https://github.com/NVIDIA-NeMo/Speech.git@097dfe9e2f"
"$PY" -m pip install -r requirements-nemo.txt -c constraints.txt

# dots.tts, the talker (upstream rednote-hilab/dots.tts, pinned); third_party/ is gitignored. Not pip-installed:
# the server imports it from third_party/dots.tts/src (its metadata asks for numpy>=2.2.6, NeMo's numba needs <2,
# and the parts used here run on numpy 1.26; its runtime deps are in requirements.txt).
if [[ ! -d third_party/dots.tts/.git ]]; then
  git clone https://github.com/rednote-hilab/dots.tts third_party/dots.tts
fi
git -C third_party/dots.tts checkout -q b65ca71

check_args=()
if [[ -n "${CKPT:-}" ]]; then
  check_args+=(--checkpoint "$CKPT")
fi
"$PY" scripts/check_env.py "${check_args[@]}"
echo
echo "environment ready: $PREFIX"
echo "use it with:  conda activate $PREFIX     (or call $PY directly)"

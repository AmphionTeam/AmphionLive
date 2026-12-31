#!/usr/bin/env bash
# Create the Python environment for AmphionLive speech or VoiceControl.
#
#   bash scripts/setup_env.sh                 # conda env at ./.env (Python 3.12)
#   bash scripts/setup_env.sh --voice-control  # native desktop model and encoder, no Talker
#   bash scripts/setup_env.sh /path/to/env    # somewhere else, e.g. on shared storage
#   CONDA=/path/to/conda bash scripts/setup_env.sh
#
# Needs conda (Miniconda is enough), git, and network access to PyPI, download.pytorch.org and GitHub. No CUDA
# toolkit: every package is a prebuilt wheel. About 15 GB and 10-20 minutes.
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
if [[ "${1:-}" == "--voice-control" ]]; then
  voice_control=1
  shift
else
  voice_control=0
fi
PREFIX=${1:-$ROOT/.env}
CONDA=${CONDA:-conda}
cd "$ROOT"

if [[ ! -x "$PREFIX/bin/python" ]]; then
  # conda-forge only: a fresh Miniconda refuses its default channels until their terms of service are accepted
  "$CONDA" create -y -p "$PREFIX" --override-channels -c conda-forge python=3.12
fi
PY="$PREFIX/bin/python"
"$PY" -m pip install --upgrade pip

# Install the PyTorch build with the CUDA 12.8 runtime libraries.
"$PY" -m pip install torch==2.10.0 torchaudio==2.10.0 --index-url https://download.pytorch.org/whl/cu128
"$PY" -m pip install -r requirements.txt -c constraints.txt

# NeMo, for the Nemotron streaming encoder (upstream NVIDIA-NeMo/Speech, pinned). Its ASR extra pins
# transformers<=4.52, which MiMo can't use: NeMo goes in without dependencies, and requirements-nemo.txt
# lists them without that pin.
"$PY" -m pip install --no-deps "nemo_toolkit @ git+https://github.com/NVIDIA-NeMo/Speech.git@097dfe9e2f"
"$PY" -m pip install -r requirements-nemo.txt -c constraints.txt

if [[ "$voice_control" == 1 ]]; then
  # Loading a checkpoint manifest alone leaves the encoder and VAD untested.
  "$PY" - <<'PY'
from nemo.collections.asr.models import ASRModel
from nemo.collections.asr.modules import AudioToMelSpectrogramPreprocessor, ConformerEncoder
from silero_vad import load_silero_vad

load_silero_vad(onnx=True)
PY
  "$PY" voice_control/server.py --download-only
  echo "VoiceControl ready. Set AMPHION_TOKEN and run $PY $ROOT/voice_control/server.py --desktop-prompt --fast-start"
  exit 0
fi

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
  if [[ -f "$CKPT/duplex_lora.safetensors" ]]; then
    mkdir -p runs
    preview_cfg="runs/$(basename -- "$CKPT").yaml"
    base_args=()
    if [[ -n "${PREVIEW_BASE:-}" ]]; then
      base_args+=(--base "$PREVIEW_BASE")
    fi
    "$PY" -m amphionlive1.prepare_preview --checkpoint "$CKPT" --output "$preview_cfg" "${base_args[@]}"
    check_args+=(--config "$preview_cfg")
  fi
fi
"$PY" scripts/check_env.py "${check_args[@]}"
echo
echo "environment ready: $PREFIX"
echo "use it with:  conda activate $PREFIX     (or call $PY directly)"

#!/bin/bash
# AmphionLive-1.0 for Mac (Apple Silicon, MLX) -- one-command offline installer.
#   bash mac/install.sh                        # installs venv + CLI launchers for V4.3 1.7B (default)
#   SIZE=9B bash mac/install.sh                # recommended Mac configuration
#   SIZE=4B bash mac/install.sh                # configures launchers for V4.3 4B (requires >=16 GB RAM)
#   AMPHION_BUNDLE=/path/to/exported bash mac/install.sh   # also converts a local exported bundle to MLX
#   AMPHION_HOME=/path bash mac/install.sh     # install launchers/models outside ~/.cache/amphionlive-mlx
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
H="${AMPHION_HOME:-$HOME/.cache/amphionlive-mlx}"
VENV="$HERE/.venv"
SIZE="${SIZE:-1.7B}"
BITS="${BITS:-4}"
TALKER_LLM_BITS="${TALKER_LLM_BITS:-4}"

case "$SIZE" in
  1.7B|1.7b|1_7b) SIZE=1.7B; SUB="mlx-v4.3-1.7b"; MIN_GB=16; REC_GB=24; DISK_GB=10; SUFFIX="" ;;
  4B|4b)          SIZE=4B;   SUB="mlx-v4.3-4b";   MIN_GB=16; REC_GB=24; DISK_GB=12; SUFFIX="-4b" ;;
  9B|9b)          SIZE=9B;   SUB="mlx-v4.3-9b";   MIN_GB=16; REC_GB=32; DISK_GB=16; SUFFIX="-9b" ;;
  *) echo "SIZE must be 1.7B, 4B, or 9B" >&2; exit 1 ;;
esac
MODEL_DIR="$H/$SUB"

say() { printf '\n==> %s\n' "$*"; }
die() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

# --- System checks ----------------------------------------------------------
[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || die "Requires an Apple Silicon Mac (M1 or later)."
MAJ=$(sw_vers -productVersion | cut -d. -f1)
[ "$MAJ" -ge 14 ] || die "Requires macOS 14 (Sonoma) or later."
MEM=$(( $(sysctl -n hw.memsize) / 1073741824 ))
[ "$MEM" -ge "$MIN_GB" ] || die "Needs at least ${MIN_GB} GB unified memory (this Mac has ${MEM} GB)."
[ "$MEM" -ge "$REC_GB" ] || echo "Note: ${MEM} GB works; ${REC_GB} GB or more is recommended for headroom."
mkdir -p "$H"
FREE=$(df -g "$H" | awk 'NR==2{print $4}')
[ "$FREE" -ge "$DISK_GB" ] || die "Needs ~${DISK_GB} GB free disk at $H (${FREE} GB available)."

# Auto-detect Tsinghua PyPI mirror if Hugging Face is slow/unreachable
if [ -z "${UV_INDEX_URL:-}" ]; then
  if ! curl -s -m 4 -o /dev/null https://pypi.org; then
    export UV_INDEX_URL="https://pypi.tuna.tsinghua.edu.cn/simple"
    echo "Using Tsinghua PyPI mirror."
  fi
fi

# --- Python 3.12 MLX environment via uv -------------------------------------
say "Python 3.12 MLX environment ($VENV)"
UV="$(command -v uv || true)"
if [ -z "$UV" ] && [ -x "$HOME/.local/bin/uv" ]; then
  UV="$HOME/.local/bin/uv"
fi
if [ -z "$UV" ]; then
  curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR="$H/.boot/bin" INSTALLER_NO_MODIFY_PATH=1 sh
  UV="$H/.boot/bin/uv"
fi
[ -x "$UV" ] || die "Could not install uv."

[ -x "$VENV/bin/python" ] || "$UV" venv -q --python 3.12 "$VENV"
"$UV" pip install -q --python "$VENV/bin/python" \
  "mlx>=0.29" "mlx-lm>=0.28" "mlx-audio>=0.2" \
  "misaki[en,zh]" num2words spacy socksio \
  safetensors numpy scipy soundfile sounddevice librosa \
  "silero-vad==6.2.1" "onnxruntime>=1.18" \
  fastapi "uvicorn[standard]" websockets livekit \
  "transformers>=4.57" huggingface_hub pytest

# Install Kokoro's English language model before the first offline session.
if ! "$VENV/bin/python" -c "import en_core_web_sm" 2>/dev/null; then
  "$UV" pip install -q --python "$VENV/bin/python" \
    "https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl" \
    || echo "Warning: default Kokoro English speech requires en_core_web_sm. Rerun this installer with network access." >&2
fi

# --- Convenience launchers --------------------------------------------------
say "Installing CLI launchers in $H/bin"
mkdir -p "$H/bin"

cat > "$H/bin/amphionlive-mac${SUFFIX}" <<EOS
#!/bin/bash
export AMPHIONLIVE_MLX_MODEL="$MODEL_DIR"
export PYTHONPATH="$HERE\${PYTHONPATH:+:\$PYTHONPATH}"
exec "$VENV/bin/python" "$HERE/live.py" "\$@"
EOS

cat > "$H/bin/amphionlive-mac${SUFFIX}-serve" <<EOS
#!/bin/bash
export AMPHIONLIVE_MLX_MODEL="$MODEL_DIR"
export PYTHONPATH="$HERE\${PYTHONPATH:+:\$PYTHONPATH}"
exec "$VENV/bin/python" -m amphionlive_mlx.server --model-dir "$MODEL_DIR" "\$@"
EOS

cat > "$H/bin/amphionlive-mac${SUFFIX}-wav" <<EOS
#!/bin/bash
export AMPHIONLIVE_MLX_MODEL="$MODEL_DIR"
export PYTHONPATH="$HERE\${PYTHONPATH:+:\$PYTHONPATH}"
exec "$VENV/bin/python" "$HERE/run_wav.py" --model-dir "$MODEL_DIR" "\$@"
EOS

cat > "$H/bin/amphionlive-mac-convert" <<EOS
#!/bin/bash
export PYTHONPATH="$HERE\${PYTHONPATH:+:\$PYTHONPATH}"
exec "$VENV/bin/python" "$HERE/convert.py" "\$@"
EOS

cat > "$H/bin/amphionlive-mac-export-hf" <<EOS
#!/bin/bash
export PYTHONPATH="$HERE\${PYTHONPATH:+:\$PYTHONPATH}"
exec "$VENV/bin/python" "$HERE/export_hf_mlx.py" "\$@"
EOS

chmod +x "$H/bin/amphionlive-mac${SUFFIX}" \
         "$H/bin/amphionlive-mac${SUFFIX}-serve" \
         "$H/bin/amphionlive-mac${SUFFIX}-wav" \
         "$H/bin/amphionlive-mac-convert" \
         "$H/bin/amphionlive-mac-export-hf"

# --- Optional local bundle conversion ---------------------------------------
if [ -n "${AMPHION_BUNDLE:-}" ]; then
  say "Converting exported AmphionLive bundle ($AMPHION_BUNDLE -> $MODEL_DIR)"
  "$VENV/bin/python" "$HERE/convert.py" "$AMPHION_BUNDLE" "$MODEL_DIR" \
    --bits "$BITS" --talker-llm-bits "$TALKER_LLM_BITS"
fi

say "Done."
echo "Model directory:     $MODEL_DIR"
echo "Convert a bundle:    $H/bin/amphionlive-mac-convert <EXPORTED_BUNDLE> $MODEL_DIR --bits $BITS"
echo "Live mic + speaker:  $H/bin/amphionlive-mac${SUFFIX}            (--lang en|zh, --no-aec for headset)"
echo "Local WS server:     $H/bin/amphionlive-mac${SUFFIX}-serve      (/ws/amphionlive & /v1/realtime)"
echo "Offline WAV test:    $H/bin/amphionlive-mac${SUFFIX}-wav --input in.wav --output out.wav"

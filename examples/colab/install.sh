#!/usr/bin/env bash
# Install the server in its own Python 3.12 environment, separate from Colab's kernel.
set -euo pipefail
cd "$(dirname "$0")/../../model_serving"
prefix=/content/amphionlive-env
uv venv --allow-existing --python 3.12 --seed "$prefix"
install=(uv pip install --python "$prefix/bin/python")
"${install[@]}" torch==2.10.0 torchaudio==2.10.0 --index-url https://download.pytorch.org/whl/cu128
"${install[@]}" -r requirements.txt -c constraints.txt
"${install[@]}" --no-deps 'nemo_toolkit @ git+https://github.com/NVIDIA-NeMo/Speech.git@097dfe9e2f'
"${install[@]}" -r requirements-nemo.txt -c constraints.txt 'datasets==5.0.1' 'pyarrow==25.0.1' ipython 'langcodes[data]' lingua-language-detector WeTextProcessing
if [[ ${1:-none} == nf4 ]]; then
  "${install[@]}" 'bitsandbytes==0.49.2'
fi
if [[ ! -d third_party/dots.tts/.git ]]; then
  git clone --quiet https://github.com/rednote-hilab/dots.tts third_party/dots.tts
fi
git -C third_party/dots.tts checkout --quiet b65ca71

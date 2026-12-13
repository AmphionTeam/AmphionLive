#!/usr/bin/env bash
# Trace one checkpoint over the whole tune set: one worker per GPU, each its shard of the simulated sessions
# (passes A and B), then its shard of the real-world sessions (passes A and B). Resumable; logs in WORK/logs/.
#   WORK=/path/to/tuning PY=/path/to/python bash run_traces.sh CKPT TAG [GPUS]       e.g. ... ckpt-12000 c12000 0,1,2,3
# Set AMPHIONLIVE_DOTS_SRC for a custom dots.tts checkout. TAG names traces/<TAG>/ (empty means traces/ itself).
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
CKPT=${1:?checkpoint directory}
TAG=${2:-}
IFS=, read -r -a GPUS <<< "${3:-0,1,2,3}"
WORK=${WORK:?set WORK to the tuning folder (tune_set/ inside)}
PY=${PY:-python}
mkdir -p "$WORK/logs"
n=${#GPUS[@]}
for i in "${!GPUS[@]}"; do
  g=${GPUS[$i]}
  ( export CUDA_VISIBLE_DEVICES=$g OMP_NUM_THREADS=4 TOKENIZERS_PARALLELISM=false TORCHINDUCTOR_CACHE_DIR=/tmp/al-tune-$g
    log="$WORK/logs/tune_${TAG:-base}_$g.log"
    "$PY" -u "$HERE/tune_trace.py" "$CKPT" "$i" "$n" --work "$WORK" ${TAG:+--tag "$TAG"} > "$log" 2>&1
    "$PY" -u "$HERE/tune_trace.py" "$CKPT" "$i" "$n" --work "$WORK" ${TAG:+--tag "$TAG"} \
      --manifest tune_set/manifest_realworld.jsonl >> "$log" 2>&1
  ) < /dev/null &
done
wait
echo "traces done: $WORK/traces/$TAG"

#!/usr/bin/env bash
# Stop the FlexiSLM server(s) on this node: each server process and its own children (the talker process).
# Nothing else is touched, so it is safe on a node shared with other jobs.
#   bash scripts/stop_server.sh
set -euo pipefail
if [[ -z "$servers" ]]; then
  echo "no server running"
  exit 0
fi
for pid in $servers; do
  children=$(pgrep -P "$pid" || true)
  kill "$pid" $children 2>/dev/null || true
  echo "stopped server $pid${children:+ and children $(echo $children)}"
done

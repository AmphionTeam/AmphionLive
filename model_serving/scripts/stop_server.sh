#!/usr/bin/env bash
# Stop the AmphionLive-1.0 server(s) on this node: each server process and its own children (the talker process).
# Nothing else is touched, so it is safe on a node shared with other jobs.
#   bash scripts/stop_server.sh
set -euo pipefail
servers=$(pgrep -f 'python.* -m amphionlive1.server' || true)
if [[ -z "$servers" ]]; then
  echo "no server running"
  exit 0
fi
for pid in $servers; do
  children=$(pgrep -P "$pid" || true)
  kill "$pid" $children 2>/dev/null || true
  echo "stopped server $pid${children:+ and children $(echo $children)}"
done

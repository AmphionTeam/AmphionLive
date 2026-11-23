#!/usr/bin/env bash
# Starts, stops or checks the voice demo: an account gateway, the demo server (web app, workspace previews,
# resets) and one Pi per demo workspace, each in its own tmux session. The gateway and the server log to
# <demo-dir>/logs/.
#
#   demos/run-demo.sh start|stop|status <demo-dir>
#
# <demo-dir> holds the running demo's state and must contain demo.env, for example:
#
#   GATEWAY_DIR=/path/to/gateway            # auth_gateway.py and auth_store.py
#   GATEWAY_PYTHON=/path/to/venv/bin/python # a Python with the gateway's dependencies
#   PI_EXTENSION=/path/to/adapter-pi/dist/index.js
#   MODEL_URL=ws://127.0.0.1:18842          # the model server, usually an SSH tunnel
#   DEMO_PORT=18864 GATEWAY_PORT=18865 PREVIEW_PORT=18867   # optional; these are the defaults
#   AUTO_APPROVE=1   # optional, the default: the web app approves the agents' confirmations by itself; 0 asks
#
# Inside it the script keeps state/ (the gateway's accounts), workspaces/ (the live copies the Pis work in),
# homes/ (one home per Pi, so each gets its own agent id), pi-config/ and logs/. The first start creates a
# "演示" account and a personal key for it in pi-config/browser-key: paste that key on the web app's sign-in
# page once. The app is at http://127.0.0.1:$DEMO_PORT/app/.
set -euo pipefail

action=${1:-}
[[ $action =~ ^(start|stop|status)$ && -n ${2:-} ]] || { echo "usage: $0 start|stop|status <demo-dir>" >&2; exit 2; }
mkdir -p "$2"
demo=$(cd "$2" && pwd)
repo=$(cd "$(dirname "$0")/.." && pwd)
[[ -f $demo/demo.env ]] || { echo "$demo/demo.env is missing (see the top of $0)" >&2; exit 2; }
# shellcheck disable=SC1091
source "$demo/demo.env"
demo_port=${DEMO_PORT:-18864}
gateway_port=${GATEWAY_PORT:-18865}
preview_port=${PREVIEW_PORT:-18867}
prefix=amphionlive-demo
names=$(node -e "console.log(require('$repo/demos/workspaces/workspaces.json').map(w => w.name).join(' '))")

sessions() {
  echo "$prefix-gateway $prefix-server"
  for name in $names; do echo "$prefix-pi-$name"; done
}

stop() {
  for session in $(sessions); do tmux kill-session -t "$session" 2>/dev/null && echo "stopped $session" || true; done
}

status() {
  for session in $(sessions); do
    tmux has-session -t "$session" 2>/dev/null && echo "running  $session" || echo "stopped  $session"
  done
  curl -fsS -m 3 "http://127.0.0.1:$demo_port/demo/workspaces" >/dev/null && echo "app      http://127.0.0.1:$demo_port/app/" \
    || echo "app      not answering on $demo_port"
}

# The demo account and the personal key the Pis and the browser sign in with, made once.
account() {
  [[ -s $demo/pi-config/.env ]] && return
  local key
  key=$(cd "$GATEWAY_DIR" && "$GATEWAY_PYTHON" - "$demo/state" <<'PY'
import sys
from pathlib import Path
from auth_store import AuthStore
root = Path(sys.argv[1]) / "config"
store = AuthStore(str(root / "auth.db"), str(root / "auth-signing-key"), legacy_enabled=False)
if store.get_user("demo") is None:
    store.create_user("demo", "演示", max_sessions=1, actor="demo-setup")
print(store.create_key("demo", "demo agents and browser", actor="demo-setup")[1])
PY
)
  (umask 077; printf 'LIVECODE_REALTIME_API_KEY=%s\n' "$key" >"$demo/pi-config/.env"; printf '%s\n' "$key" >"$demo/pi-config/browser-key")
  echo "created the demo account; its key is in $demo/pi-config/browser-key"
}

# Types `/live remote on` into a Pi once its prompt is up, and waits for its status line to say so.
remote_on() {
  local session=$1 pane
  for _ in $(seq 60); do
    pane=$(tmux capture-pane -pt "$session")
    [[ $pane == *"Remote ·"* ]] && return
    [[ $pane == *"(auto)"* ]] && break # Pi's footer: the prompt takes input from here on
    sleep 0.5
  done
  for _ in 1 2 3; do
    tmux send-keys -t "$session" '/live remote on'
    sleep 0.5
    tmux send-keys -t "$session" Enter
    for _ in $(seq 20); do
      [[ $(tmux capture-pane -pt "$session") == *"Remote ·"* ]] && return
      sleep 0.5
    done
  done
  echo "warning: $session did not turn remote control on; attach with: tmux attach -t $session" >&2
}

start() {
  command -v tmux >/dev/null || { echo "tmux is required" >&2; exit 2; }
  mkdir -p "$demo/workspaces" "$demo/logs"
  (umask 077; mkdir -p "$demo/state/config" "$demo/pi-config" "$demo/homes")
  account
  cat >"$demo/pi-config/config.json" <<JSON
{
  "frontend": {"provider": "flexislm-duplex", "websocketUrl": "ws://127.0.0.1:$demo_port", "voice": "serena"},
  "remote": {"enabled": true}
}
JSON

  tmux has-session -t "$prefix-gateway" 2>/dev/null || tmux new-session -d -s "$prefix-gateway" -c "$GATEWAY_DIR" \
    env DUPLEX_ROOT="$demo/state" DUPLEX_GATEWAY_HOST=127.0.0.1 DUPLEX_GATEWAY_PORT="$gateway_port" \
    DUPLEX_UPSTREAM="$MODEL_URL" DUPLEX_UPSTREAM_CAPACITY=1 DUPLEX_DEFAULT_MAX_SESSIONS=1 \
    DUPLEX_ALLOWED_ORIGINS="http://127.0.0.1:$demo_port,http://localhost:$demo_port" \
    DUPLEX_PUBLIC_URL="http://127.0.0.1:$demo_port" DUPLEX_LEGACY_TOKEN_ENABLED=0 DUPLEX_OPUS=0 DUPLEX_MONITOR=0 \
    bash -c "exec '$GATEWAY_PYTHON' -u auth_gateway.py >>'$demo/logs/gateway.log' 2>&1"

  # The server creates any missing live workspace from its starter before it answers.
  local approve=''
  [[ ${AUTO_APPROVE:-1} == 1 ]] && approve=--auto-approve
  tmux has-session -t "$prefix-server" 2>/dev/null || tmux new-session -d -s "$prefix-server" -c "$repo" \
    bash -c "exec node demos/server.mjs --workspaces '$demo/workspaces' --port $demo_port \
      --preview-port $preview_port --gateway http://127.0.0.1:$gateway_port $approve >>'$demo/logs/server.log' 2>&1"
  for _ in $(seq 50); do [[ -d $demo/workspaces/${names%% *} ]] && break; sleep 0.2; done

  # One Pi per workspace. Its own HOME gives it its own agent id (~/.config/livecode/agent-id); its Pi settings,
  # models and sign-ins stay the user's own through PI_CODING_AGENT_DIR.
  local pi_dir=${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}
  for name in $names; do
    local session=$prefix-pi-$name
    tmux has-session -t "$session" 2>/dev/null && continue
    (umask 077; mkdir -p "$demo/homes/$name")
    tmux new-session -d -s "$session" -x 160 -y 48 -c "$demo/workspaces/$name" \
      env HOME="$demo/homes/$name" PI_CODING_AGENT_DIR="$pi_dir" LIVECODE_CONFIG="$demo/pi-config/config.json" \
      "${PI_BIN:-pi}" --no-extensions --extension "$PI_EXTENSION"
  done
  for name in $names; do remote_on "$prefix-pi-$name"; done
  echo "demo: http://127.0.0.1:$demo_port/app/  (previews on $preview_port; tmux sessions $prefix-*)"
}

"$action"

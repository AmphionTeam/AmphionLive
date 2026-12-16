#!/usr/bin/env bash
# One-click source install of AmphionLive on macOS arm64 and Linux x64.
#
#   ./scripts/install.sh [--host pi|claude|codex|dsh|web ...] [--voice codex|amphionlive-1]
#                        [--mirror cn] [--dry-run] [--yes]
#
# It checks the build prerequisites, builds this checkout (pnpm install, build, audio:package)
# and adds AmphionLive to the hosts you pick, following docs/get-started/from-source.md. It never
# runs sudo: commands that need it are printed for you to run. It asks before it changes a
# shell profile, a host's configuration, a DSH profile or the global pnpm bin folder. Safe to
# run again: what is already in place is skipped. Mirrors: docs/get-started/mirrors.md.
#
# Runs on the macOS system bash (3.2), so no associative arrays or ${var,,}.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
NODE_MIN=22.19.0
PNPM_MIN=9.0.0
CARGO_MIN=1.82.0
# The oldest DSH the host plugin runs in: the floor of its "engines.dsh", which DSH itself
# checks before it loads the bundle.
DSH_MIN="$(sed -n 's/.*"dsh"[[:space:]]*:[[:space:]]*">=\([^"]*\)".*/\1/p' "$REPO/harness/hosts/dsh/package.json" 2>/dev/null | head -1)"
# The pnpm this checkout is built and tested with. package.json pins it in "packageManager",
# so corepack and pnpm/action-setup pick it up without being told; read it here so the script
# installs the same version it was tested with.
PNPM_PIN="$(sed -n 's/.*"packageManager"[[:space:]]*:[[:space:]]*"pnpm@\([^"]*\)".*/\1/p' "$REPO/package.json" 2>/dev/null | head -1)"
[[ -n "$PNPM_PIN" ]] || PNPM_PIN=11.28.5
KNOWN_HOSTS="pi claude codex dsh web"

HOSTS=()
VOICE=""
MIRROR=""
DRY_RUN=false
YES=false

DONE=()
SKIPPED=()
TODO=()
MISSING=0
WEB_ENTRY="$REPO/harness/hosts/web/serve.mjs"
WEB_COMMAND="$HOME/.local/bin/amphionlive"
WEB_START="node harness/hosts/web/serve.mjs"

usage() {
  cat <<'EOF'
Usage: ./scripts/install.sh [options]

  --host <name>    Host to set up; repeat it or list several: pi, claude, codex, dsh, web.
                   Without --host you are asked. web (the browser client and the local
                   settings page) needs no host setup and is always available.
  --voice <model>  Voice model to prepare: codex (gpt-live-1-codex, the default; needs a
                   ChatGPT login) or amphionlive-1 (AmphionLive-1.0 on your own GPU node).
                   Without it you are asked when a terminal is attached.
  --mirror cn      Use mainland China mirrors for this run only (npm, Electron, Rust).
                   Your global npm, pnpm and Cargo configuration is not changed.
  --dry-run        Print what would run and change; change nothing.
  --yes            Answer yes to installing tools and registering AmphionLive with the
                   chosen hosts. Edits to shell profiles still ask on a terminal.
  -h, --help       Show this help.

Examples:
  ./scripts/install.sh --host claude --host codex
  ./scripts/install.sh --host dsh --mirror cn
  ./scripts/install.sh --host web --dry-run
EOF
}

# ---------------------------------------------------------------- output helpers

if [[ -t 1 ]]; then
  BOLD=$'\033[1m' DIM=$'\033[2m' RED=$'\033[31m' GREEN=$'\033[32m' YELLOW=$'\033[33m' RESET=$'\033[0m'
else
  BOLD='' DIM='' RED='' GREEN='' YELLOW='' RESET=''
fi

say() { printf '%s\n' "$*"; }
section() { printf '\n%s== %s ==%s\n' "$BOLD" "$*" "$RESET"; }
ok() { printf '  %s✓%s %s\n' "$GREEN" "$RESET" "$*"; }
warn() { printf '  %s!%s %s\n' "$YELLOW" "$RESET" "$*"; }
bad() { printf '  %s✗%s %s\n' "$RED" "$RESET" "$*"; }
die() {
  printf '%serror:%s %s\n' "$RED" "$RESET" "$*" >&2
  exit 1
}

done_() { DONE+=("$*"); }
skip() { SKIPPED+=("$*"); }
todo() { TODO+=("$*"); }

# Prints a command as one shell line, quoting what needs it.
show_cmd() {
  local out='' arg
  for arg in "$@"; do
    if [[ "$arg" =~ ^[A-Za-z0-9_./:=@+,%-]+$ ]]; then out+="$arg "; else out+="$(printf '%q' "$arg") "; fi
  done
  printf '%s' "${out% }"
}

# Runs a command, or only prints it with --dry-run.
run() {
  if $DRY_RUN; then
    printf '    %s[dry-run]%s %s\n' "$DIM" "$RESET" "$(show_cmd "$@")"
    return 0
  fi
  printf '    %s$ %s%s\n' "$DIM" "$(show_cmd "$@")" "$RESET"
  "$@"
}

have_tty() { [[ -t 0 ]] || (: </dev/tty) 2>/dev/null; }

ask_line() { # prompt -> REPLY
  REPLY=''
  if [[ -t 0 ]]; then read -r -p "$1" REPLY || true; else read -r -p "$1" REPLY </dev/tty || true; fi
}

# Asks before installing a tool or changing a host's configuration. --yes answers yes;
# --dry-run shows the question and goes on as if yes, so the rest of the plan prints.
confirm() {
  if $DRY_RUN; then
    printf '    %s[dry-run] would ask:%s %s\n' "$DIM" "$RESET" "$1"
    return 0
  fi
  if $YES; then
    printf '    %s (yes: --yes)\n' "$1"
    return 0
  fi
  if ! have_tty; then
    printf '    %s (no terminal to ask: skipped; --yes answers yes)\n' "$1"
    return 1
  fi
  ask_line "    $1 [y/N] "
  [[ "$REPLY" == [yY] || "$REPLY" == [yY][eE][sS] ]]
}

# Asks before editing a shell profile. --yes does not cover this: it always needs a person.
confirm_profile() {
  if $DRY_RUN; then
    printf '    %s[dry-run] would ask:%s %s\n' "$DIM" "$RESET" "$1"
    return 0
  fi
  if ! have_tty; then
    printf '    %s (no terminal to ask: skipped)\n' "$1"
    return 1
  fi
  ask_line "    $1 [y/N] "
  [[ "$REPLY" == [yY] || "$REPLY" == [yY][eE][sS] ]]
}

# ---------------------------------------------------------------- small utilities

# version_ge 22.19.0 22.9 -> true when $1 >= $2 (numeric, dot-separated, up to 3 parts).
version_ge() {
  local a1 a2 a3 b1 b2 b3
  IFS=. read -r a1 a2 a3 <<<"$1"
  IFS=. read -r b1 b2 b3 <<<"$2"
  a1=${a1:-0} a2=${a2:-0} a3=${a3:-0} b1=${b1:-0} b2=${b2:-0} b3=${b3:-0}
  a1=${a1%%[!0-9]*} a2=${a2%%[!0-9]*} a3=${a3%%[!0-9]*}
  b1=${b1%%[!0-9]*} b2=${b2%%[!0-9]*} b3=${b3%%[!0-9]*}
  ((10#${a1:-0} != 10#${b1:-0})) && { ((10#${a1:-0} > 10#${b1:-0})); return; }
  ((10#${a2:-0} != 10#${b2:-0})) && { ((10#${a2:-0} > 10#${b2:-0})); return; }
  ((10#${a3:-0} >= 10#${b3:-0}))
}

has() { command -v "$1" >/dev/null 2>&1; }

contains() { # needle haystack...
  local needle="$1" item
  shift
  for item in "$@"; do [[ "$item" == "$needle" ]] && return 0; done
  return 1
}

selected() { contains "$1" ${HOSTS[@]+"${HOSTS[@]}"}; }

# The cargo the build uses: ~/.cargo/bin/cargo whenever it exists (scripts/stage-audio-platform.mjs).
cargo_bin() {
  if [[ -x "$HOME/.cargo/bin/cargo" ]]; then printf '%s' "$HOME/.cargo/bin/cargo"; elif has cargo; then command -v cargo; fi
}

shell_profile() {
  case "$(basename "${SHELL:-bash}")" in
    zsh) printf '%s' "${ZDOTDIR:-$HOME}/.zshrc" ;;
    bash) if [[ "$OS" == darwin ]]; then printf '%s' "$HOME/.bash_profile"; else printf '%s' "$HOME/.bashrc"; fi ;;
    *) printf '%s' "$HOME/.profile" ;;
  esac
}

# ---------------------------------------------------------------- arguments

add_host() {
  local h
  for h in $(printf '%s' "$1" | tr ',' ' '); do
    case "$h" in
      claude-code) h=claude ;;
      codex-cli) h=codex ;;
      browser) h=web ;;
    esac
    contains "$h" pi claude codex dsh web || die "unknown host '$h' (pick from: $KNOWN_HOSTS)"
    selected "$h" || HOSTS+=("$h")
  done
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host) [[ $# -ge 2 ]] || die "--host needs a value"; add_host "$2"; shift 2 ;;
    --host=*) add_host "${1#--host=}"; shift ;;
    --voice) [[ $# -ge 2 ]] || die "--voice needs a value"; VOICE="$2"; shift 2 ;;
    --voice=*) VOICE="${1#--voice=}"; shift ;;
    --mirror) [[ $# -ge 2 ]] || die "--mirror needs a value"; MIRROR="$2"; shift 2 ;;
    --mirror=*) MIRROR="${1#--mirror=}"; shift ;;
    --dry-run) DRY_RUN=true; shift ;;
    --yes | -y) YES=true; shift ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; die "unknown option '$1'" ;;
  esac
done

[[ -z "$MIRROR" || "$MIRROR" == cn ]] || die "--mirror supports only 'cn'"
case "$VOICE" in
  '' | codex | amphionlive-1) ;;
  gpt | gpt-live-1-codex) VOICE=codex ;;
  amphionlive1 | flexislm) VOICE=amphionlive-1 ;;
  *) die "--voice is codex or amphionlive-1" ;;
esac

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) OS=darwin PLATFORM=darwin-arm64 ;;
  Linux-x86_64) OS=linux PLATFORM=linux-x64 ;;
  Darwin-*) die "only Apple silicon Macs have a sidecar build (this is $(uname -m))" ;;
  *) die "supported systems are macOS arm64 and Linux x64 (this is $(uname -s) $(uname -m))" ;;
esac

cd "$REPO"
[[ -f pnpm-workspace.yaml && -d harness/hosts ]] || die "run this from an AmphionLive checkout ($REPO)"

# ---------------------------------------------------------------- intro and choices

section "AmphionLive install"
say "Checkout: $REPO"
$DRY_RUN && say "${YELLOW}Dry run: nothing is installed or changed.${RESET}"
cat <<'EOF'

What runs where:
  This computer    the host plugin (Pi, Claude Code, Codex CLI or DSH), the audio sidecar
                   (Rust; microphone, speaker, echo cancellation) and the browser client's
                   page server. This script builds all of these.
  Coding tasks     Your coding agent uses its own model and account. If it already answers
                   typed questions, reuse that setup. For subscription and API key options
                   by host, see docs/get-started/install.md (Configure your coding agent).
                   Browser-only voice Q&A can skip this.
  Remote, cloud    gpt-live-1-codex, the default voice model: OpenAI's service, signed in with
                   the ChatGPT account you use for Codex. No GPU needed.
  Remote, your GPU amphionlive-1 runs on a Linux server with one NVIDIA GPU, reached over SSH.
                   Choose the checkpoint and precision for your free VRAM in model_serving/README.md
                   (Choose settings for your GPU). Follow that guide on the GPU server.
EOF

if [[ ${#HOSTS[@]} -eq 0 ]]; then
  if ! have_tty || $YES; then
    die "no --host given and no terminal to ask: pass --host pi|claude|codex|dsh|web"
  fi
  cat <<'EOF'

Which hosts should AmphionLive be added to? (numbers or names, separated by spaces)
  1) pi      Pi coding agent
  2) claude  Claude Code
  3) codex   Codex CLI
  4) dsh     DSH (DeepSeek Harness desktop)
  5) web     browser only: the browser client and the local settings page
             (always available after the build; no host is changed)
EOF
  while [[ ${#HOSTS[@]} -eq 0 ]]; do
    ask_line "Hosts [5]: "
    [[ -n "$REPLY" ]] || REPLY=5
    for choice in $(printf '%s' "$REPLY" | tr ',' ' '); do
      case "$choice" in
        1) add_host pi ;; 2) add_host claude ;; 3) add_host codex ;; 4) add_host dsh ;; 5) add_host web ;;
        *) if contains "$choice" pi claude codex dsh web claude-code codex-cli browser; then add_host "$choice"; else warn "ignored '$choice'"; fi ;;
      esac
    done
  done
fi

NEEDS_AGENT_HOST=false
for h in pi claude codex dsh; do selected "$h" && NEEDS_AGENT_HOST=true; done

if [[ -z "$VOICE" ]]; then
  if $NEEDS_AGENT_HOST && have_tty && ! $YES; then
    cat <<'EOF'

Which voice model will you talk to? (switch any time later with /live config)
  1) gpt-live-1-codex  remote, OpenAI; needs the ChatGPT login you use for Codex (default)
  2) amphionlive-1     remote, your own GPU node running model_serving/ (SSH tunnel)
EOF
    ask_line "Voice model [1]: "
    case "$REPLY" in 2 | amphionlive-1) VOICE=amphionlive-1 ;; *) VOICE=codex ;; esac
  elif $NEEDS_AGENT_HOST; then
    VOICE=codex
  else
    VOICE=amphionlive-1 # the browser client talks to AmphionLive-1.0 only
  fi
fi

say ""
say "Hosts: ${HOSTS[*]}    voice model: $([[ $VOICE == codex ]] && echo gpt-live-1-codex || echo amphionlive-1)    mirror: ${MIRROR:-none}"
if [[ -z "$MIRROR" ]] && has npm && [[ "$(npm config get registry 2>/dev/null || true)" == *registry.npmjs.org* ]]; then
  say "  Slow or blocked network? --mirror cn uses the mainland China mirrors for this run only (docs/get-started/mirrors.md)."
fi

# ---------------------------------------------------------------- mirrors (this run only)

NPM_MIRROR=https://registry.npmmirror.com/
ELECTRON_MIRROR_URL=https://npmmirror.com/mirrors/electron/
RSPROXY=https://rsproxy.cn
CARGO_MIRROR_HOME=""

if [[ "$MIRROR" == cn ]]; then
  section "Mirrors for this run"
  # npm reads npm_config_*, pnpm 11 reads pnpm_config_*; both change only the default
  # registry. A scope registry (for example @amphionteam:registry in ~/.npmrc) still wins,
  # so the private @amphionteam packages keep coming from GitHub Packages.
  export npm_config_registry="$NPM_MIRROR"
  export pnpm_config_registry="$NPM_MIRROR"
  export COREPACK_NPM_REGISTRY="${NPM_MIRROR%/}"
  export ELECTRON_MIRROR="$ELECTRON_MIRROR_URL"
  export RUSTUP_DIST_SERVER="$RSPROXY"
  export RUSTUP_UPDATE_ROOT="$RSPROXY/rustup"
  # Cargo reads source replacement only from config files, not from environment variables,
  # so the sidecar build gets its own CARGO_HOME holding just that config.
  CARGO_MIRROR_HOME="${XDG_CACHE_HOME:-$HOME/.cache}/amphionlive/cargo-home-cn"
  ok "npm, pnpm, corepack: $NPM_MIRROR (scoped registries in ~/.npmrc still apply)"
  ok "Electron runtime:    $ELECTRON_MIRROR_URL"
  ok "rustup:              $RSPROXY"
  ok "crates.io (sidecar): sparse+$RSPROXY/index/, via CARGO_HOME=$CARGO_MIRROR_HOME"
  say "  Only this run uses them; your ~/.npmrc, pnpm and ~/.cargo configuration stay as they are."
  say "  Python and Hugging Face mirrors (for the GPU node) are in docs/get-started/mirrors.md."
fi

# ---------------------------------------------------------------- prerequisites

section "Prerequisites ($PLATFORM)"

SUDO_CMDS=()
PKGS=()
BREW_PKGS=()
# Printed in front of the commands below; root (a container, say) has no use for it and often no sudo.
if [[ "$(id -u)" -eq 0 ]]; then SUDO=''; else SUDO='sudo '; fi

need_pkg() { # apt-name dnf-name
  if has apt-get; then PKGS+=("$1"); elif has dnf; then PKGS+=("$2"); else PKGS+=("$1"); fi
}

# git
if has git; then
  ok "git $(git --version | awk '{print $3}')"
else
  bad "git is missing"
  if [[ $OS == darwin ]]; then BREW_PKGS+=(git); else need_pkg git git; fi
  MISSING=$((MISSING + 1))
fi

# C toolchain
if [[ $OS == darwin ]]; then
  if xcode-select -p >/dev/null 2>&1; then
    ok "Xcode Command Line Tools ($(xcode-select -p))"
  else
    bad "Xcode Command Line Tools are missing (C compiler for the Opus codec)"
    todo "Install the Xcode Command Line Tools: xcode-select --install (opens a system dialog), then run this script again"
    MISSING=$((MISSING + 1))
  fi
else
  if has cc && has c++ && has make; then
    ok "C toolchain ($(cc --version | head -n 1))"
  else
    bad "C toolchain is missing (cc, c++, make)"
    need_pkg build-essential "gcc gcc-c++ make"
    MISSING=$((MISSING + 1))
  fi
fi

# curl downloads rustup and the Node.js version manager; a minimal Linux image lacks it.
if [[ $OS == linux ]] && ! has curl; then
  bad "curl is missing (downloads Rust and a Node.js version manager)"
  need_pkg curl curl
  MISSING=$((MISSING + 1))
fi
# The fnm installer suggested below for Node.js also needs unzip.
if [[ $OS == linux ]] && ! has unzip && ! { has node && version_ge "$(node -p 'process.versions.node' 2>/dev/null || echo 0)" "$NODE_MIN"; }; then
  need_pkg unzip unzip
fi

# CMake
if has cmake; then
  ok "CMake $(cmake --version | head -n 1 | awk '{print $3}')"
else
  bad "CMake is missing (builds the Opus codec)"
  if [[ $OS == darwin ]]; then BREW_PKGS+=(cmake); else need_pkg cmake cmake; fi
  MISSING=$((MISSING + 1))
fi

# Linux: pkg-config, ALSA headers, sound server
if [[ $OS == linux ]]; then
  if has pkg-config; then
    ok "pkg-config $(pkg-config --version)"
  else
    bad "pkg-config is missing"
    need_pkg pkg-config pkgconf-pkg-config
    MISSING=$((MISSING + 1))
  fi
  if has pkg-config && pkg-config --exists alsa 2>/dev/null; then
    ok "ALSA headers $(pkg-config --modversion alsa)"
  else
    bad "ALSA development headers are missing"
    need_pkg libasound2-dev alsa-lib-devel
    MISSING=$((MISSING + 1))
  fi
  if has pactl && pactl info >/dev/null 2>&1; then
    ok "sound server: $(pactl info 2>/dev/null | sed -n 's/^Server Name: //p')"
  else
    warn "no PulseAudio/PipeWire server answered pactl (needed for voice, not for the build)"
    has pactl || need_pkg pulseaudio-utils pulseaudio-utils
    todo "Start PulseAudio or pipewire-pulse (WSL: wsl --update), see docs/get-started/troubleshooting.md#no-sound-server"
  fi
fi

# Packages that need sudo (Linux) or Homebrew (macOS): print, never run sudo.
if [[ ${#PKGS[@]} -gt 0 ]]; then
  if has apt-get; then
    SUDO_CMDS+=("${SUDO}apt update && ${SUDO}apt install -y ${PKGS[*]}")
  elif has dnf; then
    SUDO_CMDS+=("${SUDO}dnf install -y ${PKGS[*]}")
  else
    SUDO_CMDS+=("install with your package manager: ${PKGS[*]} (Debian names)")
  fi
fi
if [[ ${#BREW_PKGS[@]} -gt 0 ]]; then
  if has brew; then
    if confirm "Install ${BREW_PKGS[*]} with Homebrew (brew install ${BREW_PKGS[*]}; no sudo)?"; then
      if run brew install "${BREW_PKGS[@]}"; then
        done_ "Installed ${BREW_PKGS[*]} with Homebrew"
        MISSING=$((MISSING - ${#BREW_PKGS[@]}))
      fi
    else
      todo "Install ${BREW_PKGS[*]}: brew install ${BREW_PKGS[*]}"
    fi
  else
    todo "Install Homebrew (https://brew.sh), then: brew install ${BREW_PKGS[*]}"
  fi
fi

# Node.js
NODE_OK=false
if has node; then
  NODE_VERSION="$(node -p 'process.versions.node')"
  NODE_PLATFORM="$(node -p 'process.platform + "-" + process.arch')"
  if ! version_ge "$NODE_VERSION" "$NODE_MIN"; then
    bad "Node.js $NODE_VERSION is older than $NODE_MIN"
  elif [[ "$NODE_PLATFORM" != "$PLATFORM" ]]; then
    bad "Node.js is a $NODE_PLATFORM build; this machine needs $PLATFORM (an arm64 Node.js on Apple silicon)"
  else
    ok "Node.js $NODE_VERSION ($NODE_PLATFORM)"
    NODE_OK=true
  fi
else
  bad "Node.js is missing"
fi
if ! $NODE_OK; then
  MISSING=$((MISSING + 1))
  if [[ "$MIRROR" == cn ]]; then
    todo "Install Node.js 22.19+ with a version manager, for example fnm (docs/get-started/mirrors.md#nodejs): curl -fsSL https://fnm.vercel.app/install | bash; then in a new shell: fnm install 22 --node-dist-mirror https://npmmirror.com/mirrors/node/ && fnm default 22"
  else
    todo "Install Node.js 22.19+ with a version manager, for example fnm: curl -fsSL https://fnm.vercel.app/install | bash; then in a new shell: fnm install 22 && fnm default 22"
  fi
fi

# pnpm
PNPM_MAJOR=0
pnpm_check() {
  if has pnpm; then
    local v
    v="$(pnpm --version 2>/dev/null || true)"
    if [[ -n "$v" ]] && version_ge "$v" "$PNPM_MIN"; then
      PNPM_MAJOR="${v%%.*}"
      if [[ "$PNPM_MAJOR" == "${PNPM_PIN%%.*}" ]]; then
        ok "pnpm $v"
      else
        ok "pnpm $v (this checkout is built with pnpm $PNPM_PIN; \`corepack enable pnpm\` uses it)"
      fi
      return 0
    fi
    bad "pnpm ${v:-?} is older than $PNPM_MIN"
  else
    bad "pnpm is missing"
  fi
  return 1
}
if ! pnpm_check; then
  installed=false
  if $NODE_OK; then
    NODE_BIN_DIR="$(dirname "$(command -v node)")"
    if [[ -w "$NODE_BIN_DIR" ]] && has corepack; then
      if confirm "Enable pnpm $PNPM_PIN with corepack (writes a pnpm shim next to node in $NODE_BIN_DIR; no sudo)?"; then
        run corepack enable pnpm && run corepack prepare "pnpm@$PNPM_PIN" --activate && installed=true
      fi
    elif [[ -w "$NODE_BIN_DIR" ]] && has npm; then
      if confirm "Install pnpm $PNPM_PIN with npm (npm install -g pnpm@$PNPM_PIN, into $NODE_BIN_DIR; no sudo)?"; then
        run npm install -g "pnpm@$PNPM_PIN" && installed=true
      fi
    else
      if has corepack; then
        SUDO_CMDS+=("${SUDO}corepack enable pnpm   # or use a Node.js version manager, whose folders need no sudo")
      else
        SUDO_CMDS+=("${SUDO}npm install -g pnpm@$PNPM_PIN   # or use a Node.js version manager, whose folders need no sudo")
      fi
    fi
  fi
  if $installed && ! $DRY_RUN; then
    hash -r
    if pnpm_check; then
      done_ "Enabled pnpm $(pnpm --version)"
    else
      MISSING=$((MISSING + 1))
      todo "pnpm is still not on PATH: open a new shell and run this script again"
    fi
  elif $installed; then
    done_ "Would enable pnpm $PNPM_PIN"
    PNPM_MAJOR="${PNPM_PIN%%.*}"
  else
    MISSING=$((MISSING + 1))
    todo "Install pnpm $PNPM_PIN: corepack enable pnpm && corepack prepare pnpm@$PNPM_PIN --activate (or npm install -g pnpm@$PNPM_PIN)"
  fi
fi

# Rust and Cargo
if [[ "$MIRROR" == cn ]]; then rustup_url="$RSPROXY/rustup-init.sh"; else rustup_url=https://sh.rustup.rs; fi
CARGO="$(cargo_bin)"
CARGO_OK=false
if [[ -n "$CARGO" ]]; then
  CARGO_VERSION="$("$CARGO" --version 2>/dev/null | awk '{print $2}')"
  if version_ge "${CARGO_VERSION:-0}" "$CARGO_MIN"; then
    ok "cargo $CARGO_VERSION ($CARGO)"
    CARGO_OK=true
  else
    bad "cargo ${CARGO_VERSION:-?} at $CARGO is older than $CARGO_MIN"
    if [[ -x "$HOME/.cargo/bin/rustup" ]] && confirm "Update Rust with rustup update (into ~/.rustup; no sudo)?"; then
      if run "$HOME/.cargo/bin/rustup" update; then
        done_ "Updated Rust with rustup"
        CARGO_OK=true
      fi
    fi
  fi
else
  bad "Rust (cargo) is missing"
  if has curl && confirm "Install Rust with rustup (into ~/.cargo and ~/.rustup; no sudo)?"; then
    rustup_flags=(-y --profile minimal)
    if confirm_profile "Let rustup add ~/.cargo/bin to your shell profile (otherwise this run uses it and you add . \"\$HOME/.cargo/env\" yourself)?"; then
      :
    else
      rustup_flags+=(--no-modify-path)
      todo "Put Rust on your PATH: add . \"\$HOME/.cargo/env\" to $(shell_profile)"
    fi
    if $DRY_RUN; then
      printf '    %s[dry-run]%s curl --proto =https --tlsv1.2 -sSf %s | sh -s -- %s\n' "$DIM" "$RESET" "$rustup_url" "${rustup_flags[*]}"
      CARGO_OK=true
      done_ "Would install Rust with rustup"
    else
      printf '    %s$ curl --proto =https --tlsv1.2 -sSf %s | sh -s -- %s%s\n' "$DIM" "$rustup_url" "${rustup_flags[*]}" "$RESET"
      if curl --proto '=https' --tlsv1.2 -sSf "$rustup_url" | sh -s -- "${rustup_flags[@]}"; then
        CARGO="$HOME/.cargo/bin/cargo"
        export PATH="$HOME/.cargo/bin:$PATH"
        CARGO_OK=true
        done_ "Installed Rust ($("$CARGO" --version | awk '{print $2}')) with rustup"
      fi
    fi
  fi
fi
if ! $CARGO_OK; then
  MISSING=$((MISSING + 1))
  todo "Install or update Rust $CARGO_MIN+: curl --proto '=https' --tlsv1.2 -sSf $rustup_url | sh -s -- -y (or rustup update)"
fi

if [[ ${#SUDO_CMDS[@]} -gt 0 ]]; then
  say ""
  if [[ -n "$SUDO" ]]; then
    say "  These need administrator rights; this script does not run sudo. Run them yourself:"
  else
    say "  These change the system; this script does not run them. Run them yourself (as root):"
  fi
  # They come first in the summary: Node.js, pnpm and Rust need them (curl, a compiler).
  sudo_todo=()
  for c in "${SUDO_CMDS[@]}"; do
    say "    $c"
    sudo_todo+=("Run: $c")
  done
  TODO=("${sudo_todo[@]}" ${TODO[@]+"${TODO[@]}"})
fi

# ---------------------------------------------------------------- summary printer

print_summary() {
  section "Summary"
  local item
  if $DRY_RUN; then say "${BOLD}Would do${RESET}"; else say "${BOLD}Done${RESET}"; fi
  if [[ ${#DONE[@]} -eq 0 ]]; then say "  (nothing)"; else for item in "${DONE[@]}"; do say "  - $item"; done; fi
  say "${BOLD}Skipped (already in place, or not chosen)${RESET}"
  if [[ ${#SKIPPED[@]} -eq 0 ]]; then say "  (nothing)"; else for item in "${SKIPPED[@]}"; do say "  - $item"; done; fi
  say "${BOLD}Still for you to do${RESET}"
  if [[ ${#TODO[@]} -eq 0 ]]; then say "  (nothing)"; else
    local n=1
    for item in "${TODO[@]}"; do say "  $n. $item"; n=$((n + 1)); done
  fi
  say ""
  say "Start the web client and print its links: $WEB_START"
  say "Problems: docs/get-started/troubleshooting.md    Mirrors: docs/get-started/mirrors.md"
  $DRY_RUN && say "${YELLOW}Dry run: nothing above was actually changed.${RESET}"
  return 0
}

if [[ $MISSING -gt 0 ]]; then
  if $DRY_RUN; then
    warn "$MISSING prerequisite(s) missing; a real run stops here. Showing the rest of the plan anyway."
  else
    bad "$MISSING prerequisite(s) missing; fix them and run this script again."
    print_summary
    exit 1
  fi
fi

# ---------------------------------------------------------------- build

section "Build this checkout"

DSH_ONLY=false
[[ ${#HOSTS[@]} -eq 1 ]] && selected dsh && DSH_ONLY=true
SIDECAR="harness/audio-io/npm/$PLATFORM/bin/amphionlive-voice"

# pnpm keeps a copy of the lockfile it installed in node_modules/.pnpm/lock.yaml.
if [[ -f node_modules/.pnpm/lock.yaml ]] && cmp -s node_modules/.pnpm/lock.yaml pnpm-lock.yaml; then
  ok "dependencies match pnpm-lock.yaml"
  skip "pnpm install (node_modules already matches the lockfile)"
else
  run pnpm install --frozen-lockfile
  done_ "pnpm install --frozen-lockfile"
fi

# tsc --build is incremental, so an up-to-date build takes seconds.
if $DSH_ONLY; then
  run pnpm --filter '@amphionlive/host-dsh...' build
  done_ "pnpm --filter '@amphionlive/host-dsh...' build (DSH and the packages it uses, as pnpm dsh:install does)"
else
  run pnpm build
  done_ "pnpm build (incremental)"
fi

sidecar_current() {
  [[ -x "$SIDECAR" ]] || return 1
  [[ -z "$(find harness/audio-io/crate -path harness/audio-io/crate/target -prune -o -type f -newer "$SIDECAR" -print 2>/dev/null | head -n 1)" ]] || return 1
  [[ ! scripts/stage-audio-platform.mjs -nt "$SIDECAR" ]]
}
if sidecar_current; then
  ok "audio sidecar is newer than its sources: $SIDECAR"
  skip "pnpm audio:package (sidecar already built from the current sources)"
else
  if [[ -n "$CARGO_MIRROR_HOME" ]]; then
    if ! $DRY_RUN; then
      mkdir -p "$CARGO_MIRROR_HOME"
      cat >"$CARGO_MIRROR_HOME/config.toml" <<EOF
# Written by AmphionLive scripts/install.sh --mirror cn; used only for its sidecar build.
[source.crates-io]
replace-with = "rsproxy-sparse"

[source.rsproxy-sparse]
registry = "sparse+$RSPROXY/index/"
EOF
    fi
    say "    crates come from sparse+$RSPROXY/index/ (CARGO_HOME=$CARGO_MIRROR_HOME for this build only)"
    run env CARGO_HOME="$CARGO_MIRROR_HOME" pnpm audio:package
  else
    run pnpm audio:package
  fi
  done_ "pnpm audio:package (sidecar at $SIDECAR)"
fi

# ---------------------------------------------------------------- web command

section "AmphionLive web command"
WEB_INSTALLED=false
if [[ -L "$WEB_COMMAND" && "$(readlink "$WEB_COMMAND")" == "$WEB_ENTRY" ]]; then
  skip "$WEB_COMMAND already points to this checkout"
  WEB_INSTALLED=true
elif [[ -e "$WEB_COMMAND" || -L "$WEB_COMMAND" ]]; then
  warn "$WEB_COMMAND already exists. To use this checkout, run $WEB_START"
elif run mkdir -p "$(dirname "$WEB_COMMAND")" && run ln -s -n "$WEB_ENTRY" "$WEB_COMMAND"; then
  done_ "Installed the amphionlive web command at $WEB_COMMAND"
  WEB_INSTALLED=true
else
  warn "Could not install $WEB_COMMAND. To launch from the checkout, run $WEB_START"
fi

if $WEB_INSTALLED; then
  if [[ "$(command -v amphionlive || true)" == "$WEB_COMMAND" ]]; then
    WEB_START="amphionlive"
  else
    WEB_START="$(show_cmd "$WEB_COMMAND")"
    say '  To use amphionlive by name, put ~/.local/bin first on PATH.'
    say '  export PATH="$HOME/.local/bin:$PATH"'
  fi
fi

# ---------------------------------------------------------------- hosts

ABS_PI="$REPO/harness/hosts/pi"
ABS_CLAUDE_PLUGIN="$REPO/harness/hosts/claude-code/plugin"
ABS_CODEX="$REPO/harness/hosts/codex-cli"
ABS_DSH="$REPO/harness/hosts/dsh"

setup_pi() {
  section "Pi"
  if ! has pi; then
    warn "pi is not on PATH"
    todo "Install Pi 1.1.0+: npm install -g @earendil-works/pi-coding-agent, then run this script again with --host pi"
    return
  fi
  local list
  list="$(pi list 2>/dev/null || true)"
  if printf '%s' "$list" | grep -qF "$ABS_PI"; then
    ok "Pi already loads $ABS_PI"
    skip "pi install (Pi already loads this checkout)"
  else
    if printf '%s' "$list" | grep -q '@amphionteam/amphionlive-pi'; then
      warn "Pi also loads the published npm:@amphionteam/amphionlive-pi; load only one copy"
      todo "Remove the published Pi package: pi remove npm:@amphionteam/amphionlive-pi"
    fi
    say "  Adds this checkout to Pi's package list (Pi's own settings under ~/.pi/agent)."
    if confirm "Run pi install $ABS_PI?"; then
      run pi install "$ABS_PI"
      done_ "pi install $ABS_PI"
    else
      todo "Add AmphionLive to Pi: pi install $ABS_PI"
    fi
  fi
  if [[ "$VOICE" == codex ]]; then
    todo "Pi: restart Pi fully and run /login openai-codex in it; /live status prints a 'AmphionLive ·' line"
  else
    todo "Pi: restart Pi fully; /live status prints a 'AmphionLive ·' line naming amphionlive-1"
  fi
}

CLAUDE_MARKETPLACE=amphionlive
CLAUDE_PLUGIN_ID="amphionlive@$CLAUDE_MARKETPLACE"

# Prints the folder Claude Code reads a marketplace or an installed plugin from, or nothing.
# $1 is marketplace or plugin, $2 the name or id.
claude_folder() {
  local listing
  if [[ "$1" == marketplace ]]; then listing="$(claude plugin marketplace list --json)"; else listing="$(claude plugin list --json)"; fi
  printf '%s' "$listing" | node -e '
    const [kind, name] = process.argv.slice(1);
    const rows = JSON.parse(require("fs").readFileSync(0, "utf8"));
    const row = rows.find(r => (kind === "marketplace" ? r.name : r.id) === name);
    if (row) console.log(kind === "marketplace" ? row.path ?? "" : row.readFromFolder ?? "");
  ' "$1" "$2"
}

setup_claude() {
  section "Claude Code"
  if ! has claude; then
    warn "claude is not on PATH"
    todo "Install Claude Code: npm install -g @anthropic-ai/claude-code, then run this script again with --host claude"
    return
  fi
  if [[ -f "$ABS_CLAUDE_PLUGIN/.claude-plugin/plugin.json" && -f "$REPO/harness/hosts/claude-code/dist/src/host.js" ]] || $DRY_RUN; then
    ok "plugin folder: $ABS_CLAUDE_PLUGIN"
  else
    bad "harness/hosts/claude-code/dist/src/host.js is missing: the build did not finish"
  fi
  # Earlier versions of this script added a claude-live alias with --plugin-dir; with the
  # plugin installed it would load AmphionLive a second time.
  local profile
  profile="$(shell_profile)"
  if [[ -f "$profile" ]] && grep -q "^alias claude-live=" "$profile"; then
    warn "$profile still has the claude-live alias from an earlier install"
    todo "Remove the claude-live alias from $profile and start Claude Code as plain claude"
  fi
  # The plugin folder is also a one-plugin marketplace. Claude Code reads a plugin installed
  # from a folder marketplace from that folder, so a rebuild needs no reinstall.
  local market installed
  market="$(claude_folder marketplace "$CLAUDE_MARKETPLACE")"
  installed="$(claude_folder plugin "$CLAUDE_PLUGIN_ID")"
  if [[ "$installed" == "$ABS_CLAUDE_PLUGIN" ]]; then
    ok "Claude Code already has $CLAUDE_PLUGIN_ID from this checkout"
    skip "claude plugin install (already installed from this checkout)"
  elif [[ -n "$market" && "$market" != "$ABS_CLAUDE_PLUGIN" ]]; then
    warn "Claude Code's $CLAUDE_MARKETPLACE marketplace points at another folder: $market"
    todo "Switch Claude Code to this checkout: claude plugin uninstall $CLAUDE_PLUGIN_ID; claude plugin marketplace remove $CLAUDE_MARKETPLACE; then run this script again with --host claude"
  else
    say "  Registers this checkout's plugin folder as the $CLAUDE_MARKETPLACE marketplace and installs $CLAUDE_PLUGIN_ID (user scope)."
    if confirm "Install $CLAUDE_PLUGIN_ID into Claude Code?"; then
      [[ -n "$market" ]] || run claude plugin marketplace add "$ABS_CLAUDE_PLUGIN"
      run claude plugin install "$CLAUDE_PLUGIN_ID"
      done_ "claude plugin install $CLAUDE_PLUGIN_ID"
    else
      todo "Install AmphionLive into Claude Code: claude plugin marketplace add \"$ABS_CLAUDE_PLUGIN\" && claude plugin install $CLAUDE_PLUGIN_ID"
    fi
  fi
  todo "Claude Code: restart it; /live status prints a 'AmphionLive ·' line; /live devices, then /live to talk"
}

# The folder pnpm puts global commands in, or nothing when pnpm has none set up.
pnpm_global_bin() { pnpm bin --global 2>/dev/null || true; }

setup_codex() {
  section "Codex CLI"
  if ! has codex; then
    warn "codex is not on PATH"
    todo "Install Codex CLI: npm install -g @openai/codex, then run this script again with --host codex"
    return
  fi
  local current target="" bin
  current="$(command -v amphionlive-codex 2>/dev/null || true)"
  # pnpm's global command is a shell shim: follow the script it runs back to its real folder.
  # shellcheck disable=SC2016 # the $basedir in the JavaScript is shim text, not a shell variable
  [[ -n "$current" ]] && target="$(node -e '
    const fs = require("fs"), path = require("path");
    const bin = fs.realpathSync(process.argv[1]);
    const text = fs.readFileSync(bin, "utf8");
    const tagged = /^# cmd-shim-target=(.+)$/m.exec(text);
    const relative = /"\$basedir\/([^"]+\.js)"/.exec(text);
    const script = tagged ? tagged[1] : relative ? path.join(path.dirname(bin), relative[1]) : bin;
    console.log(fs.realpathSync(script));
  ' "$current" 2>/dev/null || true)"
  if [[ -n "$target" && "$target" == "$ABS_CODEX"/* ]]; then
    ok "amphionlive-codex comes from this checkout ($current)"
    skip "global link of harness/hosts/codex-cli (already linked)"
  else
    [[ -n "$current" ]] && warn "amphionlive-codex on PATH comes from elsewhere: $current"
    bin="$(pnpm_global_bin)"
    if [[ -z "$bin" ]]; then
      say "  pnpm has no global bin folder yet. pnpm setup creates one and adds it to your shell profile."
      if confirm_profile "Run pnpm setup (edits $(shell_profile))?"; then
        run pnpm setup
        done_ "pnpm setup (global bin folder added to your shell profile)"
      fi
      todo "Codex CLI: open a new shell (so PNPM_HOME is set) and run this script again with --host codex"
      $DRY_RUN || return 0
      bin='<pnpm global bin folder>'
    fi
    if [[ "$bin" != '<pnpm global bin folder>' && ":$PATH:" != *":$bin:"* ]]; then
      warn "pnpm's global bin folder $bin is not on PATH; Codex CLI must find amphionlive-codex-host there"
      todo "Put $bin on PATH (pnpm setup does it), then open a new shell"
    fi
    say "  Links harness/hosts/codex-cli globally: amphionlive-codex, amphionlive-codex-host and"
    say "  amphionlive-codex-hook appear in $bin and point at this checkout."
    if confirm "Link the Codex CLI plugin's commands globally with pnpm?"; then
      if [[ "$PNPM_MAJOR" -ge 11 ]]; then
        run pnpm add --global "$ABS_CODEX"
      else
        run pnpm --dir "$ABS_CODEX" link --global
      fi
      done_ "Linked amphionlive-codex, amphionlive-codex-host, amphionlive-codex-hook into $bin"
      $DRY_RUN || hash -r
    else
      todo "Codex CLI: pnpm --dir harness/hosts/codex-cli link --global (pnpm 11: pnpm add --global ./harness/hosts/codex-cli)"
      return
    fi
  fi
  if codex plugin list --marketplace amphionlive --json 2>/dev/null | node -e '
    const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
    try {
      const plugin = JSON.parse(fs.readFileSync(0, "utf8")).installed.find(p => p.pluginId === "amphionlive-codex@amphionlive" && p.enabled);
      if (!plugin || plugin.source?.path !== process.argv[1]) process.exit(1);
      const cache = path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "plugins/cache/amphionlive/amphionlive-codex", plugin.version);
      const current = [".codex-plugin/plugin.json", ".mcp.json", "skills/live/SKILL.md", "hooks/hooks.json"].every(file =>
        fs.readFileSync(path.join(cache, file)).equals(fs.readFileSync(path.join(plugin.source.path, file))));
      process.exit(current ? 0 : 1);
    } catch { process.exit(1); }
  ' "$ABS_CODEX/plugin"; then
    ok "Codex CLI already lists amphionlive-codex@amphionlive"
    skip "amphionlive-codex install (installed copy is current)"
  else
    say "  Registers the plugin with Codex CLI: codex plugin marketplace add <plugin folder>, then"
    say "  codex plugin add amphionlive-codex@amphionlive (Codex CLI copies it under \$CODEX_HOME/plugins/cache)."
    if confirm "Run amphionlive-codex install?"; then
      run amphionlive-codex install
      done_ "amphionlive-codex install"
    else
      todo "Codex CLI: amphionlive-codex install"
    fi
  fi
  todo "Codex CLI: in your project terminal, run amphionlive-codex doctor --test. Follow its next step, then open Codex and type \$live."
}

dsh_running() {
  if [[ $OS == darwin ]]; then
    pgrep -f 'DeepSeek Harness.app/Contents/MacOS/' >/dev/null 2>&1
  else
    pgrep -if 'deepseek-harness|dsh-desktop' >/dev/null 2>&1
  fi
}

# The desktop app's version, when it can be found. An older app than DSH_MIN skips the
# bundle at startup, so AmphionLive would be missing with only a line in DSH's own log.
# DSH's own command, which installs a plugin the way its Plugins page does: it checks
# engines.dsh, runs DSH's bundled pnpm and selects the bundle, whether or not DSH is running.
# The desktop app carries it; DSH links it as /usr/local/bin/dsh only when asked to.
dsh_cli() {
  local app
  if [[ -n "${DSH_CLI:-}" ]]; then printf '%s\n' "$DSH_CLI"; return 0; fi
  if [[ $OS == darwin ]]; then
    for app in "/Applications/DeepSeek Harness.app" "$HOME/Applications/DeepSeek Harness.app"; do
      [[ -x "$app/Contents/Resources/runtime/cli/bin/dsh" ]] || continue
      printf '%s\n' "$app/Contents/Resources/runtime/cli/bin/dsh"
      return 0
    done
  fi
  has dsh && command -v dsh
}

dsh_version() {
  local app v
  if [[ $OS == darwin ]]; then
    for app in "/Applications/DeepSeek Harness.app" "$HOME/Applications/DeepSeek Harness.app"; do
      [[ -f "$app/Contents/Info.plist" ]] || continue
      v="$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$app/Contents/Info.plist" 2>/dev/null || true)"
      [[ -n "$v" ]] && { printf '%s\n' "$v"; return 0; }
    done
  fi
  return 1
}

setup_dsh() {
  section "DSH"
  local profile="${DSH_PROFILE:-$HOME/.dsh/profiles/desktop}"
  local manifest="$profile/package.json"
  local want="link:$ABS_DSH"
  if [[ ! -f "$manifest" ]]; then
    warn "no DSH profile at $profile"
    todo "DSH: install the desktop app, launch it once so it creates its profile, quit it fully, then run this script again with --host dsh (another profile: DSH_PROFILE=<folder>)"
    return
  fi
  local dv
  if dv="$(dsh_version)"; then
    if version_ge "$dv" "$DSH_MIN"; then
      ok "DeepSeek Harness $dv"
    else
      bad "DeepSeek Harness $dv is older than $DSH_MIN"
      todo "DSH: update the DeepSeek Harness desktop app to $DSH_MIN or newer, then run this script again with --host dsh"
      return
    fi
  else
    warn "could not read the DeepSeek Harness version; it needs $DSH_MIN or newer"
  fi
  local state
  state="$(node -e '
    const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const dep = (m.dependencies || {})["amphionlive-dsh"] || "";
    const bundles = ((m.dsh || {}).profile || {}).bundles || [];
    console.log((dep === process.argv[2] ? "dep-ok" : dep ? "dep-other" : "dep-none") + " " + (bundles.includes("amphionlive-dsh") ? "bundle-ok" : "bundle-none"));
    if (dep && dep !== process.argv[2]) console.log(dep);
  ' "$manifest" "$want")"
  local flags="${state%%$'\n'*}" other=""
  [[ "$state" == *$'\n'* ]] && other="${state#*$'\n'}"
  local linked=false
  if [[ "$flags" == "dep-ok bundle-ok" ]] && [[ -e "$profile/node_modules/amphionlive-dsh" ]]; then
    ok "the DSH profile already loads this checkout ($manifest)"
    skip "DSH profile (already links $ABS_DSH)"
    linked=true
  else
    local cli="" name=""
    if [[ "$(dirname "$profile")" == "${DSH_HOME:-$HOME/.dsh}/profiles" ]]; then
      name="$(basename "$profile")"
      cli="$(dsh_cli || true)"
    fi
    if [[ -n "$cli" ]]; then
      say "  Adds AmphionLive to the DSH profile \"$name\" with DSH's own plugin command, as its Plugins page"
      say "  would; DSH can stay open."
      if confirm "Add AmphionLive to the DSH profile?"; then
        if run "$cli" plugin --profile "$name" add "amphionlive-dsh@$want"; then
          done_ "DSH profile $name loads $ABS_DSH"
          linked=true
        else
          bad "DSH's plugin command failed; its output above says why"
          todo "DSH: fix what DSH's plugin command printed, then run this script again with --host dsh"
        fi
      else
        todo "DSH: run $(show_cmd "$cli" plugin --profile "$name" add "amphionlive-dsh@$want")"
      fi
    else
      say "  Profile manifest: $manifest"
      [[ "$flags" == dep-other* ]] && say "    change dependencies.amphionlive-dsh from \"$other\" to \"$want\""
      [[ "$flags" == dep-none* ]] && say "    add dependencies.amphionlive-dsh = \"$want\""
      [[ "$flags" == *bundle-none ]] && say "    add \"amphionlive-dsh\" to dsh.profile.bundles"
      say "    keep every other dependency, bundle and setting; save a backup beside it first"
      say "    then: pnpm --dir \"$profile\" install"
      if dsh_running; then
        bad "DSH is running. Quit it fully (not just close the window) before its profile changes."
        if $DRY_RUN; then
          warn "a real run stops the DSH step here"
        else
          todo "DSH: quit DSH fully, then run this script again with --host dsh"
          return
        fi
      fi
      if ! $YES && ! $DRY_RUN; then
        if ! confirm "Is DSH fully quit (no DSH window or menu-bar icon left)?"; then
          todo "DSH: quit DSH fully, then run this script again with --host dsh"
          return
        fi
      fi
      if confirm "Change the DSH profile as shown above?"; then
        local backup
        backup="$manifest.bak-$(date +%Y%m%d%H%M%S)"
        if $DRY_RUN; then
          printf '    %s[dry-run]%s cp %s %s, then merge the two entries with node\n' "$DIM" "$RESET" "$manifest" "$backup"
        else
          cp "$manifest" "$backup"
          node -e '
            const fs = require("fs");
            const [file, want] = process.argv.slice(1);
            const m = JSON.parse(fs.readFileSync(file, "utf8"));
            m.dependencies = {...(m.dependencies || {}), "amphionlive-dsh": want};
            m.dsh = m.dsh || {};
            m.dsh.profile = m.dsh.profile || {};
            const bundles = Array.isArray(m.dsh.profile.bundles) ? m.dsh.profile.bundles : [];
            if (!bundles.includes("amphionlive-dsh")) bundles.push("amphionlive-dsh");
            m.dsh.profile.bundles = bundles;
            fs.writeFileSync(file, JSON.stringify(m, null, 2) + "\n");
          ' "$manifest" "$want"
          say "    backup: $backup"
        fi
        run pnpm --dir "$profile" install
        done_ "DSH profile links $ABS_DSH (backup beside $manifest)"
        linked=true
      else
        todo "DSH: with DSH quit, merge the profile entries as in docs/get-started/from-source.md#dsh"
      fi
    fi
  fi
  if $linked; then
    # The pet's Electron runtime, downloaded once ahead of the first start (ELECTRON_MIRROR applies).
    local electron_dir path_txt=""
    electron_dir="$(cd "$ABS_DSH" && node -p 'require("path").dirname(require.resolve("electron/package.json"))' 2>/dev/null || true)"
    [[ -n "$electron_dir" ]] && path_txt="$electron_dir/path.txt"
    if [[ -n "$path_txt" && -s "$path_txt" ]]; then
      ok "Electron runtime for the desktop pet is present"
      skip "Electron download (already present)"
    elif [[ -n "$electron_dir" || $DRY_RUN == true ]]; then
      say "  Downloads the desktop pet's Electron runtime (over 100 MB, about 300 MB for Electron 44) now instead of at the first start."
      if run node "${electron_dir:-<electron>}/install.js"; then
        done_ "Downloaded the Electron runtime for the desktop pet"
      else
        todo "DSH: the Electron download failed; the pet downloads it on its first start (or retry with --mirror cn)"
      fi
    fi
  fi
  todo "DSH: quit DSH fully if it is open, reopen it and open a conversation; DSH's Plugins page lists AmphionLive, the message box shows its microphone button and /live is a command"
}

setup_web() {
  section "Browser client"
  say "With your model server reachable, run $WEB_START (docs/get-started/hosts/web.md)."
}

for h in "${HOSTS[@]}"; do
  case "$h" in
    pi) setup_pi ;; claude) setup_claude ;; codex) setup_codex ;; dsh) setup_dsh ;; web) setup_web ;;
  esac
done

# ---------------------------------------------------------------- voice model

section "Voice model"
if [[ "$VOICE" == codex ]]; then
  say "  gpt-live-1-codex (remote, OpenAI): needs the ChatGPT login you use for Codex."
  if $NEEDS_AGENT_HOST; then
    auth="${CODEX_HOME:-$HOME/.codex}/auth.json"
    if [[ -s "$auth" ]]; then
      ok "a Codex CLI login file is present (${CODEX_HOME:-~/.codex}/auth.json; its contents are not read)"
      skip "ChatGPT sign-in (login file present)"
    else
      if has codex; then
        todo "Sign in for voice: codex -c 'cli_auth_credentials_store=\"file\"' login (Pi: /login openai-codex inside Pi). Never share auth.json"
      else
        warn "the codex command is not installed; the ChatGPT voice login needs the Codex CLI"
        todo "Sign in for voice: install the Codex CLI first (npm install -g @openai/codex), then run codex -c 'cli_auth_credentials_store=\"file\"' login (Pi: /login openai-codex inside Pi needs no Codex CLI). Never share auth.json"
      fi
      if selected dsh; then
        todo "DSH: ChatGPT/Codex login is not needed if you prefer another voice model: open DSH Settings -> AmphionLive, the pet's Voice model menu, or run /live model to switch to hosted AmphionLive-1.0, Qwen, OpenAI Realtime or local AmphionLive-1.0"
      fi
    fi
  fi
else
  say "  amphionlive-1 (remote, your GPU node): the model server is set up on that node, not here."
  CONFIG="$(node --input-type=module -e '
    import {pathToFileURL} from "node:url";
    const config = await import(pathToFileURL(process.argv[1]).href);
    console.log(config.explicitConfigPath() ?? config.userSettingsFile("config.json"));
  ' "$REPO/harness/core/src/local-config.mjs")"
  current_provider=""
  if [[ -f "$CONFIG" ]]; then
    current_provider="$(node -p 'const f = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).frontend; f ? (f.provider || f.protocol || "openai-realtime") : ""' "$CONFIG" 2>/dev/null || echo '?')"
  fi
  if $NEEDS_AGENT_HOST; then
    if [[ "$current_provider" == amphionlive-1* ]]; then
      ok "$CONFIG already selects $current_provider"
      skip "voice frontend config (already amphionlive-1)"
    elif [[ -n "$current_provider" ]]; then
      warn "$CONFIG already selects frontend '$current_provider'; left as is"
      todo "To talk to amphionlive-1, set frontend.provider to amphionlive-1 with /live config (docs/user-guide/voice-frontends.md)"
    else
      say "  Would set in $CONFIG (other settings kept):"
      say '    "frontend": {"provider": "amphionlive-1", "websocketUrl": "ws://127.0.0.1:8765", "voice": "serena"}'
      if confirm "Write this frontend section to your AmphionLive config?"; then
        if $DRY_RUN; then
          printf '    %s[dry-run]%s merge the frontend section into %s\n' "$DIM" "$RESET" "$CONFIG"
        else
          mkdir -p "$(dirname "$CONFIG")"
          [[ -f "$CONFIG" ]] && cp "$CONFIG" "$CONFIG.bak-$(date +%Y%m%d%H%M%S)"
          node -e '
            const fs = require("fs");
            const file = process.argv[1];
            const m = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
            m.frontend = {provider: "amphionlive-1", websocketUrl: "ws://127.0.0.1:8765", voice: "serena"};
            fs.writeFileSync(file, JSON.stringify(m, null, 2) + "\n", {mode: 0o600});
          ' "$CONFIG"
        fi
        done_ "Selected amphionlive-1 in $CONFIG (ws://127.0.0.1:8765)"
      else
        todo "Select amphionlive-1: /live config, or the frontend section in docs/user-guide/voice-frontends.md"
      fi
    fi
  fi
fi
# The browser client talks to AmphionLive-1.0 only, whatever the agent hosts use.
if [[ "$VOICE" != codex ]] || selected web; then
  todo "GPU node: start the AmphionLive-1.0 server (model_serving/README.md; HF_ENDPOINT and pip mirrors in docs/get-started/mirrors.md), then keep a tunnel open: ssh -N -L 8765:127.0.0.1:8765 <user>@<gpu node>"
fi
if $NEEDS_AGENT_HOST; then
  todo "First voice session: use headphones, start voice in your host and say \"What files are in this folder?\" (docs/get-started/install.md#6-first-voice-session)"
fi

print_summary

#!/usr/bin/env bash
# Publish a tagged release from an Apple silicon Mac, for when the Release workflow's
# sidecar-macos job cannot run (no macOS runner for the repository).
#
#   ./scripts/publish-from-mac.sh v<version> [--run <release-run-id>] [--publish]
#
# It checks out the tag in a temporary worktree, so what it publishes is exactly the tagged
# commit, whatever this checkout has. There it builds the darwin-arm64 sidecar, downloads the
# linux-x64 and win32-x64 sidecars the tag's Release run built (the latest one unless --run
# names it), runs package-check, stages the packages and publishes them in the workflow's
# order: the three platform packages first, then the Pi, DSH, Claude Code and Codex CLI
# plugins. Without
# --publish every npm publish is a --dry-run. Already-published versions are skipped, so a
# run that stopped partway can be run again. See docs/contributing/releasing.md.
#
# Runs on the macOS system bash (3.2).
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
GITHUB_REPO=AmphionTeam/AmphionLive
NODE_MIN=22.19.0
PACKAGES="voice-linux-x64 voice-darwin-arm64 voice-win32-x64 pi dsh claude codex"

usage() {
  cat <<'EOF'
Usage: ./scripts/publish-from-mac.sh v<version> [--run <release-run-id>] [--publish]

  --run <id>   The Release run whose voice-linux-x64 and voice-win32-x64 artifacts to use
               (default: the latest Release run for the tag).
  --publish    Publish for real. Without it every npm publish is a --dry-run.
EOF
}

fail() {
  echo "error: $*" >&2
  exit 1
}

# version_ge 22.19.0 22.9 -> true when $1 >= $2 (numeric, dot-separated, up to 3 parts).
version_ge() {
  local IFS=.
  local -a a b
  read -r -a a <<<"$1"
  read -r -a b <<<"$2"
  local i
  for i in 0 1 2; do
    if ((${a[i]:-0} > ${b[i]:-0})); then return 0; fi
    if ((${a[i]:-0} < ${b[i]:-0})); then return 1; fi
  done
  return 0
}

TAG=""
RUN=""
PUBLISH=false
while (($#)); do
  case "$1" in
    --run) RUN="${2:?--run needs a run id}"; shift 2 ;;
    --publish) PUBLISH=true; shift ;;
    -h | --help) usage; exit 0 ;;
    v*) TAG="$1"; shift ;;
    *) usage >&2; exit 2 ;;
  esac
done
[[ -n $TAG ]] || { usage >&2; exit 2; }

# Prerequisites.
[[ $(uname -s) == Darwin && $(uname -m) == arm64 ]] || fail "run this on an Apple silicon Mac"
for command in git node gh; do
  command -v "$command" >/dev/null || fail "$command is not installed"
done
version_ge "$(node -p 'process.versions.node')" "$NODE_MIN" || fail "Node.js $NODE_MIN or newer is required"
[[ -x $HOME/.cargo/bin/cargo ]] || command -v cargo >/dev/null ||
  fail "Rust is not installed: curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh"
xcode-select -p >/dev/null 2>&1 || fail "the Xcode command line tools are not installed: xcode-select --install"
gh auth status >/dev/null 2>&1 || fail "gh is not signed in: gh auth login"
if $PUBLISH && ! gh auth status 2>&1 | grep -q "write:packages"; then
  fail "the gh token cannot publish packages: gh auth refresh -s write:packages"
fi

# The tagged commit, in a worktree of its own.
git -C "$REPO" fetch --quiet origin "refs/tags/$TAG:refs/tags/$TAG" || fail "no tag $TAG on origin"
WORK="$(mktemp -d)"
cleanup() {
  git -C "$REPO" worktree remove --force "$WORK/src" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT
git -C "$REPO" worktree add --quiet --detach "$WORK/src" "$TAG"
cd "$WORK/src"
# The pnpm the tag pins in "packageManager", the one the Release workflow's pnpm/action-setup runs.
PNPM_VERSION="$(node -p "require('./package.json').packageManager.replace(/^pnpm@/, '')")"
pnpm() { npx -y "pnpm@$PNPM_VERSION" "$@"; }

VERSION="$(node -p "require('./harness/hosts/pi/package.json').version")"
[[ "v$VERSION" == "$TAG" ]] || fail "tag $TAG does not match package version $VERSION"

if [[ -z $RUN ]]; then
  RUN="$(gh run list -R "$GITHUB_REPO" --workflow release.yml --branch "$TAG" --limit 1 \
    --json databaseId -q '.[0].databaseId')"
  [[ -n $RUN ]] || fail "no Release run for $TAG; pass --run <id>"
fi

echo "== Building $TAG"
CI=true pnpm install --frozen-lockfile --config.confirmModulesPurge=false
pnpm build
node scripts/stage-audio-platform.mjs --build

echo "== Placing the linux-x64 sidecar from Release run $RUN"
LINUX_BIN=harness/audio-io/npm/linux-x64/bin
mkdir -p "$LINUX_BIN"
gh run download "$RUN" -R "$GITHUB_REPO" -n voice-linux-x64 -D "$LINUX_BIN"
# Artifacts drop the executable bit.
chmod +x "$LINUX_BIN/amphionlive-voice"
echo "== Placing the win32-x64 sidecar from Release run $RUN"
WINDOWS_BIN=harness/audio-io/npm/win32-x64/bin
mkdir -p "$WINDOWS_BIN"
gh run download "$RUN" -R "$GITHUB_REPO" -n voice-win32-x64 -D "$WINDOWS_BIN"
# Staging skips a platform package without its binary; a release needs all three.
for target in linux-x64 darwin-arm64; do
  [[ -x harness/audio-io/npm/$target/bin/amphionlive-voice ]] || fail "no $target sidecar binary"
done
[[ -f $WINDOWS_BIN/amphionlive-voice.exe ]] || fail "no win32-x64 sidecar binary"

echo "== Checking the packages install and load"
node scripts/package-check.mjs

echo "== Staging"
node scripts/stage-release.mjs --out "$WORK/release"

NODE_AUTH_TOKEN="$(gh auth token)"
export NODE_AUTH_TOKEN
NPMRC="$WORK/.npmrc"
# The token stays in the environment; the file only names it.
# shellcheck disable=SC2016
printf '@amphionteam:registry=https://npm.pkg.github.com\n//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}\n' >"$NPMRC"

flags=(--userconfig "$NPMRC")
if $PUBLISH; then echo "== Publishing $TAG"; else echo "== Dry run for $TAG (add --publish to publish)"; flags+=(--dry-run); fi
for name in $PACKAGES; do
  dir="$WORK/release/$name"
  spec="$(node -p "const p = require('$dir/package.json'); p.name + '@' + p.version")"
  [[ ${spec%@*} == "@amphionteam/amphionlive-$name" ]] || fail "unexpected package for $name: $spec"
  if npm view --userconfig "$NPMRC" "$spec" version >/dev/null 2>&1; then
    echo "$spec is already published"
    continue
  fi
  npm publish "${flags[@]}" "$dir"
done

if $PUBLISH; then
  echo "== Done. Check: gh api /orgs/AmphionTeam/packages/npm/amphionlive-codex/versions --jq '.[].name'"
else
  echo "== Dry run finished. Run again with --publish to publish $TAG."
fi

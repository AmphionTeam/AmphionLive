# Install from source

Build AmphionLive from a checkout, load it into Pi, Claude Code, Codex CLI or DSH, and start a
first voice session.

Use this route to work on AmphionLive, or to get changes on `main` that the published 0.2.3
does not have yet. Every step ends with a check: stop at the
first that fails and see [troubleshooting.md](troubleshooting.md). Steps 4, 7 and 8 differ
by host: follow only the part for yours. The published packages are in
[install.md](install.md), the development loop in
[development.md](../contributing/development.md), and what was tried by hand under
"Verified on" on each host page (for example [Pi](hosts/pi.md#verified-on)).

| Host | Version | Sidecar platforms |
| --- | --- | --- |
| Pi | 1.1.0 or newer | Linux x64 (including WSL 2 with WSLg), macOS arm64 |
| Claude Code | a version that loads plugin hook modules (CI runs 2.1.318) | Linux x64, macOS arm64 |
| Codex CLI | a version with `codex plugin` and lifecycle hooks (CI runs 0.166.0) | Linux x64, macOS arm64 |
| DSH | DeepSeek Harness desktop 0.2.0-rc.2 or newer | macOS arm64, Linux x64, Windows x64 |

## Install with the script

`scripts/install.sh` runs steps 1 to 7 for the hosts you pick, on macOS arm64 and Linux x64.
On Windows (DSH only), follow the steps below by hand in Git Bash.
It checks the prerequisites and prints the command for anything missing, builds the checkout,
and adds AmphionLive to each host. It never runs `sudo`: it prints those commands for you. It
asks before it installs a tool, registers AmphionLive with a host or changes a DSH profile
(`--yes` answers those), and before it edits a shell profile (always on a terminal). Run it
again any time: what is already in place is skipped.

A coding agent has no terminal to answer these questions, so without `--yes` they are
skipped and AmphionLive is not added to the host. The agent shows you the `--dry-run` plan and,
once you agree, runs the script with `--yes`. `--yes` never covers `sudo` or a shell profile:
those stay in the summary, for you to run or for the agent to do after asking you.

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
./scripts/install.sh --dry-run                 # pick hosts and see the plan; changes nothing
./scripts/install.sh --host claude --host codex
```

| Option | |
| --- | --- |
| `--host pi\|claude\|codex\|dsh\|web` | the hosts to set up, repeatable; asked when left out. `web`, the browser client, needs no host and is always available |
| `--voice codex\|amphionlive-1` | the voice model: `gpt-live-1-codex` (OpenAI, the default) or AmphionLive-V1 on your own GPU node; asked when left out |
| `--mirror cn` | mainland China mirrors for npm, Electron and Rust, for this run only ([mirrors.md](mirrors.md)) |
| `--dry-run` | print what would run and change, change nothing |
| `--yes` | answer yes to tool installs and host registration |

It ends with what it did, what it skipped and what is left for you: signing in, enabling the
Codex CLI hooks in `/hooks`, restarting your host and the first voice session (step 8). The
voice models run remotely either way: `gpt-live-1-codex` on OpenAI's service, AmphionLive-V1
on a GPU node you set up from [model_serving/README.md](../../model_serving/README.md).

The installer links `~/.local/bin/amphionlive` to the web launcher in your checkout. Add
`~/.local/bin` to your shell's `PATH` if needed, then run `amphionlive` from any directory.
It prints the web link and opens the Local setup link in your browser (`--no-open` only prints them).

## Let your coding agent do it

Paste this into a coding agent that can run shell commands, with your host filled in:

```text
Set up AmphionLive for <your host: Pi, Claude Code, Codex CLI, DSH or Browser> on this machine.

1. Clone https://github.com/AmphionTeam/AmphionLive.git (ask me where if I haven't said),
   run ./scripts/install.sh --host <host> --dry-run in the clone, show me the plan, and once
   I agree, run it with --yes instead of --dry-run. If it fails, follow docs/get-started/from-source.md, only the parts
   for my host. On a slow network, add --mirror cn (docs/get-started/mirrors.md).
2. Run each step's check before the next; skip anything already installed at a recent
   enough version.
3. Ask me before any command that needs sudo, changes my shell profile, or changes how my
   credentials are stored. Never print or commit login tokens.
4. DSH: let the script add AmphionLive with DSH's own plugin command; never edit DSH's
   profile files by hand while DSH's command is there.
5. Stop and tell me if a check fails and docs/get-started/troubleshooting.md doesn't
   fix it.
6. Verify that my plugin loads or that the amphionlive command serves the browser client.
   DSH is a desktop app: ask me to quit and reopen it and check its Plugins page, rather
   than operating its window.
   For delegated tasks, reuse my host's current model and account. If it needs setup, show me
   where to sign in or enter my provider's API key. Skip this for browser-only voice Q&A.
   Walk me through any required voice sign-in, hook approval, or microphone permissions.
   Show me how to start the first voice session.

End with a short summary: what you installed, what you skipped, what I still need to do.
```

## 1. System packages

The sidecar is a Rust program that builds the Opus codec from source, so it needs a C
toolchain and CMake, and on Linux also `pkg-config` and the ALSA headers. It uses CoreAudio
on macOS, PulseAudio or PipeWire's PulseAudio server on Linux, falling back to ALSA, and
WASAPI on Windows.

| System | Install |
| --- | --- |
| macOS | `xcode-select --install`, then `brew install cmake git` |
| Debian, Ubuntu | `sudo apt update`, then `sudo apt install -y build-essential cmake pkg-config libasound2-dev pulseaudio-utils git` |
| Fedora | `sudo dnf install -y gcc gcc-c++ make cmake pkgconf-pkg-config alsa-lib-devel pulseaudio-utils git` |
| Windows (DSH only) | `winget install --id Microsoft.VisualStudio.BuildTools --source winget --override "--quiet --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"`, then `winget install --source winget Kitware.CMake Git.Git` |

Check, and if `pactl info` fails, see [No sound server](troubleshooting.md#no-sound-server):

```bash
cmake --version                    # macOS: prints a version
xcode-select -p                    # macOS: prints the developer tools folder
pkg-config --modversion alsa       # Linux: prints a version
pactl info | grep "Server Name"    # Linux: names the PulseAudio or PipeWire server
```

## 2. Node.js and pnpm

Install Node.js 22.19 or newer and pnpm. `package.json` pins the pnpm version in
`packageManager`, so `corepack enable pnpm` installs that one. Any Node.js version manager works; with
[fnm](https://github.com/Schniz/fnm) (behind a slow network, see
[mirrors.md](mirrors.md#nodejs)):

```bash
curl -fsSL https://fnm.vercel.app/install | bash
# open a new shell, then:
fnm install 22
fnm default 22
corepack enable
corepack prepare pnpm@11.28.5 --activate
node --version                                    # v22.19.0 or newer
node -p "process.platform + '-' + process.arch"   # linux-x64 or darwin-arm64
pnpm --version                                    # 11.28.5, the pinned version
```

## 3. Rust

The build uses `~/.cargo/bin/cargo` whenever it exists, even if another `cargo` comes first
on your `PATH`; update that one with `rustup update` when it is too old. Where rustup or
crates.io is slow, use the mirrors in [mirrors.md](mirrors.md#rust-and-cargo).

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
. "$HOME/.cargo/env"
cargo --version   # 1.82 or newer
```

On Windows, install rustup with `winget install --source winget Rustlang.Rustup` (its default
toolchain targets MSVC, `x86_64-pc-windows-msvc`) and open a new Git Bash. The Windows build
links the C runtime into the sidecar, so it runs without the VC++ redistributable.

<a id="4-your-host-and-a-chatgpt-sign-in"></a>

## 4. Set up your coding agent and voice model

Install your host if you do not have it yet:

| Host | Install | Check |
| --- | --- | --- |
| Pi | `npm install -g @earendil-works/pi-coding-agent` | `pi --version` prints 1.1.0 or newer |
| Claude Code | `npm install -g @anthropic-ai/claude-code` | `claude --version` prints a version |
| Codex CLI | `npm install -g @openai/codex` | `codex plugin --help` lists `marketplace` |
| DSH | install the desktop app and launch it once so it creates its profile | `ls ~/.dsh/profiles/desktop/package.json` finds the manifest |

For delegated tasks, try a typed question in the host. If it already answers, use its current
model and account. Otherwise follow [the backend setup for your host](install.md#configure-your-coding-agent)
to choose a subscription or configure a provider API key. Browser-only voice Q&A can skip host setup.

For the default ChatGPT voice model, follow the [voice sign-in steps](install.md#3-sign-in-for-voice).
For self-hosted AmphionLive or a cloud realtime API, [configure that voice frontend](../user-guide/voice-frontends.md).

## 5. Build AmphionLive

The repository is private: you need a GitHub account with access to it, and Git signed in
over HTTPS (for example with `gh auth login`) or an SSH key. Keep the folder after setup:
every host loads AmphionLive from it.

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git
cd AmphionLive
pnpm install
pnpm build
pnpm audio:package
pnpm test                                                                                    # all tests pass
ls -l harness/audio-io/npm/$(node -p "process.platform+'-'+process.arch")/bin/amphionlive-voice   # the sidecar exists
```

`pnpm audio:package` compiles the sidecar (`cargo build --release --locked`; the first build
takes a few minutes), copies it into `harness/audio-io/npm/<platform>-<arch>/bin/`, and
ends with `Staged @amphionteam/amphionlive-voice-<platform>-<arch> from …`. For DSH alone,
`pnpm dsh:install` does the same three steps with a frozen lockfile and builds only
`@amphionlive/host-dsh` and the shared packages it depends on.

## 6. Check your audio (optional, no account needed)

Run the audio check on the sidecar step 5 built. Without a path, `pnpm audio:doctor` first
builds a debug sidecar with Cargo (`AMPHIONLIVE_AUDIO_BINARY` names a binary instead).

```bash
pnpm audio:doctor harness/audio-io/npm/$(node -p "process.platform+'-'+process.arch")/bin/amphionlive-voice
```

It lists your microphones and speakers and prints a local address. Check: open it and run
the browser check as in [install.md, step 5](install.md#5-check-your-audio-optional).

## 7. Add AmphionLive to your host

Run these from the AmphionLive folder. Each host then runs AmphionLive from the checkout, so a
rebuild needs no reinstall ([Update](#update)). In Pi or Claude Code, `/live status` prints
`AmphionLive · Codex voice (gpt-live-1-codex) · ChatGPT login · no frontend configured`.

### Pi

```bash
pi install ./harness/hosts/pi
pi list   # lists the path of harness/hosts/pi in your checkout
```

### Claude Code

The plugin folder is also a one-plugin marketplace, `amphionlive`. Install the plugin from it
once; every Claude Code you start with plain `claude` then loads AmphionLive. Claude Code reads a
plugin installed from a folder marketplace from that folder, and the plugin runs AmphionLive's
host from `harness/hosts/claude-code/dist/src/host.js`, so a rebuild needs no reinstall.

```bash
ls harness/hosts/claude-code/plugin/.claude-plugin/plugin.json harness/hosts/claude-code/dist/src/host.js   # both exist
claude plugin marketplace add "$PWD/harness/hosts/claude-code/plugin"
claude plugin install amphionlive@amphionlive
claude plugin list   # lists amphionlive@amphionlive, read from your checkout, enabled
```

Do not also pass `--plugin-dir` with the same folder: that loads AmphionLive twice.

### Codex CLI

After registering the plugin, run `amphionlive-codex doctor --test` in your project terminal.
It checks the hooks, skill and tools, then verifies a real Codex reply with its own AmphionLive session context.
It prints the next command if a manual step remains. [First call and hook menu](hosts/codex-cli.md#start-a-voice-session)

Put the plugin's commands on your `PATH`, then register the plugin with Codex CLI.
`amphionlive-codex install` runs `codex plugin marketplace add` with the plugin folder, then
`codex plugin add amphionlive-codex@amphionlive`; Codex CLI copies the plugin into its own cache,
under `$CODEX_HOME/plugins/cache/amphionlive/`.

```bash
pnpm add --global ./harness/hosts/codex-cli   # the pinned pnpm 11; run `pnpm setup` first if pnpm asks for PNPM_HOME
# pnpm 10 and older: pnpm --dir harness/hosts/codex-cli link --global
amphionlive-codex install
which amphionlive-codex-host amphionlive-codex-hook     # both resolve
codex plugin list                                 # lists amphionlive-codex@amphionlive as installed, enabled
```

If the check lists hooks to review, open `/hooks` inside Codex, select each listed event,
and review the row whose source is `Plugin - amphionlive-codex@amphionlive`. It may be named
**Unnamed hook**. After trusting and enabling the reviewed hooks, start or resume Codex.
Inside Codex, type `$live status` and review the tool permission if prompted. Then type
`$live` to call and `$live` again to hang up. Ctrl+C during the voice turn also hangs up.

### DSH

Add the checkout with DSH's own plugin command, as in [install.md, DSH](install.md#dsh),
but as a `link:` to `harness/hosts/dsh`; `./scripts/install.sh --host dsh` runs the same
command. DSH can stay open. Without DSH's command, quit DSH and merge the two profile
manifest entries as in install.md, with
`"amphionlive-dsh": "link:/absolute/path/to/AmphionLive/harness/hosts/dsh"` as the dependency,
then run `pnpm --dir "$HOME/.dsh/profiles/desktop" install`. Do not install the separate
`dsh-pet` plugin: AmphionLive ships its own pet assets.

```bash
DSH="/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"   # macOS; or a dsh on your PATH
"$DSH" plugin --profile desktop add "amphionlive-dsh@link:$PWD/harness/hosts/dsh"   # in the AmphionLive folder
PROFILE="$HOME/.dsh/profiles/desktop"   # or your profile's folder
pnpm --dir "$PROFILE" list amphionlive-dsh --depth 0   # shows a link: to your AmphionLive folder
```

The first time the pet starts, AmphionLive downloads Electron's runtime (the version pinned in
`harness/hosts/dsh/package.json`, over 100 MB), so the pet is slower to appear that once.
To download it ahead, for example before going offline, run
`pnpm --filter @amphionlive/host-dsh exec install-electron` in the AmphionLive folder. Check: after
quitting DSH fully, reopening it and opening a conversation, DSH's Plugins page lists
AmphionLive with the pet's face as its icon, the message box shows AmphionLive's microphone
button and `/live` is a command.

## 8. First voice session

Only you can start the first voice session; a coding agent doing the setup stops here. For
Pi, Claude Code and DSH, follow [install.md, step 6](install.md#6-first-voice-session).

### Codex CLI

After trusting the hooks, start or resume Codex CLI in your project. Turn off its built-in voice mode if active. At the Codex prompt type `$live` or `$live start`: Codex CLI calls AmphionLive's `live`
tool and voice starts. Say "What files are in this folder?" The coding agent works in the
same conversation while you hear short answers. On macOS, allow microphone access for your terminal if prompted. Type `$live` again or `$live stop` to hang up. **Ctrl+C** also hangs up when it interrupts the voice turn. You can also
invoke `$live` (or pick `live` in `/skills`) and ask in plain words, such as "start voice"
or "turn on push-to-talk".

## Update

Build output is not tracked by git, so rebuild after every pull or branch switch, or a host
keeps loading the old build:

```bash
cd AmphionLive
git pull
pnpm install
pnpm build
pnpm audio:package
git log -1 --oneline   # the commit you pulled
```

Then restart your host: Pi and Claude Code fully, a new session for Codex CLI, and quit DSH
fully and reopen it. For Codex CLI, also run `amphionlive-codex install` again so Codex CLI
copies the current plugin files. Check: after the restart, `/live status` (Codex CLI:
`$live status`) still prints its `AmphionLive ·` line in Pi, Claude Code and Codex CLI.

## Switch between a source install and the published packages

Load only one copy of AmphionLive into a host: remove one route before adding the other.
Settings, recordings and exports are shared by both routes and stay where they are.

| Host | From the published package to source | From source to the published package |
| --- | --- | --- |
| Pi | `pi remove npm:@amphionteam/amphionlive-pi`, then step 7 | `pi remove ./harness/hosts/pi`, then [install.md, step 4](install.md#4-add-amphionlive-to-your-host) |
| Claude Code | stop passing `--plugin-dir` (or unset `CLAUDE_CODE_PLUGIN_DIRS`), then step 7 | `claude plugin uninstall amphionlive@amphionlive`, then [install.md, step 4](install.md#claude-code) |
| Codex CLI | `amphionlive-codex uninstall` and `npm uninstall -g @amphionteam/amphionlive-codex`, then step 7 | `amphionlive-codex uninstall` and `pnpm remove --global @amphionlive/host-codex-cli`, then [install.md, step 4](install.md#codex-cli) |
| DSH | `"$DSH" plugin --profile desktop add "amphionlive-dsh@link:/absolute/path/to/AmphionLive/harness/hosts/dsh"`, then restart DSH | `"$DSH" plugin --profile desktop add "amphionlive-dsh@npm:@amphionteam/amphionlive-dsh@^0.2.3"`, then restart DSH ([install.md](install.md#dsh)) |

Before switching to a published 0.1.0, remove `draft` and `switches.draft` from
`~/.config/amphionlive/config.json`, or 0.1.0 stops voice
([What 0.1.0 does not have](install.md#what-010-does-not-have) has the messages).

Check: `pi list`, or `claude plugin list` together with the `--plugin-dir` or
`CLAUDE_CODE_PLUGIN_DIRS` you start Claude Code with, shows only the route you want. For DSH, only one of these lists anything:
`pnpm --dir "$PROFILE" list amphionlive-dsh --depth 0` (the `link:` of a source install) or
`pnpm --dir "$PROFILE" list @amphionteam/amphionlive-dsh --depth 0` (the published package).

## Uninstall

| Host | Remove |
| --- | --- |
| Pi | `pi remove ./harness/hosts/pi`, from the AmphionLive folder |
| Claude Code | `claude plugin uninstall amphionlive@amphionlive`, then `claude plugin marketplace remove amphionlive` |
| Codex CLI | `amphionlive-codex uninstall`, then `codex plugin marketplace remove amphionlive` and `pnpm remove --global @amphionlive/host-codex-cli` |
| DSH | `"$DSH" plugin --profile desktop remove amphionlive-dsh`, which also takes it out of `dsh.profile.bundles`, then restart DSH |

`amphionlive-codex uninstall` runs `codex plugin remove amphionlive-codex@amphionlive`, which removes
the plugin and its cached copy but leaves the `amphionlive` marketplace registered; the second
command removes that. If `~/.local/bin/amphionlive` links to this checkout, remove that link
before deleting the AmphionLive folder.

```bash
pi list                     # Pi: no longer lists harness/hosts/pi
codex plugin list           # Codex CLI: no longer lists amphionlive-codex@amphionlive
which amphionlive-codex        # Codex CLI: prints nothing
```

### Data AmphionLive leaves behind

Uninstalling removes code, not what AmphionLive wrote: delete what you no longer want from
[Where AmphionLive stores data](../reference/configuration.md#where-amphionlive-stores-data), for
both routes. Codex CLI's hook context files (`~/.codex/amphionlive/plugin/context/`) hold each
session's full `SessionStart` input, are never cleaned up, and are safe to delete while
Codex CLI is not running. Remove the Codex CLI login, `$CODEX_HOME/auth.json`, only to sign
out of Codex CLI too: it belongs to the Codex CLI, and AmphionLive only renews it.

```bash
ls -d ~/.config/amphionlive ~/.pi/agent/amphionlive-* ~/.claude/amphionlive ~/.codex/amphionlive ~/.dsh/amphionlive-* 2>/dev/null   # prints only what you kept
```

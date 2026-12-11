# Install the published packages

Install the published AmphionLive 0.2.3 into Pi, Claude Code, Codex CLI or DSH, with nothing
to build, and start a first voice session.

The packages, all at version 0.2.3, are private: they install for people with access to the
AmphionLive repository. Each loads into the host you already have and does not include or
replace it. Changes on `main` after 0.2.3 need a [source install](from-source.md),
which `./scripts/install.sh` runs for you ([Install with the script](from-source.md#install-with-the-script));
failed checks are in [troubleshooting.md](troubleshooting.md). Where npm, GitHub or Hugging Face
is slow or blocked, [mirrors.md](mirrors.md) lists mirrors and what each one can and cannot
replace: the private `@amphionteam` packages always come from GitHub Packages.

The new config paths and environment variable names are available in source installs
of this revision. For the published packages, follow the
[configuration reference for v0.2.3](https://github.com/AmphionTeam/AmphionLive/blob/v0.2.3/docs/reference/configuration.md).

| Host | Package | How it loads |
| --- | --- | --- |
| [Pi](hosts/pi.md) | `@amphionteam/amphionlive-pi` | `pi install` |
| [Claude Code](hosts/claude-code.md) | `@amphionteam/amphionlive-claude` | `claude --plugin-dir` |
| [Codex CLI](hosts/codex-cli.md) | `@amphionteam/amphionlive-codex` | `amphionlive-codex install` (Codex CLI's plugin commands) |
| [DSH](hosts/dsh.md) (DeepSeek Harness desktop 0.2.0-rc.2 or newer) | `@amphionteam/amphionlive-dsh` | a dependency in the DSH profile |

## What 0.1.0 does not have

The rest of the docs describe `main`. 0.2.3 and a source install have these; an install
still on 0.1.0 does not, until you [update it](#update-and-uninstall):

- Codex CLI support: `@amphionteam/amphionlive-codex` is published from 0.2.2.
- Draft mode (`/live draft`) in Pi and Claude Code, and saved memories (`memories.json`)
  for a voice frontend with a memory tool.
- The shared `/live` controller: Pi and Claude Code each carry their own copy, Claude Code
  starts AmphionLive's host process with every session instead of on the first `/live`, and a
  host that fails to start says only "the voice host is not running".
- Spoken stop phrases ("Cancel that. Stop.", `算了，别做了`) that reliably stop the task with
  the ChatGPT voice login.
- Full failure reasons: 0.1.0 cuts them at 120 characters, so a fix at the end can be lost.
  Claude Code shows long notices as a narrow toast instead of a chat line.
- The right sign-in hint: Claude Code's "login is required" suggests a plain `codex login`,
  which can keep the login in the OS keyring, where AmphionLive cannot read it; sign in as in
  [step 3](#3-sign-in-for-voice) instead.
- `/live notify off` leaves push-to-talk on even when `/live notify on` turned it on.
- A bare `/live text` is an unknown action instead of reporting the state; `/live stop`
  says nothing while voice is off; `/live devices` does nothing while voice is on instead
  of saying to stop voice first; the device list does not mark PulseAudio monitor sources.
- DSH does not download the desktop pet's Electron runtime ([step 4](#dsh) has the
  command). An invalid push-to-talk key stops the DSH plugin from loading. Use an uppercase
  `F1` to `F12`.
- A user config holding `draft` or `switches.draft` (written by a source install) stops
  voice with `Unknown AmphionLive configuration field: draft` or
  `Unknown configuration field: switches.draft`; remove those keys.

## 1. Let npm read the scope

Create a classic GitHub personal access token with the `read:packages` scope (**Settings**,
**Developer settings**, **Personal access tokens**, **Tokens (classic)**) and add it to
`~/.npmrc`, which Pi, npm and pnpm read. Keep it out of shell history and repositories.

```ini
@amphionteam:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=<your token>
```

Check: `npm view @amphionteam/amphionlive-pi version` prints `0.2.3`, not `E401` or `E404`
([what those mean](troubleshooting.md#install)).

## 2. Check the requirements

| Need | Detail |
| --- | --- |
| Node.js 22.19 or newer | the Pi and DSH packages declare it, and Claude Code's needs it through its `undici` dependency; Claude Code runs AmphionLive's host on the `node` on its `PATH` |
| pnpm | DSH only: it installs the package into the DSH profile |
| Linux x64 | glibc 2.31 or newer (Ubuntu 20.04, Debian 11, Fedora 32 and later), the ALSA library (`libasound2`, present on desktop systems), a PulseAudio or PipeWire sound server; WSL 2 works through WSLg; no build tools or headers |
| or macOS on Apple silicon | an arm64 Node.js; when voice first starts, allow microphone access for the terminal that runs Pi or Claude Code, or for DSH |
| Sidecar | installed by npm as an optional dependency of the host package: `@amphionteam/amphionlive-voice-linux-x64` or `@amphionteam/amphionlive-voice-darwin-arm64`, and `@amphionteam/amphionlive-voice-win32-x64` for DSH on Windows; no other platform has one (not Linux arm64 or Intel Macs, and Pi, Claude Code and Codex CLI need WSL 2 on Windows) |

```bash
node --version                                    # v22.19.0 or newer
node -p "process.platform + '-' + process.arch"   # linux-x64 or darwin-arm64
ldd --version | head -n 1                         # Linux: glibc 2.31 or newer
ldconfig -p | grep libasound.so.2                 # Linux: lists the ALSA library
pactl info | grep "Server Name"                   # Linux: names the PulseAudio or PipeWire server
```

If `pactl info` (from `pulseaudio-utils`) fails, see
[No sound server](troubleshooting.md#no-sound-server).

### Configure your coding agent

Your voice model handles the conversation. When you ask it to do work in your project,
your coding agent runs the task with its selected model. If the agent already answers a typed
question, reuse that setup. Otherwise follow the steps for your host.

| Host | Where to configure the backend model and account |
| --- | --- |
| Claude Code | Start `claude` and sign in with a Claude plan that includes Claude Code, or configure `ANTHROPIC_API_KEY` for API billing. Use `/model` to pick a model. [Claude Code authentication](https://code.claude.com/docs/en/authentication) |
| Codex CLI | Run `codex login` for a ChatGPT plan with Codex access. For API billing, pass your OpenAI key to `codex login --with-api-key` on standard input. Check with `codex login status` and choose a model with `/model` inside Codex. [Codex authentication](https://developers.openai.com/codex/auth/) |
| Pi | In Pi, use `/login` to sign in with a supported subscription or enter your provider's API key, then choose that provider's model with `/model`. [Pi quick start](https://docs.pi.dev/latest/quickstart) |
| DSH | Open **Settings → Models** in DSH. For DeepSeek, save your DeepSeek API key and select a model in the conversation. If another provider is already configured, you can select its model there. [DSH model settings](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md) |

Delegated tasks count toward the plan or API account configured in the host. For example,
with a self-hosted AmphionLive voice model and Claude Code signed in through your subscription,
speech runs on your hardware and coding tasks use your Claude plan. Browser-only voice Q&A
needs just the voice model.

## 3. Sign in for voice

The default voice frontend is the ChatGPT voice login: the voice model `gpt-live-1-codex`,
signed in with the ChatGPT account you use for Codex, whose usage voice sessions count
toward. The coding agent keeps its host's model. To use another voice model, such as one
reached with an OpenAI Realtime API key, [configure a frontend](../user-guide/voice-frontends.md)
and skip this step. If Codex CLI already uses an API key for coding, choosing a self-hosted
AmphionLive or API-key voice frontend lets you keep that Codex login.

### Sign in from Pi

Start `pi`, run `/login openai-codex`, and sign in with your ChatGPT account. AmphionLive tries
Pi's `/login openai` first (only when its token carries a ChatGPT account id), then
`/login openai-codex`, then the Codex CLI login file below.

Check: `pi auth check --provider openai-codex` prints `ready` (Pi versions without `pi auth`
show the result of `/login` in Pi itself).

### Sign in for Claude Code, Codex CLI and DSH

These hosts read the Codex CLI's ChatGPT login from `auth.json` in `CODEX_HOME` (by default
`~/.codex`), not a Claude or DeepSeek login, an OpenAI API key, or a Codex CLI login made
with an API key or kept in the OS keyring. Sign in with file-backed storage for this one
command; your Codex CLI configuration is not changed:

```bash
npm install -g @openai/codex                     # if you do not have the Codex CLI
codex -c 'cli_auth_credentials_store="file"' login
test -s "${CODEX_HOME:-$HOME/.codex}/auth.json" && echo "login file present"   # prints: login file present
codex login status                                                            # prints: Logged in using ChatGPT
```

Never print, copy or commit the contents of `auth.json`. When voice starts, AmphionLive renews
an access token that has expired or expires within 5 minutes, using the stored refresh
token, and writes it back to the same file, so the Codex CLI keeps working. Sign in again
only when voice says the login could not be renewed. A custom `CODEX_HOME` must be visible
to the host too: an app started from Finder or a launcher does not inherit your terminal's
variables. A browser sign-in that cannot reach its local callback port is under
[Sign-in](troubleshooting.md#sign-in).

## 4. Add AmphionLive to your host

From a checkout of this repository, the browser client's Local setup page can do this step
for Pi, Claude Code and DSH with one click (Codex CLI from the checkout), check for
updates, and set the voice model for all hosts at once: run `node harness/hosts/web/serve.mjs`
([Local setup](hosts/web.md#set-up-every-host-with-local-setup)).

Follow only your host's part. Then, in Pi or a Claude Code session with AmphionLive
loaded, `/live status` (Codex CLI: `$live status`) prints
`AmphionLive · Codex voice (gpt-live-1-codex) · ChatGPT login · no frontend configured`
without opening the microphone.

### Pi

```bash
pi install npm:@amphionteam/amphionlive-pi
pi list   # lists npm:@amphionteam/amphionlive-pi
```

### Claude Code

The package root is a Claude Code plugin folder, with AmphionLive's host in its `dist/`:

```bash
npm install -g @amphionteam/amphionlive-claude
ls "$(npm root -g)/@amphionteam/amphionlive-claude/.claude-plugin/plugin.json"   # the file exists
claude --plugin-dir "$(npm root -g)/@amphionteam/amphionlive-claude"
```

`--plugin-dir` loads the plugin for that session only. To load it in every Claude Code you
start as `claude`, set `CLAUDE_CODE_PLUGIN_DIRS` to the same folder in your shell profile;
Claude Code reads it at startup along with `--plugin-dir`.

```bash
export CLAUDE_CODE_PLUGIN_DIRS="$(npm root -g)/@amphionteam/amphionlive-claude"
```

### Codex CLI

The package holds the Codex CLI plugin and its three commands. `amphionlive-codex install`
registers the package folder as the `amphionlive` marketplace with `codex plugin marketplace add`,
then runs `codex plugin add amphionlive-codex@amphionlive`; Codex CLI copies the plugin into its
own cache, under `$CODEX_HOME/plugins/cache/amphionlive/`. It needs a Codex CLI with
`codex plugin` and lifecycle hooks (CI runs 0.166.0).

```bash
npm install -g @amphionteam/amphionlive-codex
amphionlive-codex install                          # prints "AmphionLive installed. …"
which amphionlive-codex-host amphionlive-codex-hook   # both resolve
codex plugin list                               # lists amphionlive-codex@amphionlive as installed, enabled
```

Then start Codex CLI, open `/hooks`, and review and enable AmphionLive's seven hooks; if
`/hooks` lists none, run `amphionlive-codex install` again. Turn off Codex CLI's built-in voice
mode: both want the microphone ([Codex CLI page](hosts/codex-cli.md#start-a-voice-session)).

### DSH

Launch DSH once so it creates its profile. Then add the package with DSH's own plugin
command, which installs a plugin the way DSH's Plugins page does: it checks the DSH
version, runs DSH's bundled pnpm and turns the plugin on. DSH can stay open. On macOS the
command is inside the app; a `dsh` that DSH put on your `PATH` works the same:

```bash
DSH="/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"
"$DSH" plugin --profile desktop add "amphionlive-dsh@npm:@amphionteam/amphionlive-dsh@^0.2.3"
```

Keep the name `amphionlive-dsh`: the profile loads the bundle by that name. Then quit DSH
fully and reopen it; its Plugins page lists AmphionLive.

Without DSH's command (Linux, or a profile outside `~/.dsh/profiles`), quit DSH and merge
two entries into the profile manifest, `~/.dsh/profiles/desktop/package.json` for the
default desktop profile. Keep every existing dependency, bundle and setting, and add
`amphionlive-dsh` to the existing `bundles` list once (the two bundles shown stand for yours):

```json
{
  "dependencies": {"amphionlive-dsh": "npm:@amphionteam/amphionlive-dsh@^0.2.3"},
  "dsh": {"profile": {"bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "amphionlive-dsh"]}}
}
```

Both are needed: the dependency installs the package under the name `amphionlive-dsh`, and the
bundle entry loads that name. Then run `pnpm --dir "$HOME/.dsh/profiles/desktop" install`.
Either way, do not edit `cordis.yml`, `cordis.patch.yml` or the DSH app itself. Check (pnpm
lists the package under its own name, not the alias):

```bash
PROFILE="$HOME/.dsh/profiles/desktop"   # or your profile's folder
pnpm --dir "$PROFILE" list @amphionteam/amphionlive-dsh --depth 0   # lists @amphionteam/amphionlive-dsh 0.2.3
```

The desktop pet runs on Electron. From 0.2.2, the pet's first start downloads Electron's
runtime, for up to 10 minutes; 0.1.0 never downloads it. To fetch it ahead, or on 0.1.0,
run Electron's own installer, resolved through the installed package:

```bash
ELECTRON_INSTALLER=$(node -p 'const {createRequire} = require("node:module"); createRequire(createRequire(process.argv[1] + "/").resolve("amphionlive-dsh/package.json")).resolve("electron/install.js")' "$PROFILE")
node "$ELECTRON_INSTALLER"
test -s "$(dirname "$ELECTRON_INSTALLER")/path.txt" && echo "Electron runtime present"   # prints: Electron runtime present
```

## 5. Check your audio (optional)

The script `scripts/audio-engine-doctor.mjs` checks audio with only Node.js and the
installed sidecar, no account or checkout. Download it (or use **Download raw file** on
GitHub), find the sidecar (Pi's packages are under `~/.pi/agent/npm`, Claude Code's and
Codex CLI's under `npm root -g`, DSH's in the profile), and run the script with one of the printed paths:

```bash
gh api repos/AmphionTeam/AmphionLive/contents/scripts/audio-engine-doctor.mjs \
  -H 'Accept: application/vnd.github.raw' > audio-engine-doctor.mjs
find ~/.pi/agent/npm "$(npm root -g)" ~/.dsh/profiles -path '*amphionlive-voice-*/bin/amphionlive-voice' 2>/dev/null
node audio-engine-doctor.mjs <path printed above>
```

It lists your devices (`Input devices:`, `Output devices:`) and serves
`http://127.0.0.1:<port>`, a page that loops a test tone and your microphone through the
sidecar. Open it (on WSL, a Windows browser works), lower the volume, and click
**Start diagnostic**. Check: the three live checks turn green, the terminal prints
`Browser check passed:` lines, and the microphone meters move when you speak. **Ctrl+C**
stops it.

## 6. First voice session

Use headphones; with speakers, see [Audio and echo](troubleshooting.md#audio-and-echo) if
AmphionLive interrupts itself.

| Host | Start | Check | Stop |
| --- | --- | --- | --- |
| Pi | `pi` in any project; `/live devices`; `/live` or **Ctrl+Shift+L** | status line: `● AmphionLive` with a level meter | `/live` or **Ctrl+C** |
| Claude Code | started with AmphionLive loaded as in step 4; `/live devices`; `/live` | line above the prompt: `● AmphionLive listening` | `/live`, or **Ctrl+C** when interrupting a turn |
| Codex CLI | a new session after trusting the hooks; `$live devices`; `$live` or `$live start` | Codex CLI calls the `live` tool, then `listen` | `$live` again, `$live stop`, or **Ctrl+C** during the voice turn |
| DSH | open a conversation; click the desktop pet; allow microphone access if asked | replies in a speech bubble above the pet | **Ctrl+C** in the active conversation or voice window, or `/live stop` |

`/live devices` picks your microphone and speaker; Pi keeps the choice until it restarts.
In DSH, opening a conversation brings up the pet and a microphone button in the message box.
Then say "What files are in this folder?" You hear a short answer while the coding agent
does the work on screen. DSH's pet right-click menu and voice window are in Chinese; the
[DSH page](hosts/dsh.md) explains them.

## Update and uninstall

Version 0.2.2 uses the AmphionLive package and plugin names. If you installed an
earlier release, remove its plugin registration in your host before installing the
AmphionLive package in step 4. For Codex CLI, review the new plugin’s hooks when
prompted. Your settings and recordings use the same storage locations.

| Host | Update, then restart | Uninstall |
| --- | --- | --- |
| Pi | `pi update npm:@amphionteam/amphionlive-pi` (a plain `pi update` updates Pi itself); restart Pi | `pi remove npm:@amphionteam/amphionlive-pi` |
| Claude Code | `npm update -g @amphionteam/amphionlive-claude`; restart Claude Code | `npm uninstall -g @amphionteam/amphionlive-claude`, and stop passing `--plugin-dir` (or unset `CLAUDE_CODE_PLUGIN_DIRS`) |
| Codex CLI | `npm update -g @amphionteam/amphionlive-codex`, then `amphionlive-codex install` so Codex CLI copies the new plugin files; start a new session | `amphionlive-codex uninstall`, then `codex plugin marketplace remove amphionlive` and `npm uninstall -g @amphionteam/amphionlive-codex` |
| DSH | `"$DSH" plugin --profile desktop add "amphionlive-dsh@npm:@amphionteam/amphionlive-dsh@^$(npm view @amphionteam/amphionlive-dsh version)"` (`$DSH` as in [DSH](#dsh); an update inside `^0.2.3` would not reach a new minor version), then quit DSH fully and reopen it | `"$DSH" plugin --profile desktop remove amphionlive-dsh`, which also takes it out of `dsh.profile.bundles`, then restart DSH |

`npm view @amphionteam/amphionlive-pi version` prints the newest published version; a DSH
profile on `^0.1.0` needs the `add` above to reach 0.2.3. After an uninstall,
`pi list` no longer lists amphionlive-pi, `npm ls -g --depth 0` no longer lists
`@amphionteam/amphionlive-claude` or `@amphionteam/amphionlive-codex`, and `codex plugin list`
no longer lists `amphionlive-codex@amphionlive`. Settings, recordings, exports and logs stay;
[Where AmphionLive stores data](../reference/configuration.md#where-amphionlive-stores-data) lists
every folder per host. Remove the two `~/.npmrc` lines when no other package needs them.

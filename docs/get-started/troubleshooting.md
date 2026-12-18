# Troubleshooting

Find the message you see and its fix, grouped by stage and then by host, for both install
routes. For anything not listed, keep a [diagnostics log](#diagnostics) and read the lines
around the failure. How voice behaves once it runs is in [voice.md](../user-guide/voice.md).

## How a voice start goes

Every host starts voice in this order, so the failed step tells you where to look:

```text
/live start -> microphone lock -> sidecar -> remembered devices -> frontend -> connect -> devices open -> listening
```

The status shows `connecting…` (**Connecting voice…** in the DSH voice window). One try, from the
sidecar to opening the devices, may take at most 40 s; the ChatGPT voice login must also get
`session.started` within 15 s of starting the call. A failure the frontend marks transient
gets one more try, with `retrying` in the status, after 1 s, or 15 s when the call never
connected. With the ChatGPT voice login these are a network error or an HTTP 429 or 5xx
during call setup, a connection lost while starting, and no `session.started` in time. Any
other failure ends the start at once with `unavailable` and the reason, and releases the
microphone. A failed retry shows the retry's reason. The code side is in
[voice-interaction.md](../architecture/voice-interaction.md#how-a-session-starts).

## Install

| Symptom | Fix |
| --- | --- |
| `npm error code E401` | The token in `~/.npmrc` is missing, expired, or lacks `read:packages`. Create a classic token ([install.md, step 1](install.md#1-let-npm-read-the-scope)). |
| `E404` from `npm.pkg.github.com` for `amphionlive-pi`, `amphionlive-claude`, `amphionlive-codex` or `amphionlive-dsh` | Check the package name, requested version and [GitHub Packages token](install.md#1-let-npm-read-the-scope), or [build from source](from-source.md). |
| `E404` from `registry.npmjs.org` for any `@amphionteam/…` package | `~/.npmrc` lacks the `@amphionteam:registry=https://npm.pkg.github.com` line, so npm asked the public registry. |
| `Could not find the audio engine binary for <platform>-<arch>…` | Sidecar packages cover `linux-x64`, `darwin-arm64` and, for DSH, `win32-x64`. On Apple silicon, `node -p process.arch` must print `arm64`. If npm skipped optional dependencies (`--omit=optional`, or `optional=false` in `.npmrc`), install again without that. In a checkout, run `pnpm audio:package`. |
| The build stops in `alsa-sys` with `Pkg-config failed - usually this is because alsa development headers are not installed` | Install `libasound2-dev` (Debian, Ubuntu) or `alsa-lib-devel` (Fedora) ([from-source.md, step 1](from-source.md#1-system-packages)). The build already uses `/usr/bin/pkg-config`, so a Conda `pkg-config` first on `PATH` is not the cause. |
| The build stops in `opusic-sys` asking whether `cmake` is installed | Install CMake and a C toolchain ([from-source.md, step 1](from-source.md#1-system-packages)). |
| Cargo says a package `cannot be built because it requires rustc <version> or newer` | Run `rustup update`. The build uses `~/.cargo/bin/cargo` whenever it exists, even when another `cargo` comes first on `PATH`. |
| `pnpm --dir harness/hosts/codex-cli link --global` cannot find the global bin directory | Run `pnpm setup`, open a new shell, and link again. |
| The first `pnpm install` looks frozen for minutes, with no output after `Scope: all … workspace projects` | pnpm 11 verifies the lockfile against its supply-chain policies before installing, one registry request per entry, and prints nothing while it does. On a slow registry that took over three minutes for 553 entries. Wait for it, or use the npm mirror ([mirrors.md](mirrors.md#npm-and-pnpm)), or run `./scripts/install.sh --mirror cn`. |
| Warnings about the other platform's sidecar package during `pnpm install` | Expected: each sidecar package installs only on its own platform. |
| A host still behaves like before after `git pull` | Build output is not tracked by git. Run `pnpm install`, `pnpm build` and `pnpm audio:package`, then restart the host ([from-source.md, Update](from-source.md#update)). |

## Sign-in

For the default frontend, the ChatGPT voice login
([install.md, step 3](install.md#3-sign-in-for-voice)).

| Symptom | Fix |
| --- | --- |
| Pi: `ChatGPT voice login is required. /login openai works when the token includes a ChatGPT account id; otherwise run /login openai-codex.` | Run `/login openai-codex` in Pi and sign in with your ChatGPT account; `pi auth check --provider openai-codex` then prints `ready`. |
| Claude Code or Codex CLI: `ChatGPT voice login is required: run codex -c 'cli_auth_credentials_store="file"' login (AmphionLive reads … not the keyring), or configure another voice frontend with …` | No usable login in `auth.json` under `CODEX_HOME` (by default `~/.codex`); run the command it names. A keyring login, an API-key login or an OpenAI API key does not count. |
| DSH: `ChatGPT voice login is required for the default GPT Live (Codex) voice model. …` (or `zsh: command not found: codex`) | Either click **Configure voice model…** in the pet dialog (or open **DSH Settings → AmphionLive**, the pet's **Voice model** menu, or `/live model`) to switch to hosted AmphionLive-1.0, Qwen, OpenAI Realtime or local AmphionLive-1.0; or, to use the default ChatGPT voice login, install Codex CLI first if `codex` is not installed (`npm install -g @openai/codex`) and then run `codex -c 'cli_auth_credentials_store="file"' login --device-auth`. |
| Claude Code 0.1.0: ``ChatGPT voice login is required: run `codex login` (the Codex CLI), …`` | A plain `codex login` can keep the login in the OS keyring, which AmphionLive does not read. Run `codex -c 'cli_auth_credentials_store="file"' login` instead. |
| `ChatGPT voice login expired and could not be renewed (<reason>). Sign in again: …` | The stored refresh token was refused, for example because another program used it first: each refresh token works once. Run the sign-in command it names. |
| `ChatGPT voice login expired and could not be renewed (another process is renewing the sign-in) …` | Another AmphionLive process held the renewal lock, `auth.json.livecode.lock`, for 15 s. Start voice again; a lock older than 60 s is treated as left over and removed. |
| `Failed to initiate call: HTTP 401` or `HTTP 403` | The voice service refused the login. Sign in again. |
| The login works in a terminal but not in DSH | DSH reads `CODEX_HOME` from its own environment, which an app started from Finder or a launcher does not inherit from your terminal. Keep the default `~/.codex` or make the variable visible to DSH. |
| The browser sign-in cannot reach its local callback port | Add `--device-auth` to the sign-in command and enter the code it shows. On WSL with mirrored networking, Windows may hold the port. |

## Starting voice

| Symptom | Fix |
| --- | --- |
| The status shows `connecting…` with `retrying` | The first try failed for a reason worth retrying, and AmphionLive tries once more by itself. Wait. |
| `voice did not start within 40 s` | One try took longer than 40 s, usually because the voice service or a configured frontend's server did not answer. Check the network (and that server), then start again. |
| `Realtime session did not start` | On the retry too, the ChatGPT voice service did not confirm the session (`session.started`) within 15 s of call setup starting. Check the network and start again. |
| `WebRTC connection not established; wait 15-20 s, then run /live start again (transport: <state>)` | The call was set up but its audio never connected, and AmphionLive already waited 15 s and retried. Such a call lingers on the server and blocks a new one, so wait 15 to 20 s before starting again (Codex CLI: `$live start`); quick restarts keep hitting it. If it keeps happening, the network blocks the direct audio connection: proxy variables carry only the call setup, not the audio. |
| `Could not reach the Codex realtime API (<code>)` | The call setup request failed on the network, for example `ENOTFOUND` or `ECONNREFUSED`. Check the connection. For a proxy, set `HTTPS_PROXY` (and `NO_PROXY` for exceptions) in the host's environment; `ALL_PROXY` is used only with Pi's own `/login`. |
| `Failed to initiate call: HTTP 429` or `HTTP 5xx`, after the retry | The voice service is busy or failing. Start again later. |
| `microphone is held by another AmphionLive session` | Another voice session in the same host process holds the microphone. Stop it, and check that the host loads AmphionLive once (for example, `pi list` lists one AmphionLive package). |
| `the voice service ended the session: <reason> (usage limit: <status>)`, after `Disconnected:` | The ChatGPT voice service closed the session. A usage-limit status means the account's voice usage ran out; wait, or configure another frontend. |
| The status shows `ended` with `Disconnected` or `Disconnected: <reason>` | The connection dropped during the session. Start voice again. |
| `AmphionLive could not connect to say: <message>` | Voice could not connect for an [agent notice](../user-guide/switches.md#agent-notices), so the message is shown as text; the rows above explain why. |
| `AmphionLive <action> failed: <reason>` | A `/live` action failed for that reason. If it does not explain it, keep a [diagnostics log](#keep-a-diagnostics-log) and run the action again. |

## Audio and echo

| Symptom | Fix |
| --- | --- |
| No microphone or speaker in `/live devices`, or the audio check prints `Audio devices unavailable (inputs: …, outputs: …)` | See [No sound server](#no-sound-server). |
| macOS: voice runs but hears nothing | Allow microphone access for the terminal that runs the host, or for DSH, in **System Settings**, **Privacy & Security**, **Microphone**. |
| `The selected microphone is no longer available; using the system default microphone.` (or speaker) | The device picked with `/live devices` is gone, so the system default is used. Pick another while voice is off. |
| `AmphionLive: audio device lost, reconnecting...` | A device failed mid-session, for example unplugged headphones. AmphionLive reopens the devices up to 3 times, 500 ms apart; without devices picked in `/live devices`, voice moves to the new system default. |
| The session ends with `Audio unavailable` | Reopening failed 3 times, or the session was being recorded (a recorded session ends instead of reopening). Run the [audio check](install.md#5-check-your-audio-optional) and start again. |
| `Audio engine exited with code 1` as voice starts | The sidecar stopped at startup, for example on an invalid `AMPHIONLIVE_AEC_DELAY_MS`. The hosts do not show its messages; run the audio check with the same environment to see them. |
| The voice model hears what the computer plays | The microphone is a PulseAudio monitor source, marked "(what a speaker plays, not a microphone)" in the device list. Pick a real microphone with `/live devices`. |
| The voice ignores you | The status shows `mic muted` (run `/live unmute`) or a talk hint such as `hold F8 to talk` or `/live talk to talk`: push-to-talk is on ([switches.md](../user-guide/switches.md#push-to-talk)). |
| AmphionLive interrupts itself or answers its own voice on speakers | Use headphones, or [calibrate the echo delay](#calibrate-the-echo-delay). |

### No sound server

**Symptom.** `pactl info` fails, `/live devices` lists no microphone or speaker, or the audio
check prints `Audio devices unavailable (inputs: …, outputs: …)`.

**Check.** On Linux, `pactl info | grep "Server Name"` names no server (`pactl` comes with
`pulseaudio-utils`). On WSL, `/mnt/wslg/PulseServer` does not exist.

**Fix.** On desktop Linux, start PulseAudio or `pipewire-pulse`. On WSL, run `wsl --update`
in Windows and restart WSL. A missing `/dev/snd` on WSL is expected.

### Calibrate the echo delay

**Symptom.** On speakers, AmphionLive still hears itself although the sidecar measures the echo
delay, starting from 50 ms ([audio-engine.md](../architecture/audio-engine.md#echo-cancellation)).

**Check.** Run the audio check ([install.md, step 5](install.md#5-check-your-audio-optional)
or [from-source.md, step 6](from-source.md#6-check-your-audio-optional-no-account-needed))
on those speakers and click **Start diagnostic**. Each move of 25 ms or more prints a line
such as `[amphionlive:audio] echo delay now 300 ms (playout queue …, output …, input …, capture …)`;
none means it stayed near 50 ms.

**Fix.** Start the host with that value as a fixed `AMPHIONLIVE_AEC_DELAY_MS`: a whole number
of milliseconds from 0 to 500 (any other value stops the sidecar at startup, and voice fails
with `Audio engine exited with code 1`). Claude Code and Codex CLI take it from their shell
the same way; DSH needs it in the app's environment. Talk over the voice on speakers; if it
still cuts itself off, try 50 ms more or less.

```bash
AMPHIONLIVE_AEC_DELAY_MS=300 pi
AMPHIONLIVE_AEC_DELAY_MS=300 node audio-engine-doctor.mjs <sidecar path>   # check: no "echo delay now" lines, or the sidecar's error
AMPHIONLIVE_AEC_DELAY_MS=300 pnpm audio:doctor <sidecar path>              # the same check in a checkout
```

## Voice frontend configuration

For a [frontend](../user-guide/voice-frontends.md) other than the ChatGPT voice login. Every
key and the lookup order are in [configuration.md](../reference/configuration.md).

| Symptom | Fix |
| --- | --- |
| `/live status` prints `AmphionLive · Frontend configuration is invalid: <reason>` | Fix what the reason names; the rows below give the common ones. |
| `Cannot read AmphionLive JSON configuration: <path>` | The file is missing or not valid JSON. A file `AMPHIONLIVE_CONFIG` names must exist: AmphionLive does not fall back to another. |
| `Unknown AmphionLive configuration field: <key>` or `Unknown configuration field: <section>.<field>` | A misspelled or unsupported key; remove or correct it. 0.1.0 reports this for the `draft` section and for `switches.draft`, which `/live remember` in a source install writes; remove both. |
| `frontend.provider must be one of …` | Use one of the names listed in the message. A file from an older release can still name a provider that no longer exists, including one found in the legacy `~/.config/livecode/`. In DSH, the AmphionLive Settings section and the pet's model sheet show this reason; choose a voice model and save, or activate an invite code, to replace that `frontend` and keep the rest of the file. |
| `Realtime API key is missing. Set <VARIABLE>.` | Set that variable, or run `/live config apiKey` (Codex CLI: `$live config apiKey`), which writes it to the `.env` beside the configuration. |
| `<path>/.amphionlive.json sets baseUrl, … which decide where your API key is sent. …` | A project configuration may not choose where your key goes. Move those fields to `~/.config/amphionlive/config.json`, point `AMPHIONLIVE_CONFIG` at the file, or set `AMPHIONLIVE_TRUST_PROJECT_CONFIG=1` if you trust the project. |
| `frontend.websocketUrl must be a ws(s) URL without embedded credentials` or `frontend.baseUrl must be an HTTP(S) URL without embedded credentials` | Use a `ws://`, `wss://`, `http://` or `https://` URL with no user name or password. |
| `frontend.websocketUrl is required for the qwen-audio-realtime protocol` | Add `frontend.websocketUrl`. |
| `amphionlive-1 needs frontend.websocketUrl`, `AmphionLive-1.0 server refused the session: <reason>`, or `voice did not start within 40 s` with a local server | Start the [model server](../../model_serving/README.md#quick-start), then check `frontend.websocketUrl` and any SSH tunnel. The native server defaults to `ws://127.0.0.1:8765`. |
| No sound, or sound at the wrong speed, with a WebSocket frontend | `frontend.outputSampleRate` does not match the rate the model sends. |

## Pi

| Symptom | Fix |
| --- | --- |
| `/live` is an unknown command | AmphionLive is not loaded: `pi list` must list it. Install it ([install.md, step 4](install.md#pi) or [from-source.md, step 7](from-source.md#pi)) and restart Pi. |
| **F8** does not reach Pi, because the terminal or the desktop takes it | Start Pi with another talk key, as a Pi key id: `AMPHIONLIVE_PTT_KEY=f9 pi`. The status line names the key. |

## Claude Code

| Symptom | Fix |
| --- | --- |
| `/live` is an unknown command | AmphionLive is not loaded. From source, `claude plugin list` must list `amphionlive@amphionlive` as enabled ([from-source.md, step 7](from-source.md#claude-code)); restart Claude Code after installing it. With the published package, Claude Code must start with `--plugin-dir` or `CLAUDE_CODE_PLUGIN_DIRS` naming a folder that contains `.claude-plugin/plugin.json`. |
| `AmphionLive: the voice host is slow to start; /live waits for it.` or `AmphionLive: the voice host is still starting; try again in a moment.` | AmphionLive's host process did not announce itself within 20 s. Wait a moment and run `/live` again. |
| `AmphionLive: the voice host could not start: <reason>. Update amphionlive-claude (…) and restart Claude Code.` | The reason names the cause. The host runs on the `node` on Claude Code's `PATH` (`AMPHIONLIVE_CLAUDE_NODE` names another), which must be Node.js 22.19 or newer. In a checkout, run `pnpm build` so `harness/hosts/claude-code/dist/src/host.js` exists; with the published package, install it again. Then restart Claude Code. |
| `AmphionLive: the voice host speaks protocol <n>, this mod <m>. …` | The plugin folder and the host come from different versions. Update or rebuild both and restart Claude Code; no other host starts in that session. |
| 0.1.0: `AmphionLive: the voice host is not running.` | The host failed to start, and 0.1.0 gives no reason. Start Claude Code with `--debug-file <path>` and look for `livecode-host:` and `livecode:` lines in that file. |

## Codex CLI

| Symptom | Fix |
| --- | --- |
| `AmphionLive needs its SessionStart hook context. Review AmphionLive's hooks in /hooks, then start or resume the session. If /hooks lists none, run amphionlive-codex install again.` | Do as it says. The `SessionStart` hook records the session for AmphionLive, so a session started before you enabled the hooks has to be resumed. |
| `/hooks` lists no AmphionLive hooks | Run `amphionlive-codex install` again; `codex plugin list` must list `amphionlive-codex@amphionlive` as installed and enabled. |
| `amphionlive-codex`, `amphionlive-codex-host` or `amphionlive-codex-hook` is not found | They are not on `PATH`. Run `pnpm --dir harness/hosts/codex-cli link --global` in the checkout (after `pnpm setup` if pnpm asks), then check with `which amphionlive-codex-host amphionlive-codex-hook`. |
| `Saved draft mode requires composer access. Run the AmphionLive action "draft off" first.` | Draft mode was remembered in Pi or Claude Code, and Pi, Claude Code and Codex CLI share the remembered switches. Run `$live draft off`; this turns draft mode off for the other hosts too. |
| `this Codex client cannot open MCP setting dialogs. Name what you want instead, such as "ptt on" or "config voice marin"; devices stay the system default.` | Name the setting and value in your request instead of opening a dialog. |
| `Realtime API key is missing` although the variable is set in your shell | Codex CLI passes the MCP server only the variables in [configuration.md](../reference/configuration.md#codex-cli-passes-only-listed-variables). Keep any other key in `~/.config/amphionlive/.env` or save it with `$live config apiKey`. |
| A message says `/live start` | In Codex CLI the same action is `$live start`. |

## DSH

| Symptom | Fix |
| --- | --- |
| No AmphionLive microphone button in the message box and no `/live` | See [AmphionLive does not load in DSH](#amphionlive-does-not-load-in-dsh). |
| No desktop pet, with `Electron runtime missing and its download failed (<code>); run: node <path>/install.js` | The first-start download of Electron's runtime failed. Run the printed command with network access, then restart DSH. In a checkout, `pnpm --filter amphionlive-dsh exec install-electron` does the same. |
| 0.1.0: no desktop pet, with `Electron runtime missing; run the Electron installer first` or an error about `electron/path.txt` | 0.1.0 never downloads the runtime. Run Electron's installer as in [install.md, step 4](install.md#dsh). |
| 0.1.0: AmphionLive does not load while `AMPHIONLIVE_PTT_KEY` is set | 0.1.0 accepts only an uppercase `F1` to `F12`; fix or unset it. A source install warns `[amphionlive] AMPHIONLIVE_PTT_KEY=… is not a function key F1–F12; using F8.` and keeps **F8**. |
| `Stop AmphionLive voice before picking devices.` | Stop voice, pick the devices, then start voice again. |
| The device or voice choice is gone after a restart | DSH keeps them in memory only. Pick them again. |
| `CODEX_HOME`, `AMPHIONLIVE_LOG` or `AMPHIONLIVE_AEC_DELAY_MS` has no effect | DSH reads them from its own environment, which lacks your terminal's when DSH starts from Finder or a launcher. Make them visible to the DSH app. |

### AmphionLive does not load in DSH

**Symptom.** No AmphionLive microphone button in the message box, and no `/live`.

**Check.** DSH's Plugins page lists AmphionLive without an error. The profile manifest has
both entries (the `amphionlive-dsh` dependency and the `amphionlive-dsh` bundle), and one of these
lists it:

```bash
pnpm --dir "$PROFILE" list @amphionteam/amphionlive-dsh --depth 0   # published package
pnpm --dir "$PROFILE" list amphionlive-dsh --depth 0                   # source install
```

**Fix.** Add it again with DSH's own plugin command ([install.md, DSH](install.md#dsh)),
which says what is wrong. A DSH older than AmphionLive's `engines.dsh` floor, 0.2.0-rc.2, is
refused as `incompatible-version` and skips the bundle at startup: update DSH. From source,
the `link:` path must be absolute and the checkout built. Quit DSH fully and reopen it.

## Diagnostics

`/live status` (Codex CLI: `$live status`; DSH has none) shows the frontend the next session
uses without opening the microphone or signing in
([its lines](../user-guide/voice-frontends.md#check-which-voice-model-is-active); an invalid
one is under [Voice frontend configuration](#voice-frontend-configuration)). Session logs,
recordings and exports are in
[Where AmphionLive stores data](../reference/configuration.md#where-amphionlive-stores-data).

### Keep a diagnostics log

Set `AMPHIONLIVE_LOG` to a file path before the host starts, in the shell that starts Pi or
Claude Code (AmphionLive's host inherits it) or in the DSH app's environment. AmphionLive reads it
once, when it loads, and gives each line an ISO timestamp. Codex CLI does not use it:
diagnostics go to the session log, `sessions/<thread id>.jsonl` under
`$CODEX_HOME/amphionlive/` (or `AMPHIONLIVE_CODEX_DIR`), as `"type":"diagnostic"` entries.

```bash
AMPHIONLIVE_LOG="$HOME/amphionlive.log" pi
```

Check: after starting voice once, `tail "$HOME/amphionlive.log"` shows `[amphionlive:core]` lines,
and `[amphionlive:codex]` lines with the ChatGPT voice login. The log holds what you and the
voice model said (turn transcripts and each delegation's text), so treat it as private.
Export failures end with `Set AMPHIONLIVE_LOG to keep the details.`, or
`Details are in AMPHIONLIVE_LOG.` when it is set.

### Log tags

| Tag | Comes from | Where it shows |
| --- | --- | --- |
| `[amphionlive:core]` | the session in core: talk mode, turns, delegations, audio recovery, why the session ended | `AMPHIONLIVE_LOG`; the Codex CLI session log |
| `[amphionlive:codex]` | the ChatGPT voice frontend: `posting WebRTC offer`, `WebRTC answer applied; waiting for session.started`, `session.started received`, `WebRTC peer never connected (last transport state: …)`, `call setup failed (HTTP <status>)`, `session closed by the server…` | `AMPHIONLIVE_LOG`; the Codex CLI session log |
| no tag | the controller, such as `/live <action> failed: <reason>` | `AMPHIONLIVE_LOG`; the Codex CLI session log |
| `[amphionlive:audio]` | the sidecar: startup, echo delay, device errors | only the terminal of the audio check; the hosts do not keep the sidecar's messages |
| `[amphionlive]` | DSH warnings, such as an unusable `AMPHIONLIVE_PTT_KEY` | the console output of the DSH process |
| `amphionlive-host:` and `amphionlive:` | Claude Code: the host's error output and its start and exit | Claude Code's debug log (`claude --debug-file <path>`) |

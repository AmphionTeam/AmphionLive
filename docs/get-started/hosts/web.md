# Browser client

Talk to AmphionLive-V1 from a browser on a laptop or a phone, with nothing installed but
Node.js. The client lives in `harness/hosts/web`; it is plain HTML and JavaScript, with no
build step.

The browser client talks to the model directly. It has no coding agent of its own, so it
runs the model in Q&A mode: a voice assistant you can interrupt at any time. To hand work to
a coding agent by voice, use a terminal host ([Pi](pi.md), [Claude Code](claude-code.md),
[Codex CLI](codex-cli.md)) or [DSH](dsh.md).

## Run it

1. Start the model server on a GPU node and open the tunnel to it, as in the
   [model guide](../../../model_serving/README.md#quick-start). The server listens on
   `ws://127.0.0.1:8765` by default.
2. On the machine with the browser:

   ```bash
   amphionlive
   ```

   The [source installer](../from-source.md#install-with-the-script) puts the command in
   `~/.local/bin`. From a checkout you can also run `node harness/hosts/web/serve.mjs` at the
   repository root, with no build step.

3. Open the web link printed in your terminal (`http://localhost:8790/app/` by default), tap
   the voice dock in the bottom-right corner (or **Start conversation**) and allow the microphone.

## The page

The left sidebar (a tab bar at the bottom on a phone) has four parts; the **AmphionLive**
wordmark at the top left goes back to Chat. At the top right, **Language**, then the voice
**Front end** (AmphionLive-1.0, and whether it answers) and the **Backend** (the computer or
server agent that does delegated work, or the hosts installed on this computer); each opens
its part of Settings.

| Part | What is there |
| --- | --- |
| **Chat** | One stream holds the replies, your captions, the tools the assistant used and the backend's task cards (steps, files, output) as they arrive; the box under it (**Paste code or text while speaking**) sends pasted text without reading it aloud. The **Delegation ability** switch hands tasks to a backend; it is off until one is connected |
| **Workspace** | **Demos** (a plain call, a site, a game, a blank project), **Service calls** (a store drawn at random from the 80 in the conversation's language; **Draw another** changes it) and **My workspaces** (folders on this computer). Each shows what it is and what you can do there, and tabs for its page, its **Configuration** and its source files |
| **Settings** | **Voice front end** (model, voice, voice clone, prompt language, voice control, captions, audio; 本机配置's model server and shared voice settings when it is available) and **Backend** (connected computers, the server agent, 本机配置's host plugins, install guides). **Account** (keys, call history, memories, devices) is there only on the online service |
| **Help** | What each feature does; the voice model reads the same entries |

The voice dock sits in the bottom-right corner of every page: the crystal orb, what the call
is doing, and its mute and end buttons. With no call it is frosted grey with a microphone, and
tapping it starts a call without leaving the page, so settings can be changed by voice while
they are in sight. In a call a blue ring breathes while it listens, turns green while it hears
you, and the glass turns violet while the assistant speaks; muted, it goes grey with a red
mark. While the front end cannot be reached, suggested actions float above the dock: check
again, check the model server, change the server address, how to start one.

When a workspace has a page, or the backend builds one, the call switches to preview mode:
the conversation moves to the left and the page fills the right, with the same tabs.

**Configuration** shows the system prompt the model reads, word for word with its tools
message, and each tool with its parameters. In a call it is the copy the model server
reports (`show_prompt`); otherwise the server's last copy for the same configuration, or
the copy the page assembles from the serving prompt files (`GET /demo/prompt-template`,
held to the server's own code by `tests/fixtures/web-prompt-cases.json`).

**My workspaces** needs the page served on your own computer by `serve.mjs`, opened with the
Local setup link. **Add a local folder** takes the folder, a name, what it is, what you can do
there, and its tools, each tool and parameter filled in as fields (name, kind of value,
choices, required, meaning). The voice model calls those tools during a call, and the
folder's page in the preview answers them: it receives `{type: 'amphion.tool', id, name,
arguments}` and posts back `{type: 'amphion.tool.result', id, result}` within 4 seconds (the
Configuration tab shows the snippet). The folders are kept in `workspaces.json` beside the
LiveCode config; removing one leaves its files alone.

During a call the voice model can also use the page itself (**Settings → Voice front end →
Voice control of this page**, on by default): open a part, read or change the voice, scene,
delegation, captions or prompt language, show or hide the preview, and read a Help entry.
Changes to the voice, scene and delegation apply to the next conversation.

The page is in English or Chinese. It follows the browser's languages, falling back to
English; **Language** at the top right overrides that and is remembered in this browser. The
model's prompt follows the interface language unless Settings names another. Switching
reloads the page, so it is unavailable during a call. Product and host names (AmphionLive,
Pi, Claude Code, Codex CLI, DSH) are never translated.

Under **Workspace**, a source checkout includes **AmphionTeam GitHub**,
**机器人仓库** (Robot Yard), and **空白项目** (Blank Project). All three can be previewed
as soon as the page starts. With an AmphionLive model server, voice can browse the
GitHub demo and play Robot Yard using their built-in tools. To edit the blank project
by voice with Pi, use the [workspace demo deployment](../../../demos/README.md#running-it).

| Option | Default | |
| --- | --- | --- |
| `--port` (or `PORT`) | `8790` | Where the page is served, on `127.0.0.1` only |
| `--model` (or `AMPHIONLIVE_MODEL_URL`) | `ws://127.0.0.1:8765` | The model server's WebSocket address |
| `--open` | off | Open the Local setup (本机配置) link (below) in the default browser |

## Call history

When the account gateway offers personal records at `GET /auth/calls`, sign in with an
account and choose **Settings → Account → Call history**. The list can be filtered
by time, mode, and reported issues. Open a record to see the available transcript,
Agent steps, and timeline, or copy a link to that record. The gateway checks access
to each record. The standalone browser mode has no account call-history service.

## 本机配置: set up every host from the page

`serve.mjs` also serves a local control center, 本机配置, for the computer it runs on. It
is the one place to install LiveCode into your hosts, check the model servers and choose
the voice settings that every host uses.

After the source install, start it with `--open`. Saving settings uses the config validator
built during the install.

```bash
amphionlive --open
```

The startup output prints two links; the second one opens 本机配置 and is valid for this
launch only:

```text
AmphionLive web client: http://localhost:8790/app/  (model ws://127.0.0.1:8765/)
Local setup (this launch only, keep it private): http://localhost:8790/app/#control=<token>
```

The second line is in Chinese when `LIVECODE_LANGUAGE` or the shell's locale is Chinese.

Opened from that link, the page goes straight to **Settings → Backend**, where the host
plugins are; the model server and the shared voice settings are under **Settings → Voice
front end**, in the same tab. The page opened without the link shows how to get it instead.

| Section | What it does |
| --- | --- |
| Host plugins (各端插件) | Detects Pi, Claude Code, DSH and Codex CLI (on `PATH`, version) and whether LiveCode is installed and loaded in each, with its version. A row opens to its details: the program, where LiveCode loads from, the model its coding agent runs on and where that is set, and the voice front end. For Pi, **Launch** opens it in a new terminal window in a folder with voice already on (`LIVECODE_AUTOSTART=start`) |
| Model server (模型服务) | Probes `GET /healthz` of the model server `serve.mjs` forwards to and of the configured `frontend.websocketUrl`: ready, model not ready (503), needs a key (401) or unreachable, with the round-trip time. The ChatGPT voice login and cloud Realtime APIs are not probed |
| Voice settings (语音设置（各端共用）) | Edits the `frontend` section of the user config: the voice model (ChatGPT voice login, AmphionLive-1 delegation or Q&A, OpenAI Realtime), the model address, the voice, the prompt language, and the API key; and the top-level `language`, the interface language of Pi, Claude Code, Codex CLI and the DSH pet (**Follow the system** removes the key) |

### One config for every host

Settings are written to the user config, `~/.config/livecode/config.json` (or the file
`LIVECODE_CONFIG` names in the environment `serve.mjs` starts with). Pi, Claude Code,
Codex CLI and DSH read it at each voice start
([lookup order](../../reference/configuration.md#config-files-and-lookup-order)), so a
change applies to the next voice session in every host, without a restart. A project's
`.livecode.json` still wins in that project.

- The file is validated with the same code the hosts use, so 本机配置 cannot save what
  voice would refuse; the error is shown on the page and the file is left as it was. A file
  that is already unreadable is not overwritten.
- It is written through a temporary file and a rename, owner-only (`0600`). Other sections
  (`switches`, `draft`) are kept.
- The API key goes to `~/.config/livecode/.env` under the variable `frontend.apiKeyEnv`
  names (by default `LIVECODE_REALTIME_API_KEY`), owner-only, as `/live config apiKey`
  does. The page is only told whether a key is saved, never the key; credential-looking
  query values in a model address (`token`, `key`, ...) are shown masked, and sending the
  mask back keeps the saved value.

### One-click setup

| Host | Button | What it changes |
| --- | --- | --- |
| Pi | 一键安装 | Runs `pi install npm:@amphionteam/livecode-pi`. Restart Pi afterwards. Not offered when Pi already lists a LiveCode package, published or from source |
| Claude Code | 一键配置 | Runs `npm install -g @amphionteam/livecode-claude` if it is missing, then adds a marked three-line block to `~/.zshrc` (zsh) or `~/.bashrc` (`~/.bash_profile` on macOS) that sets `CLAUDE_CODE_PLUGIN_DIRS` to the package folder, so every Claude Code started from a new terminal loads LiveCode without `--plugin-dir`. Delete the block to undo. Not offered for another shell, or when the profile already sets `CLAUDE_CODE_PLUGIN_DIRS` itself |
| DSH | 一键安装 | Only while DSH is quit (the process list shows no `DeepSeek Harness`): copies the profile manifest to `package.json.bak-livecode-<time>`, merges the two entries from [install.md](../install.md#dsh) (`livecode-dsh` dependency and bundle) keeping every other entry, runs `pnpm --dir <profile> install`, then downloads the pet's Electron runtime. If `pnpm install` fails the manifest is put back. Reopen DSH afterwards. Not offered when the profile already names `livecode-dsh` another way, such as a `link:` to a checkout |
| Codex CLI | 一键配置 | Uses this checkout, since Codex CLI has no published package: needs `pnpm build` first. Runs `pnpm --dir harness/hosts/codex-cli link --global` (on pnpm 11, which dropped that form, `pnpm add --global harness/hosts/codex-cli`) when `livecode-codex-host` is not on `PATH` (if pnpm has no global bin folder, it says to run `pnpm setup`), then `codex plugin marketplace add harness/hosts/codex-cli/plugin` and `codex plugin add livecode-codex@livecode`. You still review and enable LiveCode's seven hooks in Codex CLI's `/hooks`; the page cannot do that for you. After pulling and rebuilding the checkout, click again to copy the current plugin |

Each button asks first, saying what it will run and change, and the card shows the result
read back from the computer afterwards. The packages are private, so installing needs the
`~/.npmrc` token from [install.md, step 1](../install.md#1-let-npm-read-the-scope); a
refused download says so.

### Security

The control API (`/control/*`) can install software and write files in your home folder,
so `serve.mjs` guards it on top of listening on `127.0.0.1` only:

- The `Host` header must be `localhost:<port>` or `127.0.0.1:<port>`, which a page using
  DNS rebinding cannot send.
- A request with an `Origin` must come from the page itself, a write must carry one, and a
  browser's `Sec-Fetch-Site` must be `same-origin`.
- Every request needs the per-launch random token from the startup link, sent in the
  `X-LiveCode-Control` header. The page moves it from the address bar into this tab's
  `sessionStorage`. A custom header also makes any cross-site request need a CORS preflight,
  which `serve.mjs` never answers. Restarting `serve.mjs` makes a new token.
- Commands run without a shell (`execFile`), with fixed arguments and timeouts, one
  configuration at a time. Nothing logs request bodies, and command output shown on the
  page has registry tokens, GitHub tokens and Bearer values masked.

The hosted deployment has no `/control/*` API and never shows 本机配置. Treat the
startup link like a password: anyone with it and access to this computer's localhost can
use 本机配置.

### Updates

**检查更新** asks npm for the newest version of each published LiveCode package a host
uses (`@amphionteam/livecode-pi`, `-claude`, `-dsh`) and compares it with the installed
one, and compares this checkout with `origin` `main` (`git ls-remote`, no fetch). It only
runs when clicked, since it goes to the network. When npm refuses (no `~/.npmrc` token),
the row says the newest version is unknown rather than up to date.

| Host | 更新 runs | Then |
| --- | --- | --- |
| Pi | `pi update npm:@amphionteam/livecode-pi` | Restart Pi |
| Claude Code | `npm install -g @amphionteam/livecode-claude@latest` | Restart Claude Code |
| DSH | `pnpm --dir <profile> add livecode-dsh@npm:@amphionteam/livecode-dsh@^<newest>` (DSH quit; `pnpm update` would stay within `^0.1.0`), and the Electron runtime if it is missing | Reopen DSH |

After the command the page reads the installed version again; if it is still older than
the newest (a version range, or a registry rule that holds back new releases), it says so
instead of 已更新.

Hosts installed from a checkout (Codex CLI, and Pi or DSH linked to source) follow the
checkout: the page lists the [update steps](../from-source.md#update) instead of running
`git pull` for you.

## What `serve.mjs` does

- Serves the client at `/app/`.
- Lists the three bundled workspaces at `/demo/workspaces` and serves their starter pages
  on a separate loopback port.
- Answers `GET /auth/methods` with `{"local": true, "control": true}`. The client then
  skips sign-in and connects without a credential, and offers 本机配置.
- Serves the local control API at `/control/*` (`control.mjs`), described above.
- Forwards `GET /healthz` and every WebSocket to the model server unchanged. The only
  change is the subprotocol: the client offers `livecode.opus.v1` and `livecode.pcm.v1`, and
  `serve.mjs` answers `livecode.pcm.v1`. The client then sends 16 kHz PCM and plays 48 kHz
  PCM, which is what the model server speaks.
- Answers every other `/auth/*` call with 404. That hides the views that need an account
  service (personal keys, saved memories, remote delegation, voiceprints, admin).

## A phone on the same network

Browsers allow the microphone only on `https://` pages or on `localhost`. To use a phone,
serve the page over HTTPS: for example, put a TLS reverse proxy in front of `serve.mjs`, or
forward the port to the phone over USB (`adb reverse tcp:8790 tcp:8790` on Android) and
open `http://localhost:8790/app/` there.

## Limitations

- Ordinary calls use Q&A. The bundled demos run their own browser tools. Editing a workspace by voice requires a coding agent connected through the demo gateway.
- Raw PCM only: Opus needs the account gateway, which is not part of this repository.
- One model server serves one call at a time with `amphionlive1.server`; use
  `amphionlive1.batched_server` for several ([batched engine](../../models/amphionlive1/batched-engine.md)).
- The interface is in Chinese.

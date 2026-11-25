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
   cd AmphionLive/harness/hosts/web
   node serve.mjs                                   # or: pnpm --filter @amphionlive/host-web start
   ```

3. Open `http://localhost:8790/app/`, allow the microphone, pick a voice and press start.

| Option | Default | |
| --- | --- | --- |
| `--port` (or `PORT`) | `8790` | Where the page is served, on `127.0.0.1` only |
| `--model` (or `AMPHIONLIVE_MODEL_URL`) | `ws://127.0.0.1:8765` | The model server's WebSocket address |
| `--open` | off | Open the 本机配置 link (below) in the default browser |

## 本机配置: set up every host from the page

`serve.mjs` also serves a local control center, 本机配置, for the computer it runs on. It
is the one place to install LiveCode into your hosts, check the model servers and choose
the voice settings that every host uses.

Start it from a checkout that has been built (`pnpm install && pnpm build`: saving
settings uses the hosts' own config validator from `@amphionlive/provider-realtime`):

```bash
node harness/hosts/web/serve.mjs --open
```

The startup output prints two links; the second one opens 本机配置 and is valid for this
launch only:

```text
AmphionLive web client: http://localhost:8790/app/  (model ws://127.0.0.1:8765/)
本机配置 (this launch only, keep it private): http://localhost:8790/app/#control=<token>
```

Opened from that link, the page goes straight to 本机配置; later it is under **设置 →
本机配置** in the same tab. The page opened without the link shows how to get it instead.

| Section | What it does |
| --- | --- |
| 各端插件 | Detects Pi, Claude Code, DSH and Codex CLI (on `PATH`, version) and whether LiveCode is installed and loaded in each, with its version |
| 模型服务 | Probes `GET /healthz` of the model server `serve.mjs` forwards to and of the configured `frontend.websocketUrl`: ready, model not ready (503), needs a key (401) or unreachable, with the round-trip time. The ChatGPT voice login and cloud Realtime APIs are not probed |
| 语音设置（各端共用） | Edits the `frontend` section of the user config: the voice model (ChatGPT voice login, AmphionLive-1 delegation or Q&A, OpenAI Realtime), the model address, the voice, the prompt language, and the API key |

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
| DSH | none | Shows the profile state and the manual steps from [install.md](../install.md#dsh) |
| Codex CLI | none | Shows whether `livecode-codex` is installed and the [source install](../from-source.md#codex-cli) steps |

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

### Not yet

One-click setup for DSH and Codex CLI, and checking for LiveCode updates, come in a later
phase.

## What `serve.mjs` does

- Serves the client at `/app/`.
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

- Q&A only: no coding agent, so delegation is hidden.
- Raw PCM only: Opus needs the account gateway, which is not part of this repository.
- One model server serves one call at a time with `amphionlive1.server`; use
  `amphionlive1.batched_server` for several ([batched engine](../../models/amphionlive1/batched-engine.md)).
- The interface is in Chinese.

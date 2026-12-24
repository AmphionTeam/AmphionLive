# Configuration reference

Every setting AmphionLive reads, with its default, and where each host keeps its data. Setup
steps are in [voice-frontends.md](../user-guide/voice-frontends.md), what each switch does
in [switches.md](../user-guide/switches.md), and error fixes in
[troubleshooting.md](../get-started/troubleshooting.md).

## Config files and lookup order

[Desktop for macOS](../get-started/hosts/desktop.md#where-files-go) stores its
connection and language in private files managed through the local Web portal.

The coding agent plugins read their JSON config at each voice start and for
`/live status` and `/live config`, so an edit applies to the next session without a host
restart. The first of these that applies wins:

1. `$AMPHIONLIVE_CONFIG` or its legacy alias, resolved against the working
   directory. The file must exist: a missing one stops voice with
   `Cannot read AmphionLive JSON configuration: <path>` instead of falling through.
2. `.amphionlive.json` in the working directory, with `.livecode.json` as a fallback. A repository can ship one,
   so it may not set where your key is sent.
3. `~/.config/amphionlive/config.json`, with `~/.config/livecode/config.json` as a fallback.
   When set, `XDG_CONFIG_HOME` supplies the configuration root.

Existing installs can keep using their settings and `.env` in the older directory. An
edit to an active configuration file preserves its location. Fresh installs use the
new directory. Web looks up `web.json` the same way and keeps its private connection
record beside the selected `web.json`.

The names in this guide use the `AMPHIONLIVE_` prefix; `LIVECODE_` names also work as
aliases for runtime settings. Shell exports take priority over `.env`, and within the same
source `AMPHIONLIVE_` wins. A custom variable named by `apiKeyEnv` stays valid.

Without a config file, the voice model is AmphionLive-1.0. The working directory is the process's: where Pi runs, the Claude Code session's
directory, where Codex CLI starts AmphionLive's MCP server, or the DSH process's own
directory, not a DSH session's folder.

### The active config and the user config

The file found above is the active config. Some settings come only from the user config
(`$AMPHIONLIVE_CONFIG` or the user file from step 3), so a
repository cannot turn on recording or choose your draft model.

| Setting | Read from |
| --- | --- |
| `frontend` | The active config |
| `switches`, `draft`, `language` | The user config |
| `memories.json` | The directory of the user config |
| The `.env` that `/live config apiKey` writes | The directory of the file `/live config` edits: the active config, or the user config when no file exists yet |

With a project `.amphionlive.json`, the frontend comes from it and `/live config` edits it;
the switches still come from your user config.

### What a project file may not set

`baseUrl`, `websocketUrl`, `apiKeyEnv` and `authHeader` (the endpoint fields) decide where
your API key is sent, which a cloned repository should not choose, so a `.amphionlive.json`
in the working directory that sets any of them stops voice:

```text
<path> sets websocketUrl, which decide where your API key is sent. Move them to
~/.config/amphionlive/config.json, point AMPHIONLIVE_CONFIG at the file, or set
AMPHIONLIVE_TRUST_PROJECT_CONFIG=1 if you trust this project.
```

A file named by `AMPHIONLIVE_CONFIG` counts as your own, even inside a project.
`AMPHIONLIVE_TRUST_PROJECT_CONFIG=1` must be in the real environment, not a `.env` file; for
the same reason, a `AMPHIONLIVE_REALTIME_BASE_URL` from a `.env` in the working directory is
ignored unless the project is trusted. `/live config` writes an endpoint field into a
project file when asked, warning that it will be refused at session start. Every other
`frontend` key is allowed in a project file; `switches` and `draft` there are accepted and
ignored.

### File format

| Rule | Detail |
| --- | --- |
| Keys | One JSON object with `language`, `frontend`, `switches`, `draft`, and the legacy `backend`, `audio` and `transcriptPath` |
| Unknown keys | Stop voice instead of being ignored: `Unknown AmphionLive configuration field: <key>` at the top level, `Unknown configuration field: <section>.<key>` in a section |
| Values | Strings in a section non-empty (the top-level `transcriptPath` any string, `language` one of `auto`, `en`, `zh-CN`); switches `true` or `false`; `outputSampleRate` a positive integer; `backend.args` an array of strings |
| Fixed values | `provider`, `protocol`, `transport` and `authHeader`: only the values listed below |
| URLs | `baseUrl` an `http:` or `https:` URL, `websocketUrl` a `ws:` or `wss:` URL, neither with a user name or password |
| Writes | `/live config` and `/live remember` validate the result, keep the other sections and rewrite the whole file as JSON indented by two spaces |

## Keys

### `language`

The language AmphionLive's own interface uses: `/live` notices, the status line or footer,
`/live setup` and the other dialogs, and the DSH pet. What the voice model and the coding
agent read (prompts, tool descriptions, notices the agent relays) stays English, and so do
the diagnostic log and errors that come from deeper layers, such as an audio device or a
frontend that refused a connection.

| Value | Meaning |
| --- | --- |
| `auto` (the default) | Follow the system locale: `LC_ALL`, `LC_MESSAGES`, `LANG`, then Node's own locale. Any `zh` locale gives Simplified Chinese, anything else English |
| `en` | English |
| `zh-CN` | Simplified Chinese |

Read only from the user config, like `switches`. `AMPHIONLIVE_LANGUAGE` wins over it. Pi,
Claude Code and Codex CLI read it again at each `/live` action, so a change applies to the
next one without a restart; text a host registers when it loads (the `/live` command
description, Pi's shortcut names) follows the language at that moment. The browser client
has its own **Language** switch in its header. Local setup writes this key for the other
hosts. The DSH pet uses this setting when **Prompt and pet language** is **Auto**. Choosing
English or Chinese there also sets the pet and voice window language on save.
Product names, commands, config keys and voice names are never translated.

### `frontend`

Without a `frontend` section, plugins use AmphionLive-1.0 at `ws://127.0.0.1:8765` with voice `serena` and an optional key in `AMPHIONLIVE_LOCAL_API_KEY`. For compatibility, an existing section without a provider still selects OpenAI Realtime.

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `provider` | string | `openai-realtime` | Choose `openai-realtime` or `amphionlive-1`. Coding hosts also accept `amphionlive-1-qa` and run it in delegation mode. Use `codex` for ChatGPT voice login. |
| `protocol` | string | `openai-realtime` | Wire protocol of `openai-realtime`: `openai-realtime`, `azure-openai-realtime` or `qwen-audio-realtime`. AmphionLive-1.0 ignores it |
| `transport` | `webrtc` or `websocket` | `webrtc` | How `openai-realtime` carries audio: WebRTC, or raw PCM over a WebSocket; `qwen-audio-realtime` needs `websocket`. AmphionLive-1.0 ignores it and always uses its own raw PCM WebSocket |
| `promptLanguage` | `en` or `zh` | server default | AmphionLive system prompt language. The web client's **System prompt language (terminal hosts)** setting applies to the terminal hosts' next voice session. |
| `websocketUrl` | `ws:` or `wss:` URL | `<baseUrl>/realtime`, with `wss:` for an `https:` base | WebSocket endpoint. AmphionLive-1.0 requires this URL and uses it unchanged. `openai-realtime` adds `?model=<model>` when absent. Qwen requires a URL unless `baseUrl` is set. Endpoint field |
| `baseUrl` | `http:` or `https:` URL | `$AMPHIONLIVE_REALTIME_BASE_URL`, else `https://api.openai.com/v1` | HTTP base: WebRTC call setup posts to `<baseUrl>/realtime/calls`; without `websocketUrl`, also the WebSocket endpoint. Endpoint field |
| `apiKeyEnv` | variable name | `AMPHIONLIVE_REALTIME_API_KEY` | Name of the variable that holds the key, never the key. The variable must hold a key, except with AmphionLive-1.0. Endpoint field |
| `authHeader` | `bearer` or `api-key` | `bearer` | `bearer` sends `Authorization: Bearer <key>`; `api-key` an `api-key: <key>` header, as direct Azure access expects. AmphionLive-1.0 always uses Bearer when a key is set. Endpoint field |
| `deployment` | string | unset | Azure only (`azure-openai-realtime`): sent in place of `model`, as the session's model and the `?model=` value |
| `model` | string | `$AMPHIONLIVE_REALTIME_MODEL`, then `AmphionLive-1.0` for either local frontend ID or `gpt-realtime-2.1-mini` for `openai-realtime` | Local servers select their own model. This setting only changes its label in status and logs for local sessions. |
| `voice` | string | `$AMPHIONLIVE_REALTIME_VOICE`, else `default` for AmphionLive-1.0 and `marin` for the others | Output voice. AmphionLive-1.0 knows `serena`, `vivian`, `sohee`, `ono_anna` and `ryan`; `default` and any other name get the server's default voice |
| `outputSampleRate` | positive integer, Hz | The frontend's own rate: `24000` for OpenAI and Qwen, `48000` for AmphionLive-1.0 | Playout rate for raw PCM transports. Set it only when the model returns another rate: a wrong value plays audio at the wrong speed |
| `transcriptionModel` | string | `gpt-4o-mini-transcribe` | Input transcription in OpenAI and Azure sessions; Qwen does not use it |
| `safetyIdentifier` | string | `$AMPHIONLIVE_SAFETY_IDENTIFIER`, else unset | Sent as the `openai-safety-identifier` header, on WebRTC call setup only |

In Pi, Claude Code, and Codex CLI, `/live config` edits `provider`, `model`, `voice`,
`protocol`, `transport`, `websocketUrl`, and `baseUrl`, and writes the key to a `.env`
file, never the JSON. In DSH, `/live config` also edits `promptLanguage`, `apiKeyEnv`,
and `authHeader`, and refuses API keys in chat commands (enter keys in **DSH Settings →
AmphionLive** or `.env`). In Pi, Claude Code, and Codex CLI, `/live voice` overrides
`voice` until the host restarts; in DSH it adapts to the active frontend and saves
`frontend.voice` when a custom frontend is configured ([DSH](../user-guide/voice-frontends.md#dsh)).
Defaults live in
`harness/provider/realtime/src/config.ts`; the output rates come from the audio engine
for OpenAI (`harness/audio-io/src/sidecar.ts`) and from the frontends for Qwen
(`harness/provider/realtime/src/provider.ts`) and AmphionLive-1.0
(`harness/provider/amphionlive1/src/frontend.ts`).

### `switches`

The switches `/live remember on` keeps across restarts
([what each does](../user-guide/switches.md)), read and written by Pi, Claude Code,
Codex CLI and DSH. It is read only from the user config, only when `remember` is `true`,
and shared by every host: each writes the keys it has and keeps the others, and DSH
reads only `ptt`, `text`, `record` and `plain`. The hosts write it: edit it by hand only to reset a
value.

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `remember` | boolean | `false` | `/live remember on` writes the section with every switch's current value and updates it on each change; `/live remember off` removes the whole section. Without `"remember": true` the other keys are ignored |
| `notify` | boolean | `false` | Agent notices: the coding agent may remind you or report by voice |
| `ptt` | boolean | `false` | Push-to-talk |
| `draft` | boolean | `false` | Draft mode. Codex CLI has none: while this is `true`, it refuses to start voice until you run `$live draft off` |
| `text` | boolean | `true` | Typed input goes to the voice model while voice is on, when the frontend accepts it |
| `record` | boolean | `false` | Record every session as a dataset (internal) |
| `ondemand` | boolean | `false` | Connect only when needed: with agent notices on, voice connects for each message and closes once quiet. Set in `/live setup`, with no command of its own |
| `plain` | boolean | `false` | DSH only: the voice window without a character instead of the pet (`/live mode plain`); the other hosts ignore it |

The hosts read the section once, when AmphionLive loads; if the user config cannot be read
then, the switches start at their defaults and the reason goes to the diagnostics log
(`AMPHIONLIVE_LOG`, or Codex CLI's session log). While `remember` and `notify` are both on,
Claude Code keeps an `autostart` file in its data directory, so the say tool is there from
a session's start.

### `draft`

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `model` | string | Pi: the session's model; Claude Code: `haiku` | The host model that cleans up spoken requests in draft mode. Pi: `provider/model` as Pi's model registry names it; a name this Pi lacks gets one warning, and drafts use the session's model. Claude Code: a model alias or id it accepts. Codex CLI and DSH have no draft mode and ignore it |

`draft.model` is read from the user config once, when AmphionLive loads, so a change applies
after a host restart.

### Legacy sections

`backend` (`command`, `args`, `cwd`, `threadId`), `audio` (`binaryPath`, `inputDeviceId`,
`outputDeviceId`) and the top-level `transcriptPath` pass validation, but nothing reads
them. Pick the microphone and speaker with `/live devices`, which keeps the choice until
the host restarts. The audio engine binary always comes from the
`@amphionteam/amphionlive-voice-<platform>-<arch>` package installed with AmphionLive (in a
checkout, the one `pnpm audio:package` stages).

## API keys and .env files

A frontend's key comes from the variable `frontend.apiKeyEnv` names, by default
`AMPHIONLIVE_REALTIME_API_KEY`. Hosts load no `.env` file of their own, so at each voice
start AmphionLive merges these, an earlier source winning, and within one file the first
definition of a name:

1. The real environment of the host process: a variable exported in your shell beats every
   file.
2. `~/.config/amphionlive/.env`, always, whichever config file is active.
3. `.env` beside the active config file.
4. `.env` in the working directory.

| Topic | Rule |
| --- | --- |
| Format | `NAME=value` per line, optionally after `export`; matching single or double quotes around a value removed; in an unquoted value, `#` after a space starts a comment; other lines skipped |
| What a `.env` may set | The frontend's variables (the key variable, `AMPHIONLIVE_WEB_API_KEY`, `AMPHIONLIVE_REALTIME_BASE_URL` ([limits](#what-a-project-file-may-not-set)), `AMPHIONLIVE_REALTIME_MODEL`, `AMPHIONLIVE_REALTIME_VOICE`, `AMPHIONLIVE_SAFETY_IDENTIFIER`) and the optional decider variables (`AMPHIONLIVE_DECISION_*`, `OPENROUTER_API_KEY`). Every other variable here, `AMPHIONLIVE_CONFIG` included, goes in the real environment before the host starts |
| `/live config apiKey` | Asks in a dialog and writes `<NAME>=<value>` to the `.env` beside the file `/live config` edits, replacing an earlier line for that name; creates it owner-only (`0600`) and resets that mode on every write; sets the variable in the running host; quotes a value with surrounding spaces or a `#` after a space; refuses one with a line break |
| Permissions | Not checked on read: `chmod 600` a `.env` you create by hand |
| Codex CLI | Keep a key not in the [listed variables](#codex-cli-passes-only-listed-variables) in `~/.config/amphionlive/.env` |

## Saved memories

`memories.json` sits beside the user config (`~/.config/amphionlive/memories.json` by
default, or beside the file `AMPHIONLIVE_CONFIG` names), shared by all four hosts. It is a
JSON array of one-line strings:

```json
["Prefers pnpm over npm", "The staging branch is called next"]
```

- `amphionlive-1` sends the list when a delegation session starts. By default, the
  `training` and 9B profiles show the model the `memory` definition after `delegate`,
  exclude saved notes from the prompt and silently drop memory calls. Use
  `--memory-tool` to enable saved notes and [voice edits](../user-guide/voice.md#saved-memories)
  or `--no-memory-tool` to omit the definition. Sessions with custom `instructions`
  always exclude saved notes and show `memory` only with `--memory-tool`. Plain Q&A
  uses neither notes nor tools.
- You can edit it by hand: each entry is read as one line with single spaces, empty and
  duplicate entries are dropped, and a byte-order mark is accepted. A file that is not a
  JSON array of strings does not stop voice: the session starts without memories, and a
  warning names the problem.
- AmphionLive writes the whole file to `memories.json.<pid>.tmp` and renames it into place,
  with your default permissions, not owner-only.

## Environment variables

Set these in the environment the host starts with. In Codex CLI, only the
[listed variables](#codex-cli-passes-only-listed-variables) reach AmphionLive.

### Settings

| Variable | Default | Hosts | Meaning |
| --- | --- | --- | --- |
| `AMPHIONLIVE_CONFIG` | unset: the [lookup order](#config-files-and-lookup-order) | all | The config file to use; it must exist when voice starts. Also the user config: remembered switches and `draft.model` are read there, `memories.json` sits beside it, and `/live config` edits it |
| `AMPHIONLIVE_TRUST_PROJECT_CONFIG` | unset | all | `1` lets a project `.amphionlive.json` set endpoint fields, and a `.env` in the working directory set `AMPHIONLIVE_REALTIME_BASE_URL`. Real environment only |
| `AMPHIONLIVE_REALTIME_API_KEY` | unset | all | The key when `frontend.apiKeyEnv` is unset; `/live config apiKey` saves under this name. AmphionLive-1.0 sends it as a Bearer token when set |
| `AMPHIONLIVE_WEB_API_KEY` | unset | all | API key saved by Local setup in `~/.config/amphionlive/.env` for terminal hosts connecting to a hosted AmphionLive server (`apiKeyEnv: "AMPHIONLIVE_WEB_API_KEY"`) |
| `AMPHIONLIVE_AUTOSTART` | unset | Pi | Runs the given `/live` action (for example `start` or `login start`) automatically when the first interactive Pi session starts |
| `AMPHIONLIVE_DECISION_TRANSPORT` | unset: no decider | all | Optional decider for AmphionLive-1.0 `delegate` calls while a task runs, regardless of the generated `kind`. Use `openai` for an OpenAI-compatible chat endpoint or `jev` for OpenRouter System One. Read from the shell or from `~/.config/amphionlive/.env` |
| `AMPHIONLIVE_DECISION_URL` | `openai`: required; `jev`: `https://openrouter.ai/api/v1/systemone` | all | For `openai`, the `/v1` base URL (`/chat/completions` is added). For `jev`, a direct call that answers "Request path cannot be relayed", or does not answer, is retried once through `HTTPS_PROXY` or the macOS system proxy |
| `AMPHIONLIVE_DECISION_MODEL` | `openai`: required; `jev`: `typesafe/jev-1.14` | all | The decision model's name on that endpoint |
| `AMPHIONLIVE_DECISION_API_KEY` | unset | all | Sent as a Bearer token. For `jev` it is required, with `OPENROUTER_API_KEY` as the fallback. Put it in `~/.config/amphionlive/.env`, not in `config.json`; a shell export wins over the file |
| `OPENROUTER_API_KEY` | unset | all | `jev` only: fallback for `AMPHIONLIVE_DECISION_API_KEY` |
| `AMPHIONLIVE_DECISION_TIMEOUT_MS` | `1500` | all | `openai` only: past this the steer goes out unchanged |
| The variable `frontend.apiKeyEnv` names, such as `OPENAI_API_KEY`, `AZURE_OPENAI_API_KEY` or `DASHSCOPE_API_KEY` | unset | all | The frontend's key; required unless the frontend is AmphionLive-1.0 |
| `AMPHIONLIVE_REALTIME_BASE_URL` | `https://api.openai.com/v1` | all | `frontend.baseUrl` when the file leaves it unset; ignored from a `.env` in the working directory of an untrusted project |
| `AMPHIONLIVE_REALTIME_MODEL` | [Frontend default](#frontend) | all | Sets the model or the local server label when `frontend.model` is unset. |
| `AMPHIONLIVE_REALTIME_VOICE` | `default` for AmphionLive-1.0, else `marin` | all | `frontend.voice` when the file leaves it unset |
| `AMPHIONLIVE_SAFETY_IDENTIFIER` | unset | all (Codex CLI: from a `.env` file only) | `frontend.safetyIdentifier` when the file leaves it unset |
| `AMPHIONLIVE_LOG` | unset: no log file | Pi, Claude Code, DSH | File diagnostics are appended to, with timestamps; read once when AmphionLive loads, so set it before the host starts. No effect in Codex CLI, whose diagnostics go to the session log as `diagnostic` entries |
| `AMPHIONLIVE_LANGUAGE` | unset: [`language`](#language) in the user config, else the system locale | Pi, Claude Code, Codex CLI, DSH | The interface language for this process: `en`, `zh-CN` (any `zh` tag) or `auto`. Wins over the config file |
| `AMPHIONLIVE_PTT_KEY` | `f8` in Pi, `F8` in DSH | Pi, DSH | Push-to-talk key. Pi: a Pi key id such as `f9`. DSH: `F1` to `F12` in any case; anything else gets a warning and keeps `F8` |
| `AMPHIONLIVE_AEC_DELAY_MS` | unset: measured, starting at 50 ms | all | Fixes the echo canceller's delay instead of measuring it: an integer from 0 to 500 (ms). Any other value stops the audio engine as it starts, so voice does not start. Recordings align the two tracks by it, 50 ms when unset |
| `AMPHIONLIVE_RECORD_DIR` | per host, see [Where AmphionLive stores data](#where-amphionlive-stores-data) | all | Where `/live record` writes datasets and recording exports (internal) |
| `AMPHIONLIVE_EXPORT_DIR` | per host | Claude Code, Codex CLI, DSH | Where `/live export` writes (internal); Pi ignores it |
| `AMPHIONLIVE_CLAUDE_DIR` | `~/.claude/amphionlive` | Claude Code | AmphionLive's Claude Code data directory: session logs, the `autostart` file, recordings and exports |
| `AMPHIONLIVE_CLAUDE_NODE` | `node` on `PATH` | Claude Code | The Node.js executable that starts AmphionLive's host process |
| `AMPHIONLIVE_CODEX_DIR` | `$CODEX_HOME/amphionlive` | Codex CLI | AmphionLive's Codex CLI data directory: session logs, hook context, endpoints, recordings and exports |
| `CODEX_HOME` | `~/.codex` | all | Where the ChatGPT voice login's `auth.json` is read and renewed; in Codex CLI, also the parent of AmphionLive's data directory |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | Pi | Only where `/live export` looks for Pi sessions (`<dir>/sessions`); recordings and exports do not follow it |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Claude Code | Only where exports (`/live export`, and a recording's export) find Claude Code's transcript when the session log does not name it (`<dir>/projects/*/<session-id>.jsonl`); AmphionLive's own data directory does not follow it |
| `DSH_HOME` | `~/.dsh` | DSH | Parent of the default recording and export directories and of the pet's folder (`amphionlive-desktop/`) |
| `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, in either case | unset | all | Proxy for WebRTC call setup: the ChatGPT voice login, and OpenAI or Azure over WebRTC. WebSocket sessions (Qwen, OpenAI or Azure over WebSocket, AmphionLive-1.0) get no proxy of AmphionLive's own and use the host process's network setup. The JEV call is separate: a direct failure is retried once through `HTTPS_PROXY` or the macOS system proxy |
| `ALL_PROXY`, in either case | unset | Pi | Fallback proxy for the ChatGPT voice login's call setup, only when Pi forwards it with the credential of its own `/login` |

### Set by AmphionLive or the host (internal)

Do not set these; they are listed for readers of the code.

| Variable | Default | Hosts | Meaning |
| --- | --- | --- | --- |
| `AMPHIONLIVE_CLAUDE_HOST` | `<plugin>/dist/host.js` in a package, `<plugin>/../dist/src/host.js` in a checkout | Claude Code | The host script the Claude Code plugin runs. For development only. |
| `AMPHIONLIVE_CLAUDE_SOCKET` | `$TMPDIR/amphionlive-claude-<pid>-<random>.sock` | Claude Code | The socket the host process listens on. Tests set it. |
| `USERPROFILE`, `HOME` | system | Claude Code | The plugin finds `~/.claude/amphionlive` from these when `AMPHIONLIVE_CLAUDE_DIR` is unset; `USERPROFILE` wins. |
| `TMPDIR` | system | Claude Code, Codex CLI | Parent of the host socket (Claude Code) and of each session's hook socket (Codex CLI). |
| `AMPHIONLIVE_DESKTOP_ORIGIN`, `AMPHIONLIVE_DESKTOP_TOKEN` | set by AmphionLive | DSH | Address and token of the local bridge, passed to the desktop window process. The window deletes the token from its environment after reading it. |
| `DSH_DESKTOP_NODE_EXECUTABLE` | set by DSH | DSH | AmphionLive opens its desktop window only when DSH runs under Electron or sets this variable. |
| `ELECTRON_RUN_AS_NODE` | none | DSH | Removed from the desktop window's environment so Electron starts as an app. |
| `AMPHIONLIVE_RECORD_MAX_BYTES` | none | Codex CLI | Listed in the Codex CLI plugin's variables, but nothing reads it. DSH's 64 KiB limit on one voice-history record is a constant in `harness/hosts/dsh/src/voice-protocol.ts`. |

### Development and lab tools (internal)

| Variable | Default | Hosts | Meaning |
| --- | --- | --- | --- |
| `DEMO_PROVIDER` | `amphionlive-1` | [Demo launcher](../../demos/README.md#running-it) | Frontend ID for the remote Pi adapter. Set in `demo.env` if the adapter uses a different ID. |
| `AMPHIONLIVE_DOTS_SRC` | `model_serving/third_party/dots.tts/src` | Native server and tuning scripts | Path to the directory containing `dots_tts` for a custom checkout. |
| `AMPHIONLIVE_AUDIO_BINARY` | the debug build the script makes | `pnpm audio:doctor` | Audio engine binary to test; a path argument wins. Voice sessions ignore it. |
| `PKG_CONFIG` | set to `/usr/bin/pkg-config` on Linux when that file exists | `pnpm audio:package`, `pnpm audio:doctor` | `pkg-config` for the Rust build; the scripts override any value you set. |
| `AMPHIONLIVE_TEST_CODEX` | `codex` | `scripts/codex-cli-host-smoke.mjs` | Codex CLI executable for the package smoke test. |
| `PORT`, `AMPHIONLIVE_MODEL_URL`, `AMPHIONLIVE_MODEL_KEY` | `8790`, the AmphionLive front end saved in Local setup (else `ws://127.0.0.1:8765`), none | `harness/hosts/web/serve.mjs` | The browser client's local port, the model server it forwards to (`ws://` or `wss://`) and that server's key, which `serve.mjs` sends for the page; `--port` and `--model` win. `serve.mjs` opens the Local setup link in the default browser unless `--no-open` is passed ([web.md](../get-started/hosts/web.md)). |

### Codex CLI passes only listed variables

Codex CLI starts AmphionLive's MCP server with only the environment variables that
`harness/hosts/codex-cli/plugin/.mcp.json` lists:

```text
CODEX_HOME  XDG_CONFIG_HOME  AMPHIONLIVE_CODEX_DIR  AMPHIONLIVE_CONFIG  AMPHIONLIVE_TRUST_PROJECT_CONFIG  AMPHIONLIVE_LOG
AMPHIONLIVE_RECORD_DIR  AMPHIONLIVE_RECORD_MAX_BYTES  AMPHIONLIVE_EXPORT_DIR  AMPHIONLIVE_AEC_DELAY_MS
AMPHIONLIVE_LANGUAGE  LANG  LC_ALL  LC_MESSAGES
AMPHIONLIVE_REALTIME_API_KEY  AMPHIONLIVE_REALTIME_BASE_URL  AMPHIONLIVE_REALTIME_MODEL
AMPHIONLIVE_REALTIME_VOICE  OPENAI_API_KEY  AZURE_OPENAI_API_KEY  DASHSCOPE_API_KEY
HTTPS_PROXY  HTTP_PROXY  ALL_PROXY  NO_PROXY  https_proxy  http_proxy  all_proxy  no_proxy
```

The plugin also forwards the legacy aliases for the AmphionLive variables above.
Anything else, such as a key under another name or `AMPHIONLIVE_SAFETY_IDENTIFIER`, never
reaches AmphionLive in Codex CLI: put it in `~/.config/amphionlive/.env`, which AmphionLive always
reads. That includes the decider settings `AMPHIONLIVE_DECISION_TRANSPORT`,
`AMPHIONLIVE_DECISION_URL`, `AMPHIONLIVE_DECISION_MODEL`, `AMPHIONLIVE_DECISION_API_KEY`,
`OPENROUTER_API_KEY` and `AMPHIONLIVE_DECISION_TIMEOUT_MS`.

## Where AmphionLive stores data

Paths are the defaults; the last column names what moves each one. Recording and export
formats are in [recording/datasets.md](../recording/datasets.md).

### Every host

| Data | Location | Override |
| --- | --- | --- |
| Settings | `~/.config/amphionlive/config.json`, or a project's `.amphionlive.json` | `AMPHIONLIVE_CONFIG` |
| API keys | `~/.config/amphionlive/.env`, and a `.env` beside the active config | `AMPHIONLIVE_CONFIG` moves the second |
| Saved memories | `~/.config/amphionlive/memories.json` | `AMPHIONLIVE_CONFIG` (its directory) |
| ChatGPT voice login | `~/.codex/auth.json`: read, and rewritten owner-only when AmphionLive renews the token; `auth.json.livecode.lock` beside it while renewing | `CODEX_HOME` |
| Diagnostics | The file `AMPHIONLIVE_LOG` names, none when unset; in Codex CLI, the session log instead (see below) | `AMPHIONLIVE_LOG` |

### Pi

| Data | Location | Override |
| --- | --- | --- |
| Session records | Inside Pi's own session file, as `livecode-*` entries | none |
| Recordings (internal) | `~/.pi/agent/amphionlive-recordings/`: datasets, each recording's export with its full-length tracks, and `raw/<stamp>/` until the export finishes | `AMPHIONLIVE_RECORD_DIR` |
| Exports (internal) | `~/.pi/agent/amphionlive-exports/`: `<session-id>.json`, plus `<session-id>.voice.jsonl` and `<session-id>.agent.jsonl` when they have samples | none; `AMPHIONLIVE_EXPORT_DIR` does not apply |
| Sessions `/live export` offers | `~/.pi/agent/sessions/` | `PI_CODING_AGENT_DIR` |

### Claude Code

| Data | Location | Override |
| --- | --- | --- |
| Session logs | `~/.claude/amphionlive/sessions/<session-id>.jsonl`, owner-only, created once voice is used in the session | `AMPHIONLIVE_CLAUDE_DIR` |
| Autostart marker | `~/.claude/amphionlive/autostart`, present while `remember` and `notify` are on | `AMPHIONLIVE_CLAUDE_DIR` |
| Recordings (internal) | `~/.claude/amphionlive/recordings/` | `AMPHIONLIVE_RECORD_DIR`, or `AMPHIONLIVE_CLAUDE_DIR` |
| Exports (internal) | `~/.claude/amphionlive/exports/` | `AMPHIONLIVE_EXPORT_DIR`, or `AMPHIONLIVE_CLAUDE_DIR` |
| Claude Code transcript that exports read | `~/.claude/projects/*/<session-id>.jsonl` | `CLAUDE_CONFIG_DIR` |
| Host process output | Claude Code's debug log | none |
| Host socket | `$TMPDIR/amphionlive-claude-<pid>-<random>.sock`, removed on exit | `AMPHIONLIVE_CLAUDE_SOCKET` |

### Codex CLI

Everything under `~/.codex/amphionlive` moves with `AMPHIONLIVE_CODEX_DIR`, or with `CODEX_HOME`
when `AMPHIONLIVE_CODEX_DIR` is unset.

| Data | Location | Override |
| --- | --- | --- |
| Session logs, with diagnostics | `~/.codex/amphionlive/sessions/<thread-id>.jsonl`, owner-only | `AMPHIONLIVE_CODEX_DIR` |
| Hook context | `~/.codex/amphionlive/plugin/context/<session-id>.json`, written at each session start and not deleted | `AMPHIONLIVE_CODEX_DIR` |
| Session endpoints | `~/.codex/amphionlive/plugin/endpoints/<session-id>.json`, removed at shutdown | `AMPHIONLIVE_CODEX_DIR` |
| Hook socket | `$TMPDIR/lc-codex-<random>/hook.sock`, owner-only, removed at shutdown | none |
| Recordings (internal) | `~/.codex/amphionlive/recordings/` | `AMPHIONLIVE_RECORD_DIR` |
| Exports (internal) | `~/.codex/amphionlive/exports/`: `<thread-id>-<time>.json`, `.voice.jsonl` and `.agent.jsonl`, owner-only, never overwritten | `AMPHIONLIVE_EXPORT_DIR` |

### DSH

| Data | Location | Override |
| --- | --- | --- |
| Session records | Inside the DSH session's own event log, as `live-export-log` records. Once a session has used AmphionLive, they include the full model requests of its later turns, whether or not recording is on. | none |
| Recordings (internal) | `$DSH_HOME/amphionlive-recordings/`, else `~/.dsh/amphionlive-recordings/`: datasets, `<id>.dsh-session.jsonl`, and `raw/<stamp>_<id>/` until the exports finish | `AMPHIONLIVE_RECORD_DIR`; DSH expands `~` and takes a relative path from your home folder |
| Exports (internal) | `$DSH_HOME/amphionlive-exports/`, else `~/.dsh/amphionlive-exports/`, owner-only | `AMPHIONLIVE_EXPORT_DIR`, expanded as for recordings |
| Desktop pet | `$DSH_HOME/amphionlive-desktop/`, else `~/.dsh/amphionlive-desktop/`: `position.json` and the pet's Electron data in `electron/`. While that `position.json` is missing, the pet reads the one under `~/.dsh` that earlier versions wrote, and leaves it in place | none |

To remove everything AmphionLive keeps, delete these paths after uninstalling;
[install.md](../get-started/install.md) covers uninstalling the packages, and
[from-source.md](../get-started/from-source.md#uninstall) a source install.

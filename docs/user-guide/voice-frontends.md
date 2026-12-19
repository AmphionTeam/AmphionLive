# Voice frontends

Talk through a voice model other than the default ChatGPT voice login, check which one is
active, and switch back.

Every key and variable named here is defined, with its default, in
[configuration.md](../reference/configuration.md). Installing is in
[install.md](../get-started/install.md), the conversation in [voice.md](voice.md), and
writing a frontend in [architecture/frontends.md](../architecture/frontends.md).

## The voice models AmphionLive can use

A frontend connects AmphionLive to one voice model, and the `frontend` section of the config
file picks it. Every host reads the same file again at each voice start, so an edit
applies to the next session without restarting the host.

| Voice model | `frontend` section | Transport | Credential |
| --- | --- | --- | --- |
| `gpt-live-1-codex`, the default | none | WebRTC | The ChatGPT account you use for Codex (ChatGPT voice login) |
| OpenAI Realtime (`gpt-realtime-2.1-mini` unless you name another) | `provider` `openai-realtime`, `protocol` `openai-realtime` | WebRTC, or raw PCM over WebSocket | API key |
| Azure OpenAI Realtime | `protocol` `azure-openai-realtime` | WebRTC, or raw PCM over WebSocket | API key, usually in an `api-key` header |
| Qwen Audio Realtime (DashScope) | `protocol` `qwen-audio-realtime` | Raw PCM over WebSocket: 16 kHz up, 24 kHz down | API key |
| AmphionLive-1.0 | `provider` `amphionlive-1` | Its own raw PCM WebSocket: 16 kHz up, 48 kHz down | None |

## Check which voice model is active

`/live status` in Pi and Claude Code, or `$live status` in Codex CLI, names the frontend
without opening the microphone; DSH has none ([DSH](#dsh)). It does not check the API key:
a bare `/live config` does, in its last line, `key set (<variable>)` or `key missing`.

```text
/live status
# With no frontend section:
# AmphionLive · Codex voice (gpt-live-1-codex) · ChatGPT login · no frontend configured
# With a frontend: name, protocol, transport and endpoint (frontend.websocketUrl when set,
# else the base URL), for example
# AmphionLive · openai-realtime (configured) · openai-realtime · webrtc · https://api.openai.com/v1
# With a broken file: AmphionLive · Frontend configuration is invalid: <reason>
```

## The default: ChatGPT voice login

Without a `frontend` section, AmphionLive signs in with the ChatGPT account you use for Codex
and talks to `gpt-live-1-codex` with the voice `cove`; `/live voice` picks another of its
nine voices ([switches.md](switches.md#voice)). The account's usage limits apply: when the voice service ends a session after
reporting a usage-limit status, AmphionLive's message names it.

AmphionLive reads the Codex CLI's `auth.json` in `CODEX_HOME` (by default
`~/.codex/auth.json`), not the system keyring, so sign in with the login stored in a file.
DSH, and the message for a login that could not be renewed, add `--device-auth`.

```bash
codex -c 'cli_auth_credentials_store="file"' login
```

Pi first tries its own `/login openai` (when its token carries a ChatGPT account id), then
`/login openai-codex`, then `auth.json`. AmphionLive renews an expiring access token and
writes it back to `auth.json` (owner-only), because each refresh token works once; the
Codex CLI keeps working with the same file. Check: start voice and say something; a
missing login stops the start with `ChatGPT voice login is required` and the command to
run.

## Switch to another voice model

A `frontend` section switches every new session, in every host that reads the file; even
an empty `"frontend": {}` selects `openai-realtime`, which needs an API key. Put it in
your user config, `~/.config/amphionlive/config.json`: a project's `.amphionlive.json` may
choose the model and voice, but not the endpoint, the key variable or the auth header
([why](../reference/configuration.md#what-a-project-file-may-not-set)). Write it from a
[vendor recipe](#vendor-recipes), or let `/live config` write it.

### With `/live config`

`/live config` works in Pi, Claude Code, and DSH, and as `$live config` in Codex CLI. Stop
voice first: while voice is on, it only answers `Stop the session before reconfiguring`
(in DSH, configure voice models in **DSH Settings → AmphionLive** or with `/live model`
and `/live config`; DSH refuses API keys in chat commands).

```text
/live config                                        # show the settings, then offer a menu
/live config model                                  # edit one field in a dialog
/live config model qwen-audio-3.1-realtime-plus     # set one field directly
/live config apiKey                                 # enter the key in a dialog
```

It edits the `frontend` section of the file AmphionLive would read, named in its first line,
or creates `~/.config/amphionlive/config.json`. Field names ignore case; the fields it does
not edit ([list](../reference/configuration.md#frontend)), and removing a field, need a
text editor. After each change it prints the change, such as
`AmphionLive · transport = websocket`, and the frontend line of `/live status`.

Enter the key in the dialog: it goes to a `.env` beside the config file, never into the
JSON, and a key typed after the command is refused, because the command stays in input
history and the session log. With a project `.amphionlive.json`, that `.env` is in the
project directory: keep it out of version control, or point `AMPHIONLIVE_CONFIG` at your user
config first. In Codex CLI the dialogs need a client with MCP elicitation; without one,
give the field and value in one action and put the key in `~/.config/amphionlive/.env`
yourself.

## Vendor recipes

Each recipe is a complete `frontend` section for `~/.config/amphionlive/config.json`; each
field is in [configuration.md](../reference/configuration.md#frontend). Endpoints, model
names and voices are the vendors' own: check them against the vendor's console. Put the
key in the variable `apiKeyEnv` names, exported in your shell or in
`~/.config/amphionlive/.env`, then check with `/live status` and a bare `/live config` before
you talk.

```bash
# ~/.config/amphionlive/.env, readable only by you (chmod 600)
OPENAI_API_KEY=<your key>
```

### OpenAI Realtime

```json
{
  "frontend": {
    "provider": "openai-realtime",
    "protocol": "openai-realtime",
    "transport": "webrtc",
    "apiKeyEnv": "OPENAI_API_KEY",
    "model": "gpt-realtime-2.1-mini",
    "voice": "marin"
  }
}
```

`"transport": "websocket"` sends raw PCM over a WebSocket instead. AmphionLive applies proxy
variables to WebRTC call setup and sets no proxy of its own for a WebSocket session
([details](../reference/configuration.md#settings)).

### Azure OpenAI Realtime

```json
{
  "frontend": {
    "provider": "openai-realtime",
    "protocol": "azure-openai-realtime",
    "transport": "webrtc",
    "baseUrl": "https://<resource>.openai.azure.com/openai/v1",
    "deployment": "<deployment-name>",
    "authHeader": "api-key",
    "apiKeyEnv": "AZURE_OPENAI_API_KEY"
  }
}
```

Replace the placeholders. AmphionLive builds both endpoints from `baseUrl` alone, so it must
include Azure's API path (`/openai/v1` here). This recipe has not been verified against a
live Azure resource.

### DashScope (Qwen Audio Realtime)

```json
{
  "frontend": {
    "provider": "openai-realtime",
    "protocol": "qwen-audio-realtime",
    "transport": "websocket",
    "websocketUrl": "wss://dashscope.aliyuncs.com/api-ws/v1/realtime",
    "apiKeyEnv": "DASHSCOPE_API_KEY",
    "model": "qwen-audio-3.0-realtime-plus",
    "voice": "longanqian"
  }
}
```

For a workspace with a host and key of its own, set `websocketUrl` to
`wss://<workspace-host>/api-ws/v1/realtime` and `model` to one the workspace offers, such
as `qwen-audio-3.1-realtime-plus`. Keep `"transport": "websocket"`: without it, AmphionLive
tries WebRTC call setup at `baseUrl` (by default OpenAI's). `/live status` then shows
`qwen-audio-realtime · qwen-websocket` and the URL. Qwen's audio format and headers are in
[architecture/frontends.md](../architecture/frontends.md#openai-realtime).

### AmphionLive-1.0

The [GPU quick start](../../model_serving/README.md#quick-start) covers the model download
and the server in `model_serving/`. For local inference on Apple silicon, see the
[Mac guide](../../mac/README.md#quick-start).

For the native GPU server, use `ws://127.0.0.1:8765`. If it runs on another machine,
forward its port first. Replace `user@gpu-host` with your SSH destination.

```bash
ssh -N -L 8765:127.0.0.1:8765 user@gpu-host
```

Set `frontend.websocketUrl` to the local end of the connection.

```json
{
  "frontend": {
    "provider": "amphionlive-1",
    "websocketUrl": "ws://127.0.0.1:8765"
  }
}
```

Pi, Claude Code, Codex CLI and DSH use delegation even if your config still says
`amphionlive-1-qa`. For voice-only Q&A, open the [browser client](../get-started/hosts/web.md#run-it).
The native server needs no API key. To use the hosted FourHz AmphionLive-1.0 preview instead,
get a free SK and WebSocket address from the [live demo's](https://amphionlive.github.io/)
**API** tab, set `frontend.websocketUrl` and `frontend.apiKeyEnv`, and save the SK in
`~/.config/amphionlive/.env`
([hosted setup](../get-started/hosts/web.md#use-a-hosted-front-end-from-your-own-computer)).

All four model sizes delegate the same way. By default, a request continues the running
task or starts one when idle. The agent reads even a stop phrase as an instruction.
Use the host's stop control to stop the task directly.

An optional decider can stop or replace the running task or drop a sentence meant for
someone else. Configure it in `~/.config/amphionlive/.env` (mode `600`). This example
uses an open model served with vLLM.

```bash
AMPHIONLIVE_DECISION_TRANSPORT=openai
AMPHIONLIVE_DECISION_URL=http://127.0.0.1:18120/v1
AMPHIONLIVE_DECISION_MODEL=qwen3-4b-route
AMPHIONLIVE_DECISION_API_KEY=...
```

One way to serve it, on a GPU with about 10 GB free (Qwen3-4B-Instruct-2507 in FP8;
on a 54-case routing set it chose right 53 times at about 90 ms a call):

```bash
VLLM_API_KEY="$(cat api.key)" VLLM_USE_DEEP_GEMM=0 vllm serve Qwen/Qwen3-4B-Instruct-2507 \
  --served-model-name qwen3-4b-route --host 127.0.0.1 --port 18120 \
  --quantization fp8 --gpu-memory-utilization 0.10 --max-model-len 4096 --max-num-seqs 8 \
  --generation-config vllm
```

Pass the key through `VLLM_API_KEY`, not `--api-key`, which vLLM writes to its startup log.

The decider is asked only while a task runs, and its answer counts only when it is sure
(0.75 to stop or replace, 0.7 to drop); a timeout (1.5 s by default for `openai`, 4 s for
`jev`), an error or a doubt leaves the steer as it was. With nothing running, the call
opens work without asking.
`AMPHIONLIVE_DECISION_TRANSPORT=jev` uses OpenRouter System One instead
(`OPENROUTER_API_KEY`); the words and the running task are then sent to that service. Names,
defaults and the proxy retry are in [configuration.md](../reference/configuration.md#settings).
Voices and ignored fields are in [configuration.md](../reference/configuration.md#frontend).

Whether or not a decider is set, the answer of a task that was replaced is not spoken, and
an answer that could be heard as another request's carries the request it answers.
Check: `/live status` answers without opening the microphone or connecting, and shows the
unused default protocol:
`amphionlive-1 (configured) · openai-realtime · duplex-websocket · ws://127.0.0.1:8765`.

## Switch back to the ChatGPT voice login

AmphionLive uses the ChatGPT voice login whenever the config file it reads has no `frontend`
section.

1. Remove the `frontend` section from that file, or move the file away. Only the first
   file found counts, so check that no other file in the
   [lookup order](../reference/configuration.md#config-files-and-lookup-order) has one.
2. Make sure the [ChatGPT voice login](#the-default-chatgpt-voice-login) exists for this
   host.
3. Start voice again; no host restart is needed. `/live status` reports
   `no frontend configured`.

## Keep several setups

Keep each frontend in a file of its own and choose one when you start the host, such as
`AMPHIONLIVE_CONFIG=~/.config/amphionlive/qwen.json pi`. That file is then your user config too:
remembered switches and `draft.model` are read and written there, and `memories.json` sits
beside it. It must exist, or voice does not start, and the variable belongs in your shell,
not in a `.env` file.

## Host notes

Everything else on this page applies to all four hosts; each host's page has more
([Pi](../get-started/hosts/pi.md), [Claude Code](../get-started/hosts/claude-code.md),
[Codex CLI](../get-started/hosts/codex-cli.md), [DSH](../get-started/hosts/dsh.md)).

| Host | Commands | Project `.amphionlive.json` | Note |
| --- | --- | --- | --- |
| Pi | `/live status`, `/live config` | Where Pi runs | Pi loads no `.env` itself; AmphionLive reads [its own](../reference/configuration.md#api-keys-and-env-files), as in every host |
| Claude Code | The same, with Claude Code's dialogs | Where the Claude Code session runs | |
| Codex CLI | `$live status`, `$live config` | | Only the [listed variables](../reference/configuration.md#codex-cli-passes-only-listed-variables) pass: keep a key under another name in `~/.config/amphionlive/.env`. No draft mode: a remembered `switches.draft` from another host blocks voice until `$live draft off` |
| DSH | `/live model`, `/live config`, **DSH Settings → AmphionLive**, and the voice window (no `/live status`) | The DSH process's working directory, not a session's folder | Below |

### DSH

Keep DSH settings in `~/.config/amphionlive/config.json`. Switch models with `/live model`,
edit fields with `/live config` (API keys must be entered in **DSH Settings → AmphionLive**
or `~/.config/amphionlive/.env`, not in chat), and pick voices with `/live voice` (which
lists voices for the active frontend and saves `frontend.voice` when a custom frontend is
configured). DSH's `/live mode` switches between the pet and the plain view. Both views
use delegation with AmphionLive-1.0.

## When it does not work

Errors about the config file, a missing key or an unreachable server, with fixes, are in
[troubleshooting.md](../get-started/troubleshooting.md). To keep a failure's details, set
`AMPHIONLIVE_LOG` to a file path before starting the host; Codex CLI keeps them in its
session log instead.

# AmphionLive in Codex CLI

AmphionLive adds voice to the official Codex CLI as a plugin, without patching or replacing
it: you ask for voice with `$live`, and what you say becomes work in the same Codex CLI
conversation, with its usual tools and approvals. Install it with
[install](../install.md#codex-cli) or [from source](../from-source.md#codex-cli); shared behavior is in
[voice](../../user-guide/voice.md) and [switches](../../user-guide/switches.md), and how the
plugin is built in
[hosts.md](../../architecture/hosts.md#codex-cli-mcp-server-hooks-and-the-live-skill).

The plugin is an MCP server with four tools, seven lifecycle hooks and the `live` skill.

## Install

| Route | Command | Notes |
| --- | --- | --- |
| Published package | `npm install -g @amphionteam/amphionlive-codex`, then `amphionlive-codex install` | After the one-time registry setup ([install](../install.md#codex-cli)) |
| From source | In a built checkout, `pnpm add --global ./harness/hosts/codex-cli` (pnpm 10 and older: `pnpm --dir harness/hosts/codex-cli link --global`), then `amphionlive-codex install` | Run `amphionlive-codex install` again after a change under `harness/hosts/codex-cli/plugin/` ([from source](../from-source.md#codex-cli)) |

```bash
npm install -g @amphionteam/amphionlive-codex
amphionlive-codex install                            # prints "AmphionLive installed. …"
which amphionlive-codex-host amphionlive-codex-hook     # prints two paths
```

Both commands must be on the `PATH` Codex CLI runs with. `amphionlive-codex install` does not
trust the hooks for you, and Codex CLI keeps its own copy of the plugin files: run it again
after every update. [Install](../install.md#update-and-uninstall) and
[from source](../from-source.md#codex-cli) have updating and uninstalling.

## Start a voice session

1. In your project terminal, run `amphionlive-codex doctor --test`, or open
   `amphionlive` and choose **Settings → Agent backend → Codex CLI → Set up → Test Codex and $live**.
   The check opens a fresh read-only Codex turn and asks it to confirm receipt of its session context. It leaves the microphone off.
   Follow the next step it reports, then repeat the test.
   - If hooks need review, type `/hooks` **inside Codex**. Open each event named in the check.
     The entry can say **Unnamed hook**. Highlight it and look for **Source: Plugin - amphionlive-codex@amphionlive**
     and **Command: amphionlive-codex-hook**. Review the definition. When the footer shows **t trust**, press **t** to trust it, then **Esc** to return to the event list. A checked row showing
     **Trust: Trusted** is already enabled. Start or resume a Codex session after changing trust.
   - If the model is unavailable, type `/model` inside Codex and choose one available to your account.
     To try a model for one session, run `amphionlive-codex doctor --test --model MODEL_ID`, then `codex -m MODEL_ID`.
   - If the skill or tools are missing, run `amphionlive-codex install` **in Terminal**, then retry.
   - After the check passes, type `$live status` **inside Codex** and review the tool approval if Codex asks.
2. Turn off Codex CLI's built-in voice mode: both want the microphone.
3. Have a ChatGPT voice login, unless a `frontend` section names another voice model
   ([voice frontends](../../user-guide/voice-frontends.md)). AmphionLive reads the Codex CLI
   login file, never the system keyring
   ([Sign in for Claude Code, Codex CLI and DSH](../install.md#sign-in-for-claude-code-codex-cli-and-dsh)).
4. Type `$live` or `$live start`, or pick `live` in `/skills` and ask it to start. Codex CLI calls the
   `live` tool, then `listen`. The microphone opens only on this explicit start.
5. Speak. Codex CLI does the work in this conversation, with its normal tools and approval
   dialogs, then calls `listen` again for the next request. While voice is still on,
   the Stop hook keeps the turn open by asking Codex to listen again, so another spoken
   request does not need a typed prompt to wake it.
6. Enter `$live` again or `$live stop` to hang up. **Ctrl+C** or **Esc** also hangs up when it interrupts the running voice turn.

## Commands

Codex CLI plugins have no slash commands, composer access or key bindings, so there is no
`/live` and no talk key. Type `$live` and what you want in plain words, such as
`$live mute`, or pick `live` in `/skills`. A switch asked for without `on` or `off` reports
its state, and notices name actions the same way, as `$live …`. The actions are those of
Pi and Claude Code; `$live setup` is a form of the switches only, so the settings
`/live setup` opens there (devices, voice, voice model, account, developer options) are
asked for by name.

| Command | What it does |
| --- | --- |
| `$live` | Start voice when off and hang up when on (also `$live toggle`) |
| `$live start`, `$live stop` | Explicitly start or stop voice |
| `$live mute`, `$live unmute` | [Mute](../../user-guide/switches.md#mute) the microphone, or unmute it; `unmute` only unmutes |
| `$live ptt on`, `$live ptt off` | [Push-to-talk](../../user-guide/switches.md#push-to-talk): AmphionLive hears you only after `$live talk` |
| `$live talk` | Say one thing; starts voice when it is off |
| `$live notify on`, `$live notify off` | [Agent notices](../../user-guide/switches.md#agent-notices) with the `say` tool; each tool call of typed work is announced as `Using tool: <name>` |
| `$live text on`, `$live text off` | [Typed input](../../user-guide/switches.md#typed-input): whether what `input` passes on reaches the voice model |
| `$live input` | Pass typed text or images to the voice model; Codex CLI's composer is not intercepted |
| `$live remember on`, `$live remember off` | [Keep the switches](../../user-guide/switches.md#remember) across Codex CLI restarts |
| `$live devices` | [Pick the microphone and speaker](../../user-guide/switches.md#devices) in a form; without forms, the system defaults stay |
| `$live status` | Show the voice frontend in use |
| `$live config`, `$live config <field> <value>` | Show or edit the `frontend` while voice is off ([voice frontends](../../user-guide/voice-frontends.md)); without forms, name the field and value |
| `$live voice`, `$live voice <name>` | [Pick the voice](../../user-guide/switches.md#voice): one of the nine `gpt-live-1-codex` voices, or a configured frontend's |
| `$live setup` | Every switch except draft mode in one form |
| `$live login`, `$live logout` | Sign this computer in to (or out of) the AmphionLive account of the server the `amphionlive-1` front end runs on, as in [Pi](pi.md#signing-in-to-an-amphionlive-account) |
| `$live draft off` | The only draft action: turns off a draft mode remembered in another host; `draft on` and a bare `draft` are refused |
| `$live record on`, `$live record off` | [Record voice sessions](../../user-guide/switches.md#recording-internal) (internal) |
| `$live export` | Export the current session, with Codex CLI's own rollout (internal) |
| `$live mode`, `$live mode delegation`, `$live delegation`, `$live mode qa`, `$live qa` | Show the AmphionLive-1.0 mode. Codex CLI always uses delegation. Asking for Q&A directs you to the [browser client](web.md#run-it). |
| **Ctrl+C** or **Esc** | Interrupts Codex CLI's turn; the Interrupt hook then stops voice and drops AmphionLive's tasks |

Forms are MCP elicitation dialogs; a client without them is told to name the setting
instead, such as `ptt on` or `config voice marin`. A request the voice model hands on as
`/live …` runs that action; any other slash command reaches Codex CLI's model as plain
text.

Codex CLI's model calls AmphionLive's four tools. Each takes the session id the SessionStart
hook hands over, and each result carries the voice state, the switches, waiting requests
and notices, and the caption of the speech in progress.

| Tool | What it does |
| --- | --- |
| `live` | Runs one of the actions above, or `input` |
| `listen` | Waits up to 30 s (25 s by default) for a request, a transcript, a notice or voice stopping, then hands Codex CLI your requests; never starts voice |
| `task_result` | Tells the voice how a spoken request ended; for a stopped one, confirms the work stopped before the replacement starts |
| `say` | Speaks a short report, reminder or result while `notify` is on; refused otherwise |

## What you see

AmphionLive draws nothing in Codex CLI's terminal: no footer, live caption or level meter.
The transcript shows each AmphionLive tool call, and the `live` skill asks Codex CLI to repeat
the settled transcript lines (`user: …`, `assistant: …`) and AmphionLive's notices in its
replies. The agent also writes the substantive result in a normal Codex message before
calling `task_result`, which supplies the spoken result but no terminal result card. To check
the voice state, ask: every tool result carries it. Approvals appear in Codex CLI's own
dialog.

## Where files go

| What | Where | Override |
| --- | --- | --- |
| Settings, remembered switches, saved memories | `~/.config/amphionlive/`; a project's `.amphionlive.json` can hold the `frontend` | `AMPHIONLIVE_CONFIG` |
| API keys | `~/.config/amphionlive/.env` (see below) | |
| AmphionLive's data for Codex CLI | `$CODEX_HOME/amphionlive/`, by default `~/.codex/amphionlive/` | `AMPHIONLIVE_CODEX_DIR` |
| Session log: exchanges, voice log, hook events, diagnostics; from the first tool call | `sessions/<thread-id>.jsonl` in the data folder | Follows the data folder |
| SessionStart hook input, written at every session start, never removed | `plugin/context/<session-id>.json` in the data folder | Follows the data folder |
| Hook endpoint, removed at shutdown | `plugin/endpoints/<session-id>.json` in the data folder, and a socket in `$TMPDIR/lc-codex-*/` | Follows the data folder |
| Recordings (internal) | `recordings/` in the data folder | `AMPHIONLIVE_RECORD_DIR` |
| Exports (internal): `<thread-id>-<time>.json`, `.voice.jsonl` and `.agent.jsonl`, always both, never overwritten | `exports/` in the data folder | `AMPHIONLIVE_EXPORT_DIR` |
| Codex CLI's rollout that an export reads | The transcript path Codex CLI gives the SessionStart hook | |

`<session-id>` and `<thread-id>` are the same id, the one SessionStart hands over. File
formats are in [datasets](../../recording/datasets.md), the full list in
[configuration](../../reference/configuration.md#where-amphionlive-stores-data).

Codex CLI passes the MCP server only basics such as `HOME` and `PATH` and the variables
`plugin/.mcp.json` names
([the list](../../reference/configuration.md#codex-cli-passes-only-listed-variables)). Keep a
key under any other name, such as one a frontend's `apiKeyEnv` names, in
`~/.config/amphionlive/.env`; a variable that does reach the server wins over the file.
`$live config apiKey` asks for the key in a form and refuses one typed after the command,
so the key stays out of the conversation; without forms, edit the `.env` yourself.

## Known limitations

These come from what the official plugin interface offers; AmphionLive does not work around
them with private APIs.

- No draft mode: a plugin cannot edit the composer. `draft on` is refused, and `setup`
  leaves the row out.
- A draft mode remembered in Pi or Claude Code prevents starting a call until
  `$live draft off`, which also turns it off in those hosts from their next start.
- No talk key and no hold to talk: push-to-talk is `$live talk`, one utterance per call.
- No footer, captions or level meter: a plugin cannot draw in the terminal.
- No spoken approvals, and AmphionLive never changes the approval policy.
- Steers and cancels reach Codex CLI between tool calls; a running tool finishes first.
- A plugin cannot start a turn after a session has gone idle. AmphionLive keeps a voice
  conversation active from `$live start` until `$live stop`, **Esc**, interruption or
  session end: after every result or `listen` timeout, the Stop hook asks Codex to call
  `listen` again. This uses Codex's documented Stop-hook continuation and does not edit
  the composer or use private APIs. If hooks are untrusted or the plugin fails, a spoken
  request while Codex CLI is idle still waits for your next prompt.
- **Esc** stops voice too: a turn cannot be interrupted with voice kept on.
- The voice model sees typed prompts only from a session's first AmphionLive tool call on,
  and at most the last 40 of them together with spoken requests' results.
- No side answers: a plugin cannot ask Codex CLI's model for a completion, so text over
  1500 characters passed on with `input` reaches the voice model without a summary.
- An image in a spoken request reaches Codex CLI as base64 data in a tool result or hook
  context, not as an attachment; Codex CLI's model uses it only if it can read it.
- Codex CLI's built-in voice mode and AmphionLive cannot share the microphone, and the plugin
  cannot arbitrate.
- Once installed, the MCP server and hooks run in every Codex CLI session, voice or not:
  each hook starts a short Node.js process (session start and end, every prompt, before
  and after every tool call, every stop or interrupt), and SessionStart adds a short
  AmphionLive note to the context.
- `export` covers only the current session, and fails when Codex CLI gave the hooks no
  rollout path.
- Failure notices suggest `AMPHIONLIVE_LOG`, but diagnostics go to the session log as
  `diagnostic` entries.

## Verified on

| Check | Codex CLI version | Platform |
| --- | --- | --- |
| Scripted end-to-end turn against a local model endpoint, with the default and a custom `CODEX_HOME`: every hook but Interrupt runs, `live status` answers, the session log records the hook events | 0.165.0, 0.166.0 | Not recorded |
| [`pnpm package:check`](../../contributing/releasing.md#check-before-a-release) with the real `codex` in an isolated home: register, MCP discovery, hook context, status, shutdown, remove | 0.165.0 (last recorded run) | macOS arm64, Linux x64 (WSL); which version ran where is not recorded |

Native Windows is not supported.

# LiveCode in Codex CLI

LiveCode adds voice to the official Codex CLI as a plugin, without patching or replacing
it: you ask for voice with `$live`, and what you say becomes work in the same Codex CLI
conversation, with its usual tools and approvals. Install it
plugin is built in

The plugin is an MCP server with four tools, seven lifecycle hooks and the `live` skill.

## Install

plugin), so `npm install -g` fails with `E404`. In a built checkout:

```bash
livecode-codex install                            # prints "LiveCode installed. …"
which livecode-codex-host livecode-codex-hook     # prints two paths
```

Both commands must be on the `PATH` Codex CLI runs with. `livecode-codex install` does not
trust the hooks for you, and Codex CLI keeps its own copy of the plugin files: run it again

## Start a voice session

1. In Codex CLI, open `/hooks` and trust LiveCode's seven hooks, then start or resume a
   session so that SessionStart runs. If `/hooks` lists none, run `livecode-codex install`
2. Turn off Codex CLI's built-in voice mode: both want the microphone.
3. Have a ChatGPT voice login, unless a `frontend` section names another voice model
   login file, never the system keyring
4. Type `$live start`, or pick `live` in `/skills` and ask it to start. Codex CLI calls the
   `live` tool, then `listen`. The microphone opens only on this explicit start.
5. Speak. Codex CLI does the work in this conversation, with its normal tools and approval
   dialogs, and calls `listen` again for the next request.
6. Type `$live stop`, press **Esc**, or end the session to stop voice.

## Commands

Codex CLI plugins have no slash commands, composer access or key bindings, so there is no
`/live` and no talk key. Type `$live` and what you want in plain words, such as
`$live mute`, or pick `live` in `/skills`. A switch asked for without `on` or `off` reports
its state, and notices name actions the same way, as `$live …`.

| Command | What it does |
| --- | --- |
| `$live start`, `$live stop` | Turn voice on, or off (`$live toggle` switches) |
| `$live talk` | Say one thing; starts voice when it is off |
| `$live input` | Pass typed text or images to the voice model; Codex CLI's composer is not intercepted |
| `$live status` | Show the voice frontend in use |
| `$live setup` | Every switch except draft mode in one form |
| `$live draft off` | The only draft action: turns off a draft mode remembered in another host; `draft on` and a bare `draft` are refused |
| `$live export` | Export the current session, with Codex CLI's own rollout (internal) |
| `$live mode qa`, `$live mode delegation`, `$live qa`, `$live delegation` | FlexiSLM only: Q&A or delegation, as a new voice session (internal) |
| **Esc** | Interrupts Codex CLI's turn; the Interrupt hook then stops voice and drops LiveCode's tasks |

Forms are MCP elicitation dialogs; a client without them is told to name the setting
instead, such as `ptt on` or `config voice marin`. A request the voice model hands on as
`/live …` runs that action; any other slash command reaches Codex CLI's model as plain
text.

Codex CLI's model calls LiveCode's four tools. Each takes the session id the SessionStart
hook hands over, and each result carries the voice state, the switches, waiting requests
and notices, and the caption of the speech in progress.

| Tool | What it does |
| --- | --- |
| `live` | Runs one of the actions above, or `input` |
| `listen` | Waits up to 30 s (25 s by default) for a request, a transcript, a notice or voice stopping, then hands Codex CLI your requests; never starts voice |
| `task_result` | Tells the voice how a spoken request ended; for a stopped one, confirms the work stopped before the replacement starts |
| `say` | Speaks a short report, reminder or result while `notify` is on; refused otherwise |

## What you see

LiveCode draws nothing in Codex CLI's terminal: no footer, live caption or level meter.
The transcript shows each LiveCode tool call, and the `live` skill asks Codex CLI to repeat
the settled transcript lines (`user: …`, `assistant: …`) and LiveCode's notices in its
replies. To check the voice state, ask: every tool result carries it. Approvals appear in
Codex CLI's own dialog.

## Where files go

| What | Where | Override |
| --- | --- | --- |
| Settings, remembered switches, saved memories | `~/.config/livecode/`; a project's `.livecode.json` can hold the `frontend` | `LIVECODE_CONFIG` |
| API keys | `~/.config/livecode/.env` (see below) | |
| LiveCode's data for Codex CLI | `$CODEX_HOME/livecode/`, by default `~/.codex/livecode/` | `LIVECODE_CODEX_DIR` |
| Session log: exchanges, voice log, hook events, diagnostics; from the first tool call | `sessions/<thread-id>.jsonl` in the data folder | Follows the data folder |
| SessionStart hook input, written at every session start, never removed | `plugin/context/<session-id>.json` in the data folder | Follows the data folder |
| Hook endpoint, removed at shutdown | `plugin/endpoints/<session-id>.json` in the data folder, and a socket in `$TMPDIR/lc-codex-*/` | Follows the data folder |
| Recordings (internal) | `recordings/` in the data folder | `LIVECODE_RECORD_DIR` |
| Exports (internal): `<thread-id>-<time>.json`, `.voice.jsonl` and `.agent.jsonl`, always both, never overwritten | `exports/` in the data folder | `LIVECODE_EXPORT_DIR` |
| Codex CLI's rollout that an export reads | The transcript path Codex CLI gives the SessionStart hook | |

`<session-id>` and `<thread-id>` are the same id, the one SessionStart hands over. File

Codex CLI passes the MCP server only basics such as `HOME` and `PATH` and the variables
`plugin/.mcp.json` names
key under any other name, such as one a frontend's `apiKeyEnv` names, in
`~/.config/livecode/.env`; a variable that does reach the server wins over the file.
`$live config apiKey` asks for the key in a form and refuses one typed after the command,
so the key stays out of the conversation; without forms, edit the `.env` yourself.

## Known limitations

These come from what the official plugin interface offers; LiveCode does not work around
them with private APIs.

- No draft mode: a plugin cannot edit the composer. `draft on` is refused, and `setup`
  leaves the row out.
- A draft mode remembered in Pi or Claude Code blocks `start`, `toggle` and `talk` until
  `$live draft off`, which also turns it off in those hosts from their next start.
- No talk key and no hold to talk: push-to-talk is `$live talk`, one utterance per call.
- No footer, captions or level meter: a plugin cannot draw in the terminal.
- No spoken approvals, and LiveCode never changes the approval policy.
- Steers and cancels reach Codex CLI between tool calls; a running tool finishes first.
- A plugin cannot start a turn. A voice conversation is one turn in which Codex CLI calls
  `listen` again after every result or timeout, each return another model step; a spoken
  request while Codex CLI is idle waits for your next prompt.
- **Esc** stops voice too: a turn cannot be interrupted with voice kept on.
- The voice model sees typed prompts only from a session's first LiveCode tool call on,
  and at most the last 40 of them together with spoken requests' results.
- No side answers: a plugin cannot ask Codex CLI's model for a completion, so text over
  1500 characters passed on with `input` reaches the voice model without a summary.
- An image in a spoken request reaches Codex CLI as base64 data in a tool result or hook
  context, not as an attachment; Codex CLI's model uses it only if it can read it.
- Codex CLI's built-in voice mode and LiveCode cannot share the microphone, and the plugin
  cannot arbitrate.
- Once installed, the MCP server and hooks run in every Codex CLI session, voice or not:
  each hook starts a short Node.js process (session start and end, every prompt, before
  and after every tool call, every stop or interrupt), and SessionStart adds a short
  LiveCode note to the context.
- `export` covers only the current session, and fails when Codex CLI gave the hooks no
  rollout path.
- Failure notices suggest `LIVECODE_LOG`, but diagnostics go to the session log as
  `diagnostic` entries.

## Verified on

| Check | Codex CLI version | Platform |
| --- | --- | --- |
| Scripted end-to-end turn against a local model endpoint, with the default and a custom `CODEX_HOME`: every hook but Interrupt runs, `live status` answers, the session log records the hook events | 0.165.0, 0.166.0 | Not recorded |
| A spoken session with a physical microphone | Not verified | |

Native Windows is not supported.

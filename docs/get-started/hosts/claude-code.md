# AmphionLive in Claude Code

AmphionLive adds voice to Claude Code as a plugin: you talk, a voice model answers, and real
work goes to Claude in the same conversation. Install it with
[install](../install.md#claude-code) or
[from source](../from-source.md#claude-code); shared behavior is in
[voice](../../user-guide/voice.md) and [switches](../../user-guide/switches.md), and how the
plugin is built in [hosts.md](../../architecture/hosts.md#claude-code-mod-and-host).

The plugin is a hooks module (the mod), which adds `/live`, AmphionLive's status line above the
prompt and Claude's `say` tool, plus a host process that holds the microphone, the speaker
and the voice model.

## Install

| Route | Command | Notes |
| --- | --- | --- |
| Published package | `npm install -g @amphionteam/amphionlive-claude`, then `claude --plugin-dir "$(npm root -g)/@amphionteam/amphionlive-claude"` | After the one-time registry setup ([install](../install.md#claude-code)) |
| From source | `claude plugin marketplace add "$PWD/harness/hosts/claude-code/plugin"`, then `claude plugin install amphionlive@amphionlive` | Once, in a built checkout; then start Claude Code as `claude`. The host runs from its `dist/`, so run `pnpm build` after a pull |

For the published package, `--plugin-dir` loads the plugin for that session only, so start
Claude Code the same way each time or set `CLAUDE_CODE_PLUGIN_DIRS` in your shell profile. From
source, the installed plugin loads in every `claude`. The plugin needs a Claude Code version
that loads hooks modules.

## Start a voice session

1. Have a ChatGPT voice login, unless a `frontend` section names another voice model
   ([voice frontends](../../user-guide/voice-frontends.md)). AmphionLive reads the Codex CLI
   login file, never the system keyring
   ([Sign in for Claude Code, Codex CLI and DSH](../install.md#sign-in-for-claude-code-codex-cli-and-dsh)).
2. Optional, while voice is off: `/live devices` picks the microphone and speaker.
3. Run `/live`. The first `/live` of a session starts the host process, and the mod waits
   up to 20 s for it. The status line above the prompt shows `◌ AmphionLive connecting…`, then
   `● AmphionLive listening`. The first start of a session also says how to mute, hang up
   and change settings. A slow host brings a toast; one that cannot start gets a reply
   with the reason and how to update the plugin
   ([troubleshooting](../troubleshooting.md#claude-code)).
4. Speak. Real work becomes a prompt in this conversation.
5. Run `/live` again to stop.

Voice belongs to one conversation: `/clear` and resuming another conversation stop it, and
the host ends when Claude Code exits. A session that never runs `/live` starts no AmphionLive
process, unless notify and remember are both on or Claude calls `say`.

## Commands

Three commands cover daily use, and **Tab** offers only them:

| Command | What it does |
| --- | --- |
| `/live` | Turn voice on or off |
| `/live talk` | Say one thing, with [push-to-talk](../../user-guide/switches.md#push-to-talk) on; starts the host and voice when they are off |
| `/live mute` | [Mute](../../user-guide/switches.md#mute) the microphone, or unmute it |
| `/live setup` | Every other setting, in one pane (below) |

`/live setup` lists the switches, which toggle at once, then the settings, each of which
closes the pane and opens its own dialog. **Done** or Escape closes it.

| Row | What it does |
| --- | --- |
| Push-to-talk | [Push-to-talk](../../user-guide/switches.md#push-to-talk): AmphionLive hears you only after `/live talk` |
| Draft mode | [Draft mode](../../user-guide/switches.md#draft-mode) in the prompt box, cleaned up by `haiku` or `draft.model` |
| Agent notices | [Agent notices](../../user-guide/switches.md#agent-notices) with the `say` tool |
| Connect only when needed | [Stand by](../../user-guide/switches.md#connect-only-when-needed) until something is said |
| Typed input to voice | [Typed input](../../user-guide/switches.md#typed-input), text only |
| Keep after restart | [Keep the switches](../../user-guide/switches.md#remember); with notify also on, the host starts with every session, so `say` is offered from the start |
| Microphone and speaker › | [Pick the devices](../../user-guide/switches.md#devices), while voice is off |
| Voice › | [Pick the voice](../../user-guide/switches.md#voice): one of the nine `gpt-live-1-codex` voices, or a configured frontend's |
| Voice model › | Show and edit the `frontend` while voice is off ([voice frontends](../../user-guide/voice-frontends.md)) |
| AmphionLive account › | Sign this computer in to (or out of) the AmphionLive account of the server the `amphionlive-1` front end runs on, as in [Pi](pi.md#signing-in-to-an-amphionlive-account) |
| Developer options › | [Record voice sessions](../../user-guide/switches.md#recording-internal); export one past voice session, or `all`, as JSON with Claude Code's transcript; check AmphionLive-1.0's delegation mode; show the voice frontend in use |

Each of these also runs by name, for scripts and habits from earlier versions:
`/live start`, `stop`, `toggle`, `unmute`, `status`, `devices`, `voice [name]`,
`config [field [value]]`, `login`, `logout`, `export`, `mode [qa|delegation]`, `qa`,
`delegation`, and each switch (`ptt`, `draft`, `text`, `notify`, `remember`, `record`)
with `on` or `off`, or alone to report its state.

AmphionLive gives Claude one tool:

| Tool | What it does |
| --- | --- |
| `say` (`mcp__amphionlive__say`) | Says a `remind` (a reminder you asked for) or a `report` (an update on long work) aloud while Claude works. In Claude's tool list while notify is on, otherwise behind tool search. Starts the host if none runs; with voice and notify off, it answers that voice is off |

## What you see

**Status line.** One dim line just above the prompt box, while voice is on:
`● AmphionLive listening ▃ · /live mute to mute · › fix the tests`. A survey takes that place while it shows.

| Mark and word | Meaning |
| --- | --- |
| `◌ connecting…` | Voice is starting |
| `● listening`, with a meter | Listening |
| `● hearing you`, `● speaking` | You are talking; the voice is talking |
| `◌ stopping…`, `◌ choosing devices` | Voice is stopping; `/live devices` is open |
| `○ ended`, `✕ unavailable` | The session ended or could not start; the reason follows and also appears as a notice |

Then, when they apply: `/live mute to mute` (microphone open), `mic muted · /live unmute to
unmute`, `/live talk to talk` (push-to-talk, not talking),
`talking`, `draft in the prompt · Enter to send`, `Claude working`, a short reason, and up
to 80 characters of speech in progress after `›` for you or `✦` for the voice. An ended or
failed session leaves its line for 10 s. With agent notices on and voice off, the status line
reads `○ AmphionLive standby`, with `/live talk to talk` when push-to-talk is on.

**Conversation rows.** Each line of the voice conversation appears as an AmphionLive row:
yours after `› `, the voice's as it said them. Lines that repeat what Claude Code shows
(your request as sent, a result read aloud) are left out. Short notices are toasts;
warnings, errors and notices over 100 characters are AmphionLive rows, so nothing is cut
off. When voice stops, the whole voice conversation goes into the session as a hidden row
headed `[AmphionLive voice conversation]`, so Claude knows what was said.

**Dialogs.** `/live setup`, `devices`, `config`, `mode`, `voice` and `export` ask in a
AmphionLive pane at the bottom of the screen. A pane your command opens shows at any width; a
later question waits until the terminal is 144 columns wide, and a toast says so. **Esc**
closes the pane and dismisses the question. On Claude Code's mobile surface the pane asks
you to answer in the terminal; in `claude --print` every question is dismissed.

## Where files go

| What | Where | Override |
| --- | --- | --- |
| Settings, remembered switches, `draft.model`, saved memories | `~/.config/amphionlive/`; a project's `.amphionlive.json` can hold the `frontend` | `AMPHIONLIVE_CONFIG` |
| AmphionLive's data for Claude Code | `~/.claude/amphionlive/` | `AMPHIONLIVE_CLAUDE_DIR`, not `CLAUDE_CONFIG_DIR` |
| Session log, written once voice is used | `sessions/<session-id>.jsonl` in the data folder | Follows the data folder |
| Autostart marker, while notify and remember are on | `autostart` in the data folder | Follows the data folder |
| Recordings (internal) | `recordings/` in the data folder | `AMPHIONLIVE_RECORD_DIR` |
| Exports (internal): `<session-id>.json`, plus `.voice.jsonl` and `.agent.jsonl` with samples | `exports/` in the data folder | `AMPHIONLIVE_EXPORT_DIR` |
| Claude Code's transcript that an export reads | `~/.claude/projects/*/<session-id>.jsonl` | `CLAUDE_CONFIG_DIR` |
| Host socket, removed when the host exits | `$TMPDIR/amphionlive-claude-<pid>-<hex>.sock` | `AMPHIONLIVE_CLAUDE_SOCKET` |
| Host error output, the mod's diagnostics | Claude Code's debug log | |
| Diagnostics | Not kept | `AMPHIONLIVE_LOG`, a file path |

`AMPHIONLIVE_CLAUDE_NODE` and `AMPHIONLIVE_CLAUDE_HOST` pick the Node.js executable and the host
script the mod starts. Their defaults and the full list are in
[configuration](../../reference/configuration.md#where-amphionlive-stores-data), file formats in
[datasets](../../recording/datasets.md).

## Known limitations

- Voice never answers Claude Code's permission prompts: answer them on screen.
- **Ctrl+C** hangs up when Claude Code interrupts the current turn or exits. At an idle prompt, use `/live stop` for an immediate hang-up. Claude Code handles the terminal keys itself.
  Push-to-talk is `/live talk`, one utterance per run.
- Only a typed prompt's text reaches a voice model that reads typed input; Claude Code then
  drops the prompt, attachments such as pasted images included.
- Subagents are not followed: only the main conversation gives spoken progress and takes
  steers.
- Once voice has run, AmphionLive follows Claude's turns until Claude Code exits, even after
  `/live stop`, `/clear` or a resume, and keeps Claude's system prompt and tool list in its
  session log for export.
- A host that speaks another protocol version than the mod is refused for the session:
  restart Claude Code after an update.
- `/live export all` is not an action: run `/live export` and pick `all`.

## Verified on

| Check | Claude Code version | Platform |
| --- | --- | --- |
| Voice sessions by hand | 2.1.296 | Linux x64 (WSL) |

macOS arm64 is expected to work but is not verified. Native Windows is not supported.

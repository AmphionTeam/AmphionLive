# AmphionLive in Pi

AmphionLive adds voice to Pi, the terminal coding agent, as a Pi extension: you talk, a voice
model answers, and real work goes to Pi's coding agent in the same session. Install it with
[install](../install.md#pi) or [from source](../from-source.md#pi);
shared behavior is in [voice](../../user-guide/voice.md) and
[switches](../../user-guide/switches.md), and how the extension is built in
[hosts.md](../../architecture/hosts.md#pi).

## Install

| Route | Command | Notes |
| --- | --- | --- |
| Published package | `pi install npm:@amphionteam/amphionlive-pi` | After the one-time registry setup ([install](../install.md#pi)) |
| From source | `pi install ./harness/hosts/pi` | In a built checkout; a rebuild needs no reinstall |

Pi loads the extension at startup, so restart Pi after installing or updating it.

## Start a voice session

1. Sign in with `/login openai-codex`, unless a `frontend` section names another voice
   model ([voice frontends](../../user-guide/voice-frontends.md)).
   [Sign in from Pi](../install.md#sign-in-from-pi) lists every login it tries.
2. Optional, while voice is off: `/live devices` picks the microphone and speaker.
3. Run `/live` or press **Ctrl+Shift+L**. The status line shows `○ AmphionLive connecting…`,
   then `● AmphionLive` with a level meter and the voice model's name, and the first start of a
   session says how to mute, hang up and change settings. If voice cannot start,
   it shows `✕ AmphionLive unavailable` with the reason, and voice turns off
   ([troubleshooting](../troubleshooting.md)).
4. Speak. Real work becomes a task for Pi's coding agent in this session.
5. Press **Ctrl+C**, run `/live`, or press **Ctrl+Shift+L** again to stop. Voice also stops when the Pi
   session shuts down.

## Commands

Three commands and two shortcuts cover daily use, and **Tab** offers only the commands:

| Command | What it does |
| --- | --- |
| `/live`, **Ctrl+Shift+L** | Turn voice on or off |
| `/live mute`, **Ctrl+Shift+M** | [Mute](../../user-guide/switches.md#mute) the microphone, or unmute it |
| **F8**, or the key `AMPHIONLIVE_PTT_KEY` names | With push-to-talk on: hold to talk, tap to say one thing ([the talk key](../../user-guide/switches.md#the-talk-key-in-a-terminal)) |
| `/live setup` | Every other setting, in one Pi settings list (below) |

`/live setup` lists the switches, which change at once, then the settings, each of which
closes the list and opens its own dialog. Escape closes it.

| Row | What it does |
| --- | --- |
| Push-to-talk | [Push-to-talk](../../user-guide/switches.md#push-to-talk) with the talk key |
| Draft mode | [Draft mode](../../user-guide/switches.md#draft-mode) in Pi's editor |
| Agent notices | [Agent notices](../../user-guide/switches.md#agent-notices) with the `livecode_say` tool |
| Connect only when needed | [Stand by](../../user-guide/switches.md#connect-only-when-needed) until something is said |
| Typed input to voice | [Typed input](../../user-guide/switches.md#typed-input), images included |
| Keep after restart | [Keep the switches](../../user-guide/switches.md#remember) across Pi restarts |
| Microphone and speaker › | [Pick the devices](../../user-guide/switches.md#devices), while voice is off |
| Voice › | [Pick the voice](../../user-guide/switches.md#voice): one of the nine `gpt-live-1-codex` voices, or a configured frontend's |
| Voice model › | Show and edit the `frontend` while voice is off ([voice frontends](../../user-guide/voice-frontends.md)) |
| AmphionLive account › | Sign this computer in to (or out of) the AmphionLive account of the server the `amphionlive-1` front end runs on. See below |
| Developer options › | [Record voice sessions](../../user-guide/switches.md#recording-internal); export one past session, or `all`, as JSON; check AmphionLive-1.0's delegation mode; show the voice frontend in use |

Each of these also runs directly by name:
`/live start`, `stop`, `toggle`, `talk`, `unmute`, `status`, `devices`, `voice [name]`,
`config [field [value]]`, `login`, `logout`, `export`, `mode [qa|delegation]`, `qa`,
`delegation`, and each switch (`ptt`, `draft`, `text`, `notify`, `remember`, `record`)
with `on` or `off`, or alone to report its state.

### Signing in to an AmphionLive account

When the voice front end is AmphionLive on a server (`frontend.provider` `amphionlive-1`, `frontend.websocketUrl`
its address) and no API key is set, Pi uses your account there.

1. Run `/live login`. Pi shows a code and opens the server's approval page with the code filled in.
2. Approve it there while signed in. Pi keeps waiting in the background.
3. Once approved, the sign-in is saved in `account.json` beside your config, readable only by you.

The sign-in is per computer, so Claude Code, Codex CLI and DSH on the same computer use it too. Each voice start makes
a fresh access token from it; the refresh token rotates and is saved again. `/live logout` signs the computer out.

The browser client's **Settings → Agent backend → Sign in & launch** does it in one click:
- It opens Pi with `AMPHIONLIVE_AUTOSTART='login start'`. Pi signs in, then turns voice on once the code is approved.
- A page that is itself signed in to the same server approves the code by itself, so no approval page opens.

AmphionLive also gives Pi's coding agent two tools:

| Tool | What it does |
| --- | --- |
| `livecode_say` | Offered while notify is on. Says a `remind` or a `report` (the default) aloud while the agent works; connects voice when it is off |
| `slash_command` | Always offered. Runs an extension command such as `/live stop` without a turn, so you can ask the agent to turn voice off; `?` lists the commands |

## What you see

**Status line.** A state mark, a level meter for whichever side is audible, the state and
the voice model, from the moment voice starts connecting:
`● AmphionLive ▄ speaking · gpt-live-1-codex · working`.

| Mark and word | Meaning |
| --- | --- |
| `○ connecting…` | Voice is starting |
| `●` with a meter and no word | Listening |
| `● hearing`, `● speaking` | You are talking; the voice is talking |
| `▲ approval` | An approval waits for a spoken answer |
| `○ stopping…`, `○ choosing devices` | Voice is stopping; `/live devices` is open |
| `○ ended`, `✕ unavailable` | The session ended or could not start; the reason follows and also appears as a notice |

Then, when they apply: `Ctrl+Shift+M to mute` (microphone open), `mic muted · Ctrl+Shift+M
to unmute`, `hold F8 to talk` (push-to-talk, not talking; the key
shows in capitals), `talking` (key held) or `talking · F8 to stop` (after a tap),
`draft in the editor · Enter to send`, `working` (a task runs), and a short reason. An ended
or failed session leaves its line for 10 s. With agent notices on and voice off, the line
reads `○ AmphionLive standby`, with `F8 to talk` when push-to-talk is on.

**Captions and approval cards.** Above the editor, the last two lines of live speech: `›`
for you, `✦` for the voice. While an approval waits, a card takes their place: the risk,
the action, a short summary, `Say "approve" or "deny"`, and the time left.

**History.** Each exchange goes into the chat under a thin accent rule. Lines that repeat
what Pi shows (your request as sent, a result read aloud) and filler appear only when you
expand it, each with a note saying which it is. Dividers mark each session:
`✦ AmphionLive on · 14:02`, and `✦ AmphionLive off · 3m 12s · 4 exchanges` with the reason.

## Where files go

| What | Where | Override |
| --- | --- | --- |
| Settings, remembered switches, `draft.model`, saved memories, account sign-in, API keys | `~/.config/amphionlive/config.json`, `memories.json`, `account.json`, and `.env` beside it; a project's `.amphionlive.json` can hold the `frontend` | `AMPHIONLIVE_CONFIG` |
| Exchanges, session marks, voice log, agent setup, hidden transcript | The Pi session file | Where Pi keeps its sessions |
| Recordings (internal) | `~/.pi/agent/amphionlive-recordings/` | `AMPHIONLIVE_RECORD_DIR` |
| Exports (internal) | `~/.pi/agent/amphionlive-exports/` | None |
| Sessions `/live export` lists | `~/.pi/agent/sessions/` | `PI_CODING_AGENT_DIR` (its `sessions/`) |
| Diagnostics | Not kept | `AMPHIONLIVE_LOG`, a file path |
| Voice at startup | Off until `/live` | `AMPHIONLIVE_AUTOSTART=start` (or any `/live` action) runs it when the first interactive session starts; the browser client's **Settings → Agent backend → Launch** sets it, and **Sign in & launch** sets `login start` |

File formats are in [datasets](../../recording/datasets.md), the full list in
[configuration](../../reference/configuration.md#where-amphionlive-stores-data).

## Known limitations

- Voice answers only `pi:confirmation:v1` approvals from other Pi extensions; AmphionLive
  gates no tool itself ([approvals by voice](../../user-guide/voice.md#approvals-by-voice)).
- `/live export` always writes to `~/.pi/agent/amphionlive-exports/`, following neither
  `AMPHIONLIVE_EXPORT_DIR` nor `PI_CODING_AGENT_DIR`.
- `/live export all` is not an action: run `/live export` and pick `all`.
- Push-to-talk, `/live setup`, `/live devices` and `/live export` need Pi's interactive
  terminal; elsewhere they say so and do nothing.
- The talk key works only while Pi's terminal has focus; it is not a system-wide hotkey.

## Verified on

| Check | Pi version | Platform |
| --- | --- | --- |
| Voice sessions in a real terminal | Not recorded | Linux x64 (including WSL 2 with WSLg), macOS arm64 |

The package declares Pi `^1.1.0` as its peer. Native Windows is not supported.

# Switches

Switches change how a voice conversation behaves; each is described once here, for every
host, and [Differences by host](#differences-by-host) lists what varies.

In Pi and Claude Code, `/live setup` holds every switch; each also runs by name, such as
`/live ptt on`. In Codex CLI, invoke `$live` and ask for it in plain words ("ptt on"). DSH has its own, smaller set
([dsh.md](../get-started/hosts/dsh.md)). Without `on` or `off`, a switch shows its state. Keys and
variables are in [configuration.md](../reference/configuration.md), and timings with their
constants in
[voice-interaction.md](../architecture/voice-interaction.md#behavior-constants).

| Switch | Action | Default | Kept by `/live remember on` |
| --- | --- | --- | --- |
| Push-to-talk | `/live ptt on` / `off` | Off | Yes |
| Draft mode | `/live draft on` / `off` | Off | Yes |
| Agent notices | `/live notify on` / `off` | Off | Yes |
| Connect only when needed | `/live setup` only | Off | Yes |
| Typed input to voice | `/live text on` / `off` | On | Yes |
| Recording (internal) | `/live setup` → Developer options, or `/live record on` / `off` | Off | Yes |
| Keep after restart | `/live remember on` / `off` | Off | n/a |

`/live setup` lists these in this order, recording aside, and applies each change at once;
it needs an interactive session. Under them it opens the devices, the voice, the voice
model, the AmphionLive account and the developer options (recording, exports, AmphionLive-1.0's
mode, the frontend in use), each in its own dialog; Codex CLI's form has the switches
only. Devices, voice and mute are not kept.

## Push-to-talk

`/live ptt on` makes AmphionLive hear you only while you use the talk key, or after
`/live talk` in a host without one; off (the default), the microphone is open whenever
voice is on.

- **Hold** the key to talk; AmphionLive keeps listening 250 ms after release. **Tap** it to
  say one thing; tap again to stop early, or it stops after 8 s without speech.
  `/live talk` in Claude Code and `talk` in Codex CLI work like a tap.
- With voice off, the first press (or `/live talk`) starts voice. Replies and progress
  notes keep playing, and the voice model still decides when you have finished, so a long
  pause while you hold the key can get a reply.

### The talk key in a terminal

Pi reads **F8**, or the Pi key name `AMPHIONLIVE_PTT_KEY` sets before Pi starts, such as
`f9`; while push-to-talk is on, the key never reaches Pi's editor. DSH reads its own key
in the DSH window ([dsh.md](../get-started/hosts/dsh.md)).

| Terminal | A tap is | A hold ends |
| --- | --- | --- |
| With the Kitty keyboard protocol | A press under 500 ms | When the terminal reports the release |
| Without it | A press that starts no auto-repeat within 1.1 s | When auto-repeat stops for four repeat intervals (at least 200 ms) |

A key held for 60 s is let go, in case its release was missed. A modifier alone, such as
Right Ctrl, never reaches the terminal: remap it to F8 with a tool you trust, such as
AutoHotkey on Windows (`#HotIf WinActive("ahk_exe WindowsTerminal.exe")` then
`RCtrl::F8`), PowerToys Keyboard Manager, Karabiner-Elements on macOS, or keyd on Linux.
The remapped key must still auto-repeat F8, or every press counts as a tap.

## Draft mode

Speech recognition mangles identifiers, file names and commands, so `/live draft on` puts
a spoken request in the composer (Pi's editor, Claude Code's prompt) instead of sending
it. Only Pi and Claude Code have a composer AmphionLive can write to.

- A model cleans it up with the recent conversation as context (names and terms, filler
  words, false starts) unless you have edited it meanwhile. More speech joins the same
  draft.
- **Enter** sends it as the agent's task, and the voice reads out its result as usual.
  Saying "cancel", or clearing the composer, drops it and leaves a running task alone; the
  host's own stop drops it and stops the task. A correction passed on as an interrupt skips
  the draft.
- The draft stays until you send or drop it, even if draft mode is turned off; stopping
  voice leaves text you edited in place.

The cleanup model is Pi's session model or Claude Code's `haiku`, unless `draft.model`
names another ([configuration.md](../reference/configuration.md#draft)). If the cleanup
fails or does not look like a rewrite, the transcription stays as heard
([rules](../architecture/voice-interaction.md#draft-mode)). Cloud voice models are told
the request waits on screen, and say so in a few words; AmphionLive-1.0 is not told about drafts.

## Agent notices

`/live notify on` (off by default) lets the coding agent reach you by voice. Work you
typed is read out when it finishes or fails (spoken work is read out as always), and the
agent can call AmphionLive's say tool to remind you (`remind`) or report how the work stands
(`report`): `livecode_say` in Pi, `say` in Claude Code and Codex CLI
([when each offers it](../architecture/controller.md#agent-notices)).

- It waits until you stop talking and until an approval waiting for a spoken answer is
  answered. If voice cannot connect, it is shown on screen ("AmphionLive could not connect to
  say: …"), as are reminders and reports with AmphionLive-1.0, which cannot say them.
- Unless [connect only when needed](#connect-only-when-needed) is on, voice connects at
  once and stays connected, so the agent is heard within a second or two. AmphionLive sends
  silence while you are not talking, because the ChatGPT voice service closes a session
  that gets no audio for about 30 s.
- In an interactive host it also turns [push-to-talk](#push-to-talk) on, so the microphone
  is not heard until you talk. While no voice session runs, Pi and Claude Code show
  `○ AmphionLive standby`, with how to talk when push-to-talk is on.
- `notify off` stops the agent speaking on its own, not replies to you; it turns
  push-to-talk off only if `notify on` turned it on, and leaves a running session alone.

### Connect only when needed

This `/live setup` row (no action of its own) uses less voice time and does nothing while
agent notices are off. With notices on, voice stands by, with the standby status, and
connects when the agent has something to say or you use the talk key or `/live talk`; it
starts speaking a few seconds later than a connected session would.

A session opened this way disconnects after 30 s in which nobody talks, the voice is
silent and no voice task or approval waits; one from `/live start` stays connected until
you stop it.

## Typed input

`/live text on` (the default) sends what you type while voice is on to a voice model that
reads typed input: only AmphionLive-1.0 in delegation mode
([details](voice.md#typed-text-pastes-and-images)). With the cloud voice models, typed
text goes to the coding agent whatever this switch says. `/live text off` sends it
straight to the agent, and `/live text` shows which is on.

## Remember

Switches reset when the host restarts. `/live remember on` keeps the current values of
notify, ptt, draft, text, record and connect only when needed, and every later change, in
the `switches` section of your own config file (`AMPHIONLIVE_CONFIG`, by default
`~/.config/amphionlive/config.json`), never a project's `.amphionlive.json`, so a repository
cannot turn recording on.

A kept switch never starts voice by itself: push-to-talk waits for the talk key, and agent
notices stand by. `/live remember off` removes the section, and `/live remember` shows
whether switches are kept and in which file. Pi, Claude Code, Codex CLI and DSH share the
file, which also holds `draft.model`; DSH keeps push-to-talk, typed input, recording and its
pet or plain mode, and leaves the switches it lacks as another host wrote them.

## Devices

`/live setup` → Microphone and speaker (or `/live devices`) picks the microphone, then the speaker, from lists that start with
**System default**. It works only while voice is off, needs an interactive session, and
keeps the choice until the host restarts (in Codex CLI, until the session ends), in no
file.

A PulseAudio monitor source is marked "(what a speaker plays, not a microphone)": as the
microphone, voice hears itself. A chosen device that is gone when voice starts falls back
to the system default for that side, and AmphionLive says so. One that disappears mid-session
is reopened up to 3 times, 500 ms apart, before the session ends; a recorded session ends
at once.

## Voice

`/live voice` changes the voice the voice model speaks with, until the host restarts (in
Codex CLI, until the session ends). The config file keeps its own `voice`, which
`/live config voice` changes ([voice-frontends.md](voice-frontends.md)).

- **ChatGPT voice login** (no `frontend` configured): a bare `/live voice` lists the nine
  `gpt-live-1-codex` voices (arbor, breeze, cove, ember, juniper, maple, sol, spruce,
  vale; cove by default), and `/live voice <name>` picks one; either starts a new voice
  session with it, ending the running one or turning voice on. `/live config voice` is
  for a configured frontend: on the login it writes a `frontend` section, which switches
  to the default configured frontend. DSH's `/live voice` offers the nine voices whatever
  the frontend, but only the ChatGPT voice login speaks with the pick
  ([dsh.md](../get-started/hosts/dsh.md#devices-and-voice)).
- **Configured frontend:** `/live voice <name>` starts a new voice session with that
  voice, ending the running one or turning voice on. A bare `/live voice` lists AmphionLive-1.0's
  voices (serena, vivian, sohee, ono_anna, ryan), or shows the current voice of other
  frontends.

## Mute

`/live mute` mutes the microphone while voice stays on, and again unmutes it (`/live
unmute` only unmutes); in Pi and DSH, **Ctrl+Shift+M** toggles it (in DSH, while its window has focus, or from the
pet's menu), and in Codex CLI you ask for `mute` or `unmute`. It works
only while voice is on, every new session starts unmuted, and it applies on top of
push-to-talk. While muted the voice model does not hear you and you cannot barge in;
replies keep playing. In Pi and Claude Code the status line names the way to mute while
the microphone is open and the way to unmute while it is muted.

## Recording (internal)

`/live record on` records every voice session started after it as a dataset for training
voice models, until `/live record off`; `off` still finishes recording the current
session. When a recorded session stops, AmphionLive writes and reports the dataset
(`sessions.jsonl` and two FLAC files per segment of up to 120 s), then reports the session
export (`<recording-id>.json`) in a second message.

On real devices only a WebRTC frontend records audio: the ChatGPT voice login, or
`openai-realtime` with `"transport": "webrtc"`. With AmphionLive-1.0 or any
`"transport": "websocket"` setup, nothing is recorded: DSH says "This voice session is not
recorded" when the session starts and its voice window's record button reads "Not recorded";
the other hosts end the session with "Nothing was recorded."
([datasets.md](../recording/datasets.md#what-can-be-recorded)). Recordings go to
`AMPHIONLIVE_RECORD_DIR`, by default under the host's data directory (each host page's "Where
files go"). `/live export` (internal) writes a past session to JSON
([features.md](features.md) per host); layout, formats and write failures are in
[datasets.md](../recording/datasets.md).

## Differences by host

| Switch | Pi | Claude Code | Codex CLI | DSH |
| --- | --- | --- | --- | --- |
| Push-to-talk | Hold or tap **F8** (`AMPHIONLIVE_PTT_KEY`) | `/live talk` says one thing | Ask for `talk` to say one thing | Hold or tap **F8** while the DSH window has focus (`AMPHIONLIVE_PTT_KEY`: `F1` to `F12`); also the mic button |
| Draft mode | In the editor | In the prompt | No: `draft on` is refused, and a kept `draft on` blocks `start`, `toggle` and `talk` until `draft off` | No |
| Agent notices | `livecode_say` tool | `say` tool | `say` tool; each tool used by typed work is also spoken as `Using tool: <name>` | No |
| Connect only when needed | Yes, with a standby status line | Yes, with a standby status line above the prompt | Yes, without a status display | No |
| Typed input | Text and images from the editor | Text from the prompt | Only text and images you ask AmphionLive to pass on | Plain text from the composer |
| Remember | Yes | Yes | Yes | No: push-to-talk and recording reset when DSH or the plugin restarts |
| `/live setup` | A list | A list in a pane | A form without draft mode; needs MCP elicitation | No |
| Devices | `/live devices` | `/live devices`, in a pane | With MCP elicitation; otherwise the system defaults | `/live devices` or the voice window, while voice is off |
| Voice | Configured frontend only | Configured frontend only | Configured frontend only | The nine `gpt-live-1-codex` voices, whatever the frontend |
| Mute | `/live mute`, **Ctrl+Shift+M** | `/live mute` | Ask for `mute` | `/live mute`, **Ctrl+Shift+M**, the pet's menu |
| Recording (internal) | Yes | Yes | Yes | Yes, also from the voice window |

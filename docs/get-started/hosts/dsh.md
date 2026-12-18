# AmphionLive in DSH

AmphionLive adds voice to DSH (DeepSeek Harness), the desktop app: you talk to a desktop pet
or a floating voice window, and what you ask goes to the coding agent in the DSH
conversation. Install it with [install](../install.md#dsh) or
[from source](../from-source.md#dsh); shared behavior is in
[voice](../../user-guide/voice.md) and [switches](../../user-guide/switches.md), how the plugin
is built in [hosts.md](../../architecture/hosts.md#dsh-its-own-controller), and a third-party
pet can drive it through the [DSH pet API](../../reference/dsh-pet-api.md). AmphionLive loads as
a profile bundle, never modifies the DSH app, and has its own, smaller set of `/live`
actions in DSH.

## Install

| Route | How | Notes |
| --- | --- | --- |
| Published package | Add `@amphionteam/amphionlive-dsh` under the name `amphionlive-dsh` with DSH's own `dsh plugin` command, after the one-time registry setup | The pet's first start downloads Electron's runtime ([install](../install.md#dsh)) |
| From source | `./scripts/install.sh --host dsh` builds the workspace and adds `harness/hosts/dsh` with the same command | Rebuild after every pull, then quit DSH fully and reopen it |

DSH's own command installs AmphionLive as DSH's Plugins page would, and DSH can stay open:
the page then lists it as AmphionLive, with the pet's face as its icon, and can turn it off.


https://github.com/user-attachments/assets/30846de2-55c7-4b0e-b183-b1f7554a24bd


## Start a voice session

1. Choose a voice model, or use the default ChatGPT voice login
   ([voice frontends](../../user-guide/voice-frontends.md)). You can switch and configure
   voice models directly in **DSH Settings → AmphionLive**, in the pet/voice window's
   **Voice model** panel, or with `/live model` and `/live config` — including hosted
   AmphionLive-1.0 (`live.amphiondev.com`), local AmphionLive-1.0, Qwen Audio Realtime,
   and OpenAI or Azure Realtime. If you keep the default GPT Live (Codex) model, DSH has
   no ChatGPT sign-in of its own: install the Codex CLI first if needed
   (`npm install -g @openai/codex`) and sign in with file-backed storage, because
   AmphionLive reads the Codex CLI login file, never the system keyring, and a DeepSeek
   login does not replace it
   ([Sign in for Claude Code, Codex CLI and DSH](../install.md#sign-in-for-claude-code-codex-cli-and-dsh)).
2. Open a conversation. The pet appears on the desktop and a microphone button in the
   message box. Nothing listens until you start voice.
3. Optional, while voice is off: pick devices with `/live devices` and a voice with
   `/live voice`, or with the voice window's buttons.
4. Click the pet, click the microphone button, or run `/live`. Allow microphone access if
   the system asks. DSH's Trajectory tab shows `AmphionLive voice started`.
5. Say "What files are in this folder?" The reply shows in a speech bubble above the pet
   while you hear it, and the coding agent's work appears in the conversation.
6. Press **Ctrl+C** in the active conversation or its voice window, click the pet again, or run `/live stop` to hang up. Outside macOS, Ctrl+C with text selected copies it instead, as it does without AmphionLive. The Trajectory tab shows
   `AmphionLive voice ended · <n> exchanges · <s>s`.

One conversation, one voice: voice belongs to the conversation you have open. Selecting
another conversation while voice is on stops it in the old one and starts it in the new
one, with that conversation and its workspace; the pet follows too. With two DSH windows
on different conversations, the one that last opened or reconnected its conversation has
voice. Minimizing DSH keeps voice and the pet; quitting DSH ends both.

The pet's first start downloads Electron's runtime; in a checkout,
`pnpm --filter @amphionlive/host-dsh exec install-electron` fetches it ahead, and a failed download
names the command to run ([troubleshooting](../troubleshooting.md#dsh)). A
crashed pet comes back after 1 s, then after waits that double up to 30 s; the wait starts
again at 1 s only once a pet has run for 60 s. It never starts voice by itself.

## Commands

| Command | What it does |
| --- | --- |
| `/live`, `/live toggle` | Start voice in this conversation; if voice is on in any conversation, stop it |
| `/live start` | Start voice in this conversation; refused while voice is on in another one |
| `/live stop` | Stop voice, whichever conversation started it |
| `/live model`, `/live model <preset>` | Pick or switch the active voice model preset (`amphionlive`, `codex`, `amphionlive-local`, `openai`, `qwen`, `azure`) |
| `/live config`, `/live config <field> <value>` | Show or update the active voice frontend settings (endpoint, model, voice, API key, and so on) |
| `/live mode`, `/live mode pet` / `plain` | Show the presentation mode, or switch between the pet and the voice window, which also undoes `/live surface external`; voice keeps running |
| `/live mute` / `unmute` | Stop or restore the microphone while voice stays on, as in Pi; **Ctrl+Shift+M** toggles it while the DSH window has focus, and so does the pet's menu. Each voice session starts unmuted |
| `/live ptt`, `/live ptt on` / `off` | Show whether push-to-talk is on and the talk key; turn [push-to-talk](#push-to-talk) on, or go back to the open microphone |
| `/live text`, `/live text on` / `off` | Show or switch [typed input](../../user-guide/voice.md#typed-text-pastes-and-images). By default, AmphionLive-1.0 delegation mode receives plain text from the DSH composer and can delegate the full paste. Messages with attachments follow DSH’s usual path. |
| `/live devices` | Pick the microphone, then the speaker, in a DSH question; voice must be off |
| `/live voice` | Pick the voice for later sessions; voice must be off |
| `/live login`, `/live logout` | Sign this computer in to (or out of) the AmphionLive account of the server the `amphionlive-1` front end runs on, as in [Pi](pi.md#signing-in-to-an-amphionlive-account); the approval page opens, and the result arrives as a AmphionLive notice |
| `/live record` / `on` / `off` | Show or switch recording (internal) |
| `/live remember`, `/live remember on` / `off` | Show whether the switches are kept, or [keep](../../user-guide/switches.md#remember) push-to-talk, typed input, recording and the mode across DSH restarts; off resets them on the next start |
| `/live export` / `current` / `all` / `<session-id>` | Export AmphionLive conversations (internal) |
| `/live surface external` / `builtin` | Hide AmphionLive's pet and window for an [external pet](../../reference/dsh-pet-api.md), or bring them back |

Any other action, such as `draft`, `notify`, `setup` or `status`, is refused as
unknown.

### Desktop and message-box controls

| Control | What it does |
| --- | --- |
| Click the pet | Off: start voice, with push-to-talk off. Connecting: cancel. On: stop voice |
| Drag the pet | Move it (a press that moves 6 pixels or more is a drag); the position is kept |
| Right-click the pet or the voice window | The menu below |
| Voice window footer | **Start voice** / **Stop voice** (starting turns push-to-talk off). **Audio devices** and **Pick voice** are available while voice is off. **Voice model** (also reachable from the header model chip) opens the inline voice model configuration sheet. **Record** applies from the next session |
| **Back to pet**, or closing the voice window | Back to pet mode; voice keeps running |
| Microphone button | Off: start voice here, keeping the push-to-talk setting. Connecting: cancel. On: switch between the open microphone and push-to-talk, without stopping voice. While voice moves to this conversation, after you selected it: open the one it is leaving |

The menu offers **Start voice**, **Cancel connecting**, **Switch to continuous listening**
(which turns push-to-talk off), or **Stop voice** as the state allows, plus **Voice model…**
to open the voice model configuration sheet. Use **Switch to voice
window** or **Switch to pet** to change modes. With voice off, the pet's menu also offers
**Hide pet**. Bring it back with **Show pet** in the tray icon's menu, `/live mode pet`,
or by starting voice. If you start voice before a voice model or credential is set up,
the pet's dialog offers a **Configure voice model…** button that opens the voice model sheet directly.

AmphionLive also puts an icon, the pet's face, in the Windows notification area (the macOS
menu bar). Clicking it on Windows shows the pet, or the voice window in plain mode; its
menu, opened with a right-click (a click on macOS), has the same voice actions and
presentation choices as the pet's.

The pet, the voice window, the tray icon and the voice controls in DSH show the product
name AmphionLive. Commands, their replies and notices keep AmphionLive, as in Pi: the command
is still `/live`.

The device and voice buttons ask in DSH, without a time limit; cancelling keeps the current
choice and shows no error, and a pick adds a notice naming the devices or voice. AmphionLive
keeps the whole pet inside the nearest display's work area at startup, after a drag, and
when a display is added, removed or resized; only a drag saves its position, so a monitor
that comes back gets the pet back. Errors appear in a dialog that does not stop the pet.

The pet starts beside the conversation's voice controls and never holds them back: on the
first start it downloads Electron's runtime, for up to 10 minutes, while the microphone
button already works. A failed start is retried, from 1 s doubling to 30 s.

### Push-to-talk

Hold and tap work as in [switches.md](../../user-guide/switches.md#push-to-talk). In DSH:

- It is off by default. `/live ptt on`, or the microphone button while voice is on, turns
  it on. Starting voice from the pet or the voice window turns it off, with a notice only
  when it was on; `/live`, `/live start` and the microphone button keep it.
- The key is **F8** while the DSH window has keyboard focus, in either mode, also while you
  type in the message box; it is not a system-wide hotkey. It works in the conversation
  that owns voice, or in any one while voice is off, and not while voice starts or stops.
- With **Ctrl**, **Shift**, **Alt** or **Meta** held, or while an input method is
  composing, the key does nothing for AmphionLive.
- A press of 500 ms or longer is a hold; a shorter one is a tap.
- With voice off, the key starts voice: a key still held when startup finishes opens
  input, a finished tap opens one utterance, and a long hold released before then leaves
  input closed.
- Losing window focus, hiding or leaving the page cancels a key still held down, at once
  and without the tail; an utterance opened by a tap keeps listening. Changing
  conversation cancels either, and the next conversation does not inherit it.
- On a Mac keyboard **F8** is the play/pause media key by default: press **fn**+**F8**, or
  turn on *Use F1, F2, etc. keys as standard function keys* in System Settings.
- `AMPHIONLIVE_PTT_KEY` takes `F1` through `F12` in any case (`f9` works), from the
  environment DSH starts with; any other value keeps **F8** and logs a warning. The key is
  parsed in `harness/hosts/dsh/src/voice-runtime.ts`; the microphone button's tooltip
  shows it.

### Devices and voice

- `/live devices` asks "Select microphone", then "Select speaker", each starting with
  **System default**. While voice is on it answers "Stop AmphionLive voice before picking
  devices." A device gone at start falls back to the system default with a warning, and an
  unreadable device list fails the start.
- `/live voice` asks "Select voice" with the voices matching the active frontend: the
  AmphionLive-1.0 reference voices (`serena`, `vivian`, `sohee`, `ono_anna`, `ryan`), the
  nine `gpt-live-1-codex` voices (`AMPHIONLIVE_VOICES`; `cove` without a pick,
  `DEFAULT_VOICE`, both in `harness/core/src/orchestrator.ts`), or the OpenAI / Qwen
  Realtime voices. The pick applies to later sessions (and updates the active frontend's
  voice when a custom frontend is configured) and is refused while voice is on
  ("Stop AmphionLive voice before picking a voice.").

### Recording and export (internal)

Recording and export work as in [switches.md](../../user-guide/switches.md#recording-internal)
and [datasets.md](../../recording/datasets.md#export-sessions), which also describes the extra
`<id>.dsh-session.jsonl` native log DSH writes. The voice window's record button sets the
same switch as `/live record on`, and shows what it does: "Recording" while a session is
being recorded, "Record: on" when the switch is on for the next session, and "Not recorded"
for a running session whose voice model is not recorded (AmphionLive-1.0, any WebSocket
frontend), which DSH also says when the session starts. `/live export` asks in a DSH question for
"All AmphionLive sessions" or a conversation that used AmphionLive, labeled
`<working directory> · <session id>`; `current`, `all` or a session id export without
asking.

## What you see

**Pet mode** (the default). The pet floats above other windows, on every desktop and over
full-screen apps, without a Dock or taskbar entry. It looks idle while voice is off or
listening, and changes for hearing you, speaking, a running task and a pending approval.
While voice is on, a label under it shows the state (**Hearing you**, **Speaking**,
**Working**, **Needs your OK**, or **Hold F8 to talk** with push-to-talk). A ring at
its feet takes the state's color. With voice off, the label appears only on hover.
A speech bubble above it (below it near the top of the screen) shows the latest 90
characters of the voice model's words as it speaks them, for 12 s after the speech ends;
it clears when voice stops or the conversation changes, and never takes focus or clicks.

**Plain mode.** The voice window replaces the pet and, like it, floats above other windows on
every desktop and over full-screen apps, full-screen DSH included. It follows
the system's light or dark appearance. Under the pet's face and the conversation's title,
a status card shows the voice state with a waveform and how to talk now. It also shows the bound
conversation's title, with its id under **Session**; the conversation, your
lines as **You** and its lines as **AmphionLive**, with live captions and
**Load earlier**; warnings, errors and approvals as rows, with
a pending approval as a card with its tool, summary and the words to answer it; and the
[footer buttons](#desktop-and-message-box-controls).

**Microphone button.** It follows DSH's language (English or Chinese). Its icon is filled
while voice is on with the open microphone, and with push-to-talk only while you hold the
key or a tapped utterance is open. Its tooltip gives the state and, with push-to-talk on,
"Hold F8 to talk · Tap to say one turn". After a failed command it turns red with the
reason in its tooltip, until voice changes state; while voice is connecting it cancels,
even before the start command returns. If the host stops answering, the button shows the
voice state as syncing and reconnects by itself.

The pet, its menu and the voice window follow the AmphionLive interface language instead:
`AMPHIONLIVE_LANGUAGE`, else `language` in the [user config](../../reference/configuration.md),
else the system locale, English when none is English or Chinese. It is read when the pet
starts.

**The conversation.** Voice starts with the conversation so far, without what DSH adds for
the agent (workspace instructions, runtime context, skill lists), and is told the
conversation's workspace, the directory you picked for it or its latest change. So "look
at my code" goes to the agent in that workspace. AmphionLive-1.0 starts each session without either.
A delegated request appears as your message, worded as the voice model handed it on with the
text you pasted in place, and the agent works on it as usual. The recent call transcript it is
based on, and any earlier paste it does not name, go to the agent just before it, as a folded
**Voice call context** row; while another turn is running, a new task
carries that transcript in its own message instead, so no other turn reads it. The spoken
exchange reaches the agent as context (`User: …` and `AmphionLive: …` lines) without starting
a turn. `/live` rows render as nothing. Other
conversations see only that voice is on elsewhere, never its captions, exchanges or
approvals.

**The Trajectory tab.** AmphionLive rows: each exchange, the `AmphionLive voice started` and
`AmphionLive voice ended` marks, `Approval asked by voice: …` and how it was settled
(allowed once, rejected, cancelled, or left to DSH's prompt),
`AmphionLive info|warning|error: …` notices (the exchanges handed to the agent among them),
mode, push-to-talk and recording changes, and export reports. `/live devices`,
`/live voice` and the reply to an unknown action get no row.

**Approvals.** With a cloud voice model, an approval is asked by voice and goes to DSH's
own prompt after 60 s without a spoken answer, and the Trajectory row says so. With
AmphionLive-1.0 it stays in DSH's prompt
([approvals by voice](../../user-guide/voice.md#approvals-by-voice)).

## Where files go

| What | Where | Override |
| --- | --- | --- |
| Settings | `.amphionlive.json` in the DSH app's working directory, else `~/.config/amphionlive/config.json` | `AMPHIONLIVE_CONFIG` |
| Saved memories | `memories.json` beside your own config file, by default `~/.config/amphionlive/memories.json` | `AMPHIONLIVE_CONFIG` |
| ChatGPT voice login, read and renewed in place | `~/.codex/auth.json` | `CODEX_HOME` |
| Each agent model request, with a pointer to its reply, and the voice log, recording on or not | Hidden `/live-export-log` rows in the conversation's own DSH session log | None |
| Recordings (internal) | `$DSH_HOME/amphionlive-recordings/`, else `~/.dsh/amphionlive-recordings/` | `AMPHIONLIVE_RECORD_DIR` |
| Raw audio of a recording, until its export succeeds | `raw/<UTC stamp>_<uuid>/` in the recording directory | Follows `AMPHIONLIVE_RECORD_DIR` |
| Exports (internal) | `$DSH_HOME/amphionlive-exports/`, else `~/.dsh/amphionlive-exports/` | `AMPHIONLIVE_EXPORT_DIR` |
| Pet position and the pet's Electron data | `$DSH_HOME/amphionlive-desktop/`, else `~/.dsh/amphionlive-desktop/` (`position.json`, `electron/`) | None |
| Push-to-talk, typed input, recording and mode, after `/live remember on` | The `switches` section of your own config file, by default `~/.config/amphionlive/config.json`, shared with the other hosts | `AMPHIONLIVE_CONFIG` |
| Devices, voice, surface; the switches above while remember is off | In memory only | None |
| Diagnostics | Not kept | `AMPHIONLIVE_LOG`, a file path |

`AMPHIONLIVE_RECORD_DIR` and `AMPHIONLIVE_EXPORT_DIR` expand `~`, and a relative path is taken
from your home folder, since DSH started from the Dock runs in `/`.

Set variables in the environment DSH starts with: an app started from the desktop does
not inherit them from your terminal. `DSH_HOME` moves the recordings, the exports and the
pet's folder, so two apps built on DSH, each with its own home, keep them apart. The full
list is in [configuration](../../reference/configuration.md#where-amphionlive-stores-data).

On Windows, `~` is your user folder (`%USERPROFILE%`). To keep a variable for DSH however you
start it, set it for your user in PowerShell, then quit DSH fully and start it again:

```powershell
[Environment]::SetEnvironmentVariable('AMPHIONLIVE_LOG', "$env:USERPROFILE\.dsh\amphionlive.log", 'User')
```

## Known limitations

- No draft mode, agent notices, `/live setup` or `/live status`.
- AmphionLive-1.0 always uses delegation in DSH. For voice-only Q&A, use the
  [browser client](web.md#run-it).
- With push-to-talk on, the talk key starts voice.
- **F8** does nothing while DSH is minimized or the pet or the voice window has focus.
- Devices, the voice, mute and `/live surface` are lost when DSH or the plugin restarts,
  and so are push-to-talk, typed input, recording and the mode unless
  `/live remember on` keeps them.
- No pet or voice window without the DSH desktop app (the DSH Web profile in a browser).
- On Windows, a Bluetooth headset's microphone in hands-free mode (16 kHz) marks its audio
  as discontinuous several times a second. AmphionLive keeps the session and counts these as
  glitches in the diagnostic log; a wired or built-in microphone has none.

## Verified on

| Platform | DSH | Status |
| --- | --- | --- |
| macOS arm64 | DSH desktop 0.2.0-rc.2 and 0.2.1-rc.2 | Verified in the official app; on 0.2.1-rc.2, only that a source install loads with DSH's own typert protocol and starts the pet. The menu-bar icon, the pet's face as the icon and the AmphionLive name not checked yet |
| Windows x64 | DSH desktop 0.2.2-rc.5 | Verified in the official app from a source install: voice, a delegated task with a spoken result, barge-in, the pet and the voice window; **F8** push-to-talk not checked |
| Linux x64 | DSH desktop | Expected to work, not verified |
| macOS x64 | Any | Not supported: no audio sidecar package |

AmphionLive runs in DSH 0.2.0-rc.2 or newer, the `engines.dsh` floor in its `package.json`.
It brings no copy of DSH's own modules: Cordis and the typert protocol are peer
dependencies that DSH resolves to the copies it ships, so a newer DSH needs no new AmphionLive
release. An older DSH skips the bundle at startup, and `/live` is missing;
`./scripts/install.sh --host dsh` checks the version first.

The DSH package includes the audio sidecar for Linux x64, macOS arm64 and Windows x64.

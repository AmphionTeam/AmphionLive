# Features by host

These tables compare the agent plugins for Pi, DSH, Claude Code and Codex CLI.

The [browser](../get-started/hosts/web.md) supports voice chat, delegation and spoken navigation of the About page.
[Desktop for macOS](../get-started/hosts/desktop.md) has its own controls for on-screen
replies, direct actions, optional visual tasks and offline practice.

How each feature behaves is described once, in [voice.md](voice.md) and
[switches.md](switches.md). Each host's commands, screens, files and the versions it was
verified on are on its page: [Pi](../get-started/hosts/pi.md), [DSH](../get-started/hosts/dsh.md),
[Claude Code](../get-started/hosts/claude-code.md), [Codex CLI](../get-started/hosts/codex-cli.md).

The tables describe the source on `main`. The published 0.1.0 packages predate several
rows, among them draft mode, saved memories and the Codex CLI plugin
([install.md](../get-started/install.md) lists what 0.1.0 lacks); the Codex CLI plugin is
published from 0.2.2.

"Yes" means supported. "No" means not yet: a feature that lands in one host stays "No" in
the others until it is ported. "n/a" means it does not apply. Rows marked (internal) are
lab features.

## Keeping these tables current

A pull request that adds, removes or changes a feature in any host updates these tables in
every column it affects, and checks [switches.md](switches.md#differences-by-host) and the
host page too.

## Voice session

| Feature | Pi | DSH | Claude Code | Codex CLI |
| --- | --- | --- | --- | --- |
| Turn voice on and off | `/live`, `/live start`, `/live stop` | `/live`, `/live start`, `/live stop`, the pet, the mic button | `/live`, `/live start`, `/live stop` | `$live`, then ask to start or stop |
| Keyboard shortcut to toggle voice | **Ctrl+Shift+L** | No | No | No |
| Mute (`/live mute`, `/live unmute`) | Yes, also **Ctrl+Shift+M** | Yes, also **Ctrl+Shift+M** and the pet's menu | Yes | Yes |
| Push-to-talk (`/live ptt on` / `off`) | Yes | Yes, also the mic button | Yes | Yes |
| Talk with push-to-talk on | Hold or tap **F8** | Hold or tap **F8** in the DSH window | `/live talk`, one utterance | Ask to `talk`, one utterance |
| Talk key set by `AMPHIONLIVE_PTT_KEY` | Any Pi key name | `F1` to `F12` | n/a | n/a |
| Microphone and speaker picker (`/live devices`) | Yes | Yes, also in the voice window | Yes | With MCP elicitation |
| Devices kept across restarts | No | No | No | No |
| Fall back to the system default when a chosen device is gone | Yes | Yes | Yes | Yes |
| Choose the voice model (`frontend` in the config) | Yes | Yes | Yes | Yes |
| [Interrupt queued speech and let short endings finish](voice.md#barge-in) with AmphionLive-1.0 playback feedback | Yes | Yes | Yes | Yes |
| [Use Silero speech detection](../../mac/README.md#diagnosing-a-missed-interruption) with native or MLX AmphionLive-1.0 serving | Yes | Yes | Yes | Yes |
| Receive ongoing speech during tool generation with the [AmphionLive-1.0 live server](../architecture/frontends.md#playback-feedback) | Yes | Yes | Yes | Yes |
| [Fade out and back in when speech runs dry](voice.md#barge-in) | Yes | Yes | Yes | Yes |
| Show or edit the frontend (`/live status`, `/live config`) | Yes | `/live model`, `/live config`, DSH Settings and the voice window (no `/live status`) | Yes | Yes |
| Sign in to the AmphionLive account of a voice server (`/live login`, `/live logout`) | Yes | Yes | Yes | Yes |
| Pick a voice (`/live voice`) | The nine `gpt-live-1-codex` voices, or a configured frontend's | The nine `gpt-live-1-codex` voices, or the active frontend's | The nine `gpt-live-1-codex` voices, or a configured frontend's | The nine `gpt-live-1-codex` voices, or a configured frontend's |
| AmphionLive-1.0 task delegation | Yes | Yes | Yes | Yes |
| [Use Qwen ASR for spoken tasks](../../model_serving/README.md#qwen-asr-for-spoken-delegation-text) with a configured native GPU server | Yes | Yes | Yes | Yes |
| Switch to voice-only Q&A in the coding host | No | No | No | No |
| Interface language (English or Chinese) | `language` in the config or `AMPHIONLIVE_LANGUAGE`, else the system locale | The voice controls follow the DSH app's language; the pet and the `/live remember` notices follow `language` | Like Pi; the mod's own buttons follow it once the host has started | Like Pi: notices and MCP forms |

All four hosts [steer by default](voice-frontends.md#amphionlive-10) with every
AmphionLive-1.0 model size. A generated `cancel` or `interrupt` alone cannot stop a task.

For voice-only Q&A, use the [browser client](../get-started/hosts/web.md#run-it).
Devices last until the host restarts (in Codex CLI, until the session ends); see
[switches.md](switches.md#devices).

All four hosts use the new configuration path on a fresh install and can read an existing
configuration at the earlier path. [Configuration lookup order](../reference/configuration.md#config-files-and-lookup-order)

The browser client remembers the choice made with its **Language** switch ([configuration.md](../reference/configuration.md#language)
describes the `language` key the other hosts read).

## Switches

| Feature | Pi | DSH | Claude Code | Codex CLI |
| --- | --- | --- | --- | --- |
| Draft mode (`/live draft on` / `off`) | Yes, in the editor | No | Yes, in the prompt | No |
| Agent notices (`/live notify on` / `off`) | Yes, `livecode_say` tool | No | Yes, `say` tool | Yes, `say` tool |
| Connect only when needed | Yes | No | Yes | Yes |
| Typed input to a voice model that reads it (`/live text`) | Text and images | Plain text from the composer | Text only | Text and images you ask AmphionLive to pass on |
| All switches in one list (`/live setup`) | Yes | No | Yes | As an MCP form, without draft mode |
| Keep the switches across restarts (`/live remember`) | Yes | Push-to-talk, typed input, recording and the pet or plain mode | Yes | Yes |

## Conversation

| Feature | Pi | DSH | Claude Code | Codex CLI |
| --- | --- | --- | --- | --- |
| Delegate requests to the coding agent word for word | Yes | Yes | Yes | Yes |
| Keep the voice conversation active between tasks without a typed prompt | Yes | Yes | Yes | Yes, through the Stop hook while voice is running |
| Show substantive task results in host output before the spoken result | Yes | Yes | Yes | Yes |
| Steer, interrupt or cancel a running task by voice | Yes | Yes | Yes | Yes, between tool calls |
| Spoken progress notes during long tasks | Yes | Yes | Yes | Yes |
| [Replace pending progress with a quick result](voice.md#progress-notes-and-results) with AmphionLive-1.0 | Yes | Yes | Yes | Yes |
| Answer approval requests by voice (cloud voice models) | Yes | Yes | No: its own dialog | No: its own dialog |
| Barge-in: the voice stops when you talk | Yes | Yes | Yes | Yes |
| A delegated host command (starting with `/`) runs as a command | Extension commands; prompt templates and skills become tasks | DSH commands | Built-in, plugin and MCP commands; skills and your own commands become tasks | AmphionLive's own actions only |
| [Saved memories](voice.md#saved-memories) in delegation mode (voice edits require `--memory-tool` on the server) | Yes | Yes | Yes | Yes |
| Voice transcript added to the agent's conversation when voice stops | Yes, as a hidden message | Yes | Yes | No |
| Recent call transcript attached to each delegated task | Yes | Yes | Yes | Yes |

Voice history includes the turns transcribed by your frontend. AmphionLive-1
serving needs user ASR enabled to include what you said.

## What you see

| Feature | Pi | DSH | Claude Code | Codex CLI |
| --- | --- | --- | --- | --- |
| Live captions | Above the input box | Speech bubble above the pet; full text in the voice window | In the status line above the prompt | None; each AmphionLive tool result carries the current caption |
| Voice exchange history | In the chat | In the voice window, paged | In the chat, as rows under the AmphionLive plugin name | In the chat, as Codex CLI relays the `listen` results |
| Voice state | Status line | Pet animation; details in the voice window | Status line above the prompt | In every AmphionLive tool result; ask for it |
| Animated desktop pet with a speech bubble | n/a | Yes | n/a | n/a |
| Pet mode or the character-free Plain mode | n/a | The pet's menu, the window button, or `/live mode pet` / `plain` | n/a | n/a |
| API for an existing third-party pet | n/a | `amphionlive-dsh/pet-api` (experimental; [dsh-pet-api.md](../reference/dsh-pet-api.md)) | n/a | n/a |

## Lab (internal)

| Feature | Pi | DSH | Claude Code | Codex CLI |
| --- | --- | --- | --- | --- |
| Record sessions as a dataset (`/live record on` / `off`) | Yes | Yes | Yes | Yes |
| Export a past session (`/live export`) | One session or all | Current, all, or by session ID | One session or all | The current session |
| Voice and agent fine-tuning JSONL in exports | Yes | Yes | Yes | Yes |
| Copy of the host's own session log beside the export | No | Yes, `<session-id>.dsh-session.jsonl` (`<recording-id>` for a recording) | No | No |

The Pi, Claude Code and Codex CLI exports read the host's own session log into the export
JSON; only DSH also writes a copy of it.

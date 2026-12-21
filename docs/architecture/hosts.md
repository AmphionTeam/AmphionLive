# Hosts and the adapter contract

A host plugs into AmphionLive through its adapter, which implements core's `HarnessAdapter`
contract; this page has that contract and how Pi, Claude Code, Codex CLI and DSH each meet
it. What `/live` adds on top is in [controller.md](controller.md), the hand-off between the
two models in [voice-interaction.md](voice-interaction.md), and what users see on each host
page under `docs/get-started/hosts/`, starting with [hosts/pi.md](../get-started/hosts/pi.md).

```text
host events and UI <-> adapter (HarnessAdapter, ControlledHarness) <-> core and the controller
```

## The contract

### `HarnessAdapter`

`HarnessAdapter` (`harness/core/src/types.ts`) is everything core needs from a host. The
optional members switch features off where a host lacks them.

| Member | What core expects | When it is called |
| --- | --- | --- |
| `getCodexCredential()` | The ChatGPT voice login token | Only by the controller (and DSH's controller), for a voice start with ChatGPT voice selected |
| `readContext()` | Recent conversation, oldest first, untrimmed: core fits it into 5000 tokens for the voice model and 6000 characters for a draft cleanup | At session start, and when draft mode cleans up a draft |
| `submit(submission)` | Hand one instruction to the coding agent and resolve to the task id that will report it. `mode` is `new`, `steer` (picked up after the current step) or `interrupt` (stop the step now and redirect); `context` holds the voice turns no earlier delegation carried (at most the last 12), `images` the images it names | For every delegation that is not a stop phrase, control word, command or draft |
| `listCommands()` | The host's slash commands | Nothing in core or the controller calls it |
| `runCommand(text)` | Run `text` as a host command, or return false so it is submitted as a task | For a delegation that starts with `/` |
| `cancel(taskId)` | Stop AmphionLive's own task and report it as `task.failed` with `aborted: true` | For a stop phrase or `cancel` |
| `answerApproval(requestId, approved)` | Answer a pending approval, or throw when the host keeps its approvals | For a spoken `approve` or `deny`, with a frontend that answers approvals by voice |
| `onBackendEvent(listener)` | The task's `BackendEvent`s. Subscribing means a voice session listens | Once per session |
| `recordTranscript(entries)` | Write the voice conversation back into the host's session, hidden and without starting a turn | When the session stops |
| `setVoiceApprovals?(enabled)` | Off: leave approvals to the host's own UI; the adapter may still report pending ones (DSH does, Pi does not) | At session start, from the frontend's `protocol.voiceApproval` |
| `summarizeText?(text, signal)` | A short summary of a long paste, written by the host's model | For typed text over 1500 characters; without it there is no summary |
| `complete?(request, signal)` | One completion outside the agent loop | When draft mode cleans up a draft |
| `ui` | `HarnessUi`: status, audio levels, caption, settled exchanges, the approval card, session marks, notices, and `showDraft?` | Throughout the session; draft mode exists only where `showDraft` does |

An adapter emits the `BackendEvent`s in
[voice-interaction.md](voice-interaction.md#what-the-adapters-send), and feeds agent text
and tool activity through `TaskReporter` (`@amphionlive/core/task-reporter`) rather than
emitting `update` events itself.

### Task semantics

Every adapter meets the same task semantics:

- a new task reports from start to its final reply under one task id;
- a steer reaches the running task without stopping its step;
- an interrupt stops the running step and resumes the same task with the new instruction,
  and instructions that arrive while it waits join one resubmission;
- cancel stops only AmphionLive's own task and reports it as stopped;
- a step that runs silently is described after 12 s, then every 30 s;
- nothing is said about the interrupted step while the interrupt waits.

### `ControlledHarness`

A host on the shared controller also implements `ControlledHarness`
(`harness/controller/src/controller.ts`), whose members are in
[controller.md](controller.md#what-the-controller-needs-from-the-adapter). The Codex CLI
adapter declares the interface; the Pi and Claude Code adapters declare `HarnessAdapter`
and satisfy it structurally.

## Pi

`harness/hosts/pi` is a Pi extension. `createAmphionLiveExtension` (`src/extension.ts`)
builds `PiHarnessAdapter`, `PiShell` and the controller, and registers `/live`,
**Ctrl+Shift+L**, **Ctrl+Shift+M**, the `livecode_say` tool and the `slash_command` tool,
with which the coding agent runs any extension command (such as `/live stop`) without a
turn. `PiShell` reads the talk key from terminal input while push-to-talk is on.

| Member | How Pi meets it |
| --- | --- |
| `getCodexCredential` | Pi's `/login openai` token when it carries a ChatGPT account id, then `/login openai-codex`, then the Codex CLI login file ([path](../reference/configuration.md#every-host)), with Pi's session id |
| `readContext` | The messages of Pi's session projection |
| `submit` | `new`: `pi.sendUserMessage`, expanding a prompt template or skill it names. `steer`: the same with `deliverAs: 'steer'`, which Pi delivers once the running tool calls finish. `interrupt`: aborts the current step and resends the instruction as the same task's next turn; instructions arriving meanwhile join it. A `new` task while another runs waits for it |
| `listCommands` | Every command `pi.getCommands()` returns |
| `runCommand` | Only extension commands run without a turn; prompt templates and skills return false and become tasks |
| `cancel` | Pi's abort, for AmphionLive's own task only; a task Pi has not started yet reports as stopped at once |
| `answerApproval` | Resolves a `pi:confirmation:v1` request that another Pi extension raised (limits in `src/confirmation.ts`); AmphionLive never gates a tool itself |
| `onBackendEvent` | Pi's agent, message and tool events, through `TaskReporter`; the result is the run's last assistant message. They become backend events only while a voice session listens; a run that began with voice off keeps only its last reply, for [results of typed work](controller.md#results-of-typed-work) |
| `recordTranscript` | A hidden custom message (`display: false`, `triggerTurn: false`) |
| `setVoiceApprovals(false)` | Stops claiming confirmation requests and releases pending ones, so whatever else answers them in Pi does; reports none |
| `summarizeText` | One `modelRegistry.complete` call on the session's model, outside the agent loop |
| `complete` | The same call on `draft.model` (`provider/id`) when Pi knows that model, otherwise on the session's model; an unknown `draft.model` is reported once |
| `ui` | The footer status line, naming the voice model and showing audio levels; a widget with the caption and the approval card; exchange entries and session marks in the session. `showDraft` writes into Pi's editor, in the TUI only |
| `watchDraft` | Watches terminal input in the TUI and reports whether the editor holds text; undefined without a TUI |
| Voice guidance | `VOICE_AGENT_GUIDANCE` appended to the system prompt in `before_agent_start` while voice listens |

Pi keeps queued steers through an abort, so a steer that an interrupt superseded would
still reach the model; the adapter's `context` transform removes exactly those messages
from every later request.

Voice approvals use Pi's confirmation events (`harness/hosts/pi/src/confirmation.ts`).
AmphionLive listens for `pi:confirmation:v1:requested` and `pi:confirmation:v1:cancelled`,
answers each request it takes with `pi:confirmation:v1:acknowledged:<requestId>` before
raising `approval.requested`, and sends the decision as
`pi:confirmation:v1:resolved:<requestId>`. When voice approvals turn off, the session stops
listening, or a Pi session starts or shuts down, it emits
`pi:confirmation:v1:released:<requestId>` for each pending request, so Pi's own dialog
answers it.

## Claude Code: mod and host

Claude Code runs plugin code without Node, so `harness/hosts/claude-code` has two halves:

- **The mod**, `plugin/hooks/register.tsx`, a hooks module inside Claude Code. It imports
  only files inside `plugin/` and the `claude-code` runtime, so it keeps its own copies of
  the controller's `/live` tables (`LIVE_ACTIONS`, `DIALOG_ACTIONS`, `CONFIG_KEYS`), which
  change together with `harness/controller/src/actions.ts`.
  It registers `/live` and the `say` tool, draws AmphionLive's status line above the prompt and
  the dialog pane, edits the prompt box for drafts, offers typed prompts to the host, and
  relays the agent's turns, steps and tools while the host asks for them.
- **The host**, `src/host.ts` (bin `amphionlive-claude-host`), a Node process the mod spawns.
  `AmphionLiveHost` (`src/server.ts`) runs `ClaudeHarnessAdapter`, `ClaudeShell`, the
  controller, the audio engine and the frontends.

### How Claude Code meets the contract

| Member | How Claude Code meets it |
| --- | --- |
| `getCodexCredential` | The Codex CLI login file only, not the keyring |
| `readContext`, `listCommands` | A `context` or `commands` request to the mod |
| `submit` | `new`: a `submit` message; the mod starts a turn with the text. `steer`: queued until the main loop's next tool result and returned in the reply to `tool.end`, so the model reads it beside that result ("The user said this while you were working; …"); if the turn ends first, the steers start the task's next turn. `interrupt`: an `abort` message ends the turn, then the redirect is submitted as the task's next turn |
| `runCommand` | Built-in, plugin and MCP commands run as the person would, through a `command` message; the user's own commands (`source: 'user'`) return false and become tasks |
| `cancel` | Aborts the running turn, for AmphionLive's own task only; queued or not-yet-started tasks report as stopped at once |
| `answerApproval` | Throws: Claude Code's permission prompts stay in its own dialog, and no approval reaches voice |
| `onBackendEvent` | The main loop's turns, steps (text, thinking, tool and input chunks) and tools, relayed by the mod. Subagent loops are not relayed |
| `recordTranscript` | A `transcript` message: a hidden user row headed `[AmphionLive voice conversation]` |
| `setVoiceApprovals` | Not implemented |
| `summarizeText` | A `summarize` request: one completion on the session's model |
| `complete` | A `complete` request on `completionModel`: `haiku` by default, or `draft.model` |
| `ui` | AmphionLive's status line above the prompt, settled exchanges as conversation rows, notices as toasts or conversation lines; no approval card. `showDraft` sends `compose`, and the mod edits the prompt box |
| `watchDraft` | The mod's `draft` events, sent when the prompt box turns empty or non-empty |
| Voice guidance | The mod adds its copy, `VOICE_GUIDANCE`, as a prompt section while `ModSwitches.guidance` is on |

### Host lifecycle

- **Start.** The mod starts the host on the first `/live` (any action) or `say` call, or at
  session start when the file `autostart` exists in AmphionLive's Claude Code data directory;
  the host leaves that file while `remember` and `notify` are both on. It runs
  `AMPHIONLIVE_CLAUDE_NODE` with `AMPHIONLIVE_CLAUDE_HOST`, in the session's working directory
  (the variables and their defaults are in
  [configuration.md](../reference/configuration.md#environment-variables)).
- **Ready.** The host serves HTTP on a Unix socket (`AMPHIONLIVE_CLAUDE_SOCKET`) and announces
  it with a `ready` line carrying its protocol version; lines the controller writes first
  are held back until then. The mod waits 20 s (`READY_TIMEOUT_MS`), then says the host is
  slow and drops events until the host announces itself.
- **Version.** A host that announces another `PROTOCOL_VERSION` is refused for the rest of
  the Claude Code session, with a request to reinstall.
- **Relaying.** The mod relays turns, steps and tools only while `ModSwitches.events` is on
  ([below](#the-wire)). Step chunks go out at most every 100 ms (`CHUNK_FLUSH_MS`), and at
  once when a tool call begins.
- **End.** On `/clear` or a resume the mod sends `end`: voice stops, and the next `hello`
  binds the new session. Otherwise it sends `bye` and the host shuts down. The host also
  exits on `SIGTERM` or `SIGINT`, or when its parent process changes (checked every 2 s),
  and removes its socket.

### The wire

The protocol lives in one file, `plugin/hooks/protocol.ts`, which the host re-exports
(`src/protocol.ts`). It is `PROTOCOL_VERSION` 3.

| Direction | Transport | Messages |
| --- | --- | --- |
| Host to mod | One JSON `HostMessage` per line on the host's stdout; everything else the host prints goes to stderr, which the mod writes to Claude Code's debug log | `ready`, `log` (a row the model never reads), `footer`, `switches`, `notify`, `submit`, `abort`, `command`, `transcript`, `compose`, `request`, `released` |
| Mod to host | One `ModEvent` per HTTP `POST /event` on the socket, answered with a `ModReply`; bodies up to 8 MiB; events go out in order | `hello`, `live` (with `hold` for an action that asks questions), `talk`, `turn.start`, `step.start`, `chunks`, `step.end`, `tool.start`, `tool.end` (replies with `steers`), `turn.complete`, `prompt` (replies `handled`), `draft`, `say` (replies `text` and `isError`), `setup.toggle`, `reply`, `end`, `bye` |
| Host requests | A `request` message with an id, answered by a `reply` event | `context`, `commands`, `summarize`, `complete`, `select`, `input`, `confirm`, `setup` |

`ModSwitches`, sent in a `switches` message, is what the mod applies on its side:

| Switch | Meaning | Host sets it from |
| --- | --- | --- |
| `say` | The say tool sits in the prompt's tool list rather than behind tool search; the mod answers a call either way | `notify` |
| `guidance` | The voice guidance is part of the system prompt | A voice session listens |
| `typed` | Composer prompts and prompt-box edits go to the host first | `text` or `draft`, while voice listens |
| `recordSetup` | The agent's system prompt and tools are recorded at each step, for export | Voice was used since the host started |
| `events` | Turns, steps and tools are relayed | Voice listens, `say` is on, or voice was used since the host started |

To change the wire, edit only `protocol.ts` (pure types and constants: the mod has no
Node) and bump `PROTOCOL_VERSION` when an older mod and a newer host could not understand
each other. Handle a new `ModEvent` in `AmphionLiveHost.handle`, a new `HostMessage` in the
mod's message handler, and mirror dialog request shapes in `plugin/types/index.d.ts`.
The mod's own tests (`plugin/tests/amphionlive.test.ts`) run under `claude plugin test`, not
`pnpm test`.

## Codex CLI: MCP server, hooks and the `$live` skill

`harness/hosts/codex-cli` is a plugin for the official Codex CLI, which it never patches or
replaces. Its manifest, `.codex-plugin/plugin.json`, names the skills, the MCP server
(`.mcp.json`) and the hooks (`hooks/hooks.json`). In the package `scripts/stage-release.mjs`
stages, the root is the plugin; a checkout keeps it in `plugin/`. The data directory is in
[configuration.md](../reference/configuration.md#codex-cli).

`amphionlive-codex install` runs `codex plugin marketplace add <plugin directory>` and
`codex plugin add amphionlive-codex@amphionlive`; `amphionlive-codex uninstall` runs
`codex plugin remove amphionlive-codex@amphionlive` and leaves the marketplace registered. The
installer never trusts the hooks for the user: they are reviewed in Codex CLI's `/hooks`.

| Part | Started by | What it does |
| --- | --- | --- |
| `amphionlive-codex-host` (`src/host.ts`) | Codex CLI, for every session, from `.mcp.json`, with only the variables in `env_vars` ([list](../reference/configuration.md#codex-cli-passes-only-listed-variables); `tests/adapter-codex.test.ts` checks it) | An MCP stdio server with the tools `live`, `listen`, `task_result` and `say`, each requiring the exact `sessionId`. A session's first tool call builds its `PluginSession` (adapter, `CodexShell`, controller) from the saved `SessionStart` context. One server can hold several sessions; a second server for the same session is refused while the first one's process lives |
| `amphionlive-codex-hook` (`src/hook.ts`) | Codex CLI, at seven hook events: `SessionStart` (timeout 10 s), `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop` (5 s each), `Interrupt` and `SessionEnd` (3 s each) | `SessionStart`: saves the hook input to `plugin/context/<session>.json` in the data directory and returns context naming the session id. Other events: forwards the input to the session's Unix socket (`POST /hook`, 1.2 s timeout) and prints the reply, which on `UserPromptSubmit`, `PreToolUse` and `PostToolUse` carries waiting instructions as `additionalContext`; until an AmphionLive tool has opened the session there is no socket, and hooks do nothing |
| `$live` skill (`plugin/skills/live/SKILL.md`) | The coding agent in Codex CLI, when the user asks for voice | Teaches the loop below, the actions, and what the plugin cannot do |

### How Codex CLI meets the contract

| Member | How Codex CLI meets it |
| --- | --- |
| `getCodexCredential` | The Codex CLI login file only |
| `readContext` | Up to 40 recent items, typed prompts (from `UserPromptSubmit`) and task results, kept in memory from the moment an AmphionLive tool opened the session |
| `submit` | Queues an `Instruction` (`new`, `append`, `interrupt` or `cancel`, with the task id, text and images) in an outbox the coding agent reads through `listen` and the hooks. `task.started` is emitted when a `new` instruction is taken. A `new` task while another runs is queued behind it |
| `listCommands`, `runCommand` | `[]`; only `/live …` runs, through the controller, and anything else returns false |
| `cancel` | A queued task reports as stopped at once; the active one gets a `cancel` instruction |
| `answerApproval` | Throws: approvals stay in Codex CLI's native dialog |
| `onBackendEvent` | Results from `task_result` or from the `Stop` hook's last assistant message; tool activity from `PreToolUse` and `PostToolUse` (tools whose name contains `amphionlive` are skipped), through `TaskReporter` |
| `recordTranscript` | Written to AmphionLive's session log, for export |
| `setVoiceApprovals`, `summarizeText`, `complete` | Not implemented: no paste summaries and no draft cleanup |
| `ui` | State returned in MCP results: the status, the caption, and messages (notices and settled exchange lines) that `listen` and every tool call hand back. No level meter, no approval card, no `showDraft`: draft mode is refused |
| `watchDraft`, `setStandby`, `expectFrontendModel` | No-ops |
| Voice guidance | The `live` skill carries `VOICE_AGENT_GUIDANCE`'s three points, since a plugin cannot edit Codex CLI's system prompt; the `SessionStart` hook adds a short context ("AmphionLive plugin is available…") |

### The cooperative hand-off

```text
user speaks ─► voice model ─► Orchestrator ─► CodexHarnessAdapter.submit
                                                └─► outbox: {taskId, mode: new, text}

coding agent in Codex CLI, following the $live skill:
  live {action: start} ─► listen (waits up to timeoutSeconds: 1 to 30 s, default 25 s)
     ◄── instructions, status, caption, messages
  works on a `new` instruction with Codex CLI's own tools and approval dialogs
     PreToolUse / PostToolUse hooks ─► tool activity, through TaskReporter;
                                       waiting instructions come back as additionalContext
     Stop hook ─► finishes the task with the last assistant message, then blocks the stop
                  (decision: block) while voice runs, asking Codex to listen again;
                  waiting instructions are included in the continuation prompt
  task_result {taskId, text, aborted?, error?} ─► task.finished or task.failed ─► spoken
  listen again ...
```

The Stop hook is also the idle-wake mechanism. Codex supports returning
`decision: "block"` from Stop to create an automatic continuation prompt. While the
AmphionLive session is running, the hook uses that continuation to ask the same coding agent
to call `listen` again. The voice conversation therefore remains one active turn and no
typed punctuation is needed to wake it. `live stop`, **Esc**, `Interrupt` and `SessionEnd`
make the controller stop, after which Stop returns normally.

Interrupt and cancel are cooperative: the instruction asks the coding agent to stop at the
next safe tool boundary and report `task_result` with `aborted: true`, and a tool that is
already running cannot be stopped. After that report, an interrupt's redirect starts under
the same task id. The `Interrupt` hook fails every task and stops voice; `SessionEnd` also
closes the session.

The official plugin interfaces give AmphionLive no way to edit the composer, bind a key, draw
fixed captions, run a completion on the host's model, or answer a native approval
(`SKILL.md`, [codex-cli.md](../get-started/hosts/codex-cli.md#known-limitations)). So push-to-talk is
the `talk` action, draft mode is refused (`PluginSession.control`), and settings dialogs
use MCP elicitation. The skill asks the user to stop Codex CLI's own voice mode before
AmphionLive opens audio.

## DSH: its own controller

`harness/hosts/dsh` is a Cordis plugin for the DSH desktop app; AmphionLive never modifies
DSH itself. It keeps its own `AmphionLiveController` (`src/controller.ts`) instead of the
shared one, because:

- one DSH process serves many sessions and agents, and voice belongs to one agent at a
  time: the one whose conversation a client opened last. Opening another conversation
  moves voice there (`followConversation` in `src/controller.ts`), and a command from
  any other session is refused;
- the voice window and desktop pet run in a separate Electron helper, and clients drive
  push-to-talk with operation tokens
  (`/live ptt down|up|tap|cancel <token> <epoch> <generation>`);
- voice state reaches the clients through the `livecodeVoice` Remote
  (`src/voice-protocol.ts`, `AMPHIONLIVE_VOICE_SCHEMA_VERSION` 1), and voice rows go to the
  session log as `/live-note` command results, log-only session events that survive
  replay.

It shares `startLiveSession` and `memoriesBeside` (core), `selectFrontend` with the lab's
frontends registered, `withVoiceLog` (lab), `microphoneLock` and `failureReason`
(`@amphionlive/core/host-support`), and from `@amphionlive/controller` only
`createCodexProvider`, `diagnosticLog`, the remembered-switch helpers `rememberedSwitches`
and `saveRememberedSwitches` (`harness/controller/src/remember.ts`), and
`CONTROLLER_MESSAGES` (formatted in fixed English via `formatMessage` and `translator`
from `@amphionlive/core/locale` for `remember`, `login`, and `logout` notices). DSH
defines its own `createAudioEngine()` so sidecar logs go to `diagnosticLog`. Nothing else
in the shared controller reaches DSH: `setup`, `notify`, `draft`, `talk`, `status`, and
the AmphionLive-1.0 `mode` are not DSH actions, and a feature added to
`harness/controller` must be ported to `src/commands.ts` and the DSH controller to reach
DSH.

| DSH `/live` action | What it does |
| --- | --- |
| `start`, `stop`, `toggle` | Voice on and off for the agent that ran the command |
| `model [preset]` | Pick or switch the active voice model preset |
| `config [field value]` | Show or update active frontend fields (API keys refused in chat) |
| `login`, `logout` | Sign this computer in to or out of an AmphionLive server account |
| `text [on\|off]` | Offer plain composer text to the active voice frontend, enabled by default |
| `mode [pet\|plain]` | The desktop presentation |
| `record [on\|off]` (internal) | Records sessions started after the change |
| `export [current\|all\|<session-id>]` (internal) | Exports sessions without resuming their agents |
| `mute`, `unmute` | The microphone, while voice is on, as in Pi |
| `ptt [on\|off]` | Push-to-talk; the key is `AMPHIONLIVE_PTT_KEY`, **F1** to **F12**, by default **F8** |
| `remember [on\|off]` | Keeps `ptt`, `text`, `record` and the mode (as `plain`) in the shared `switches` section, read once when the controller is built; writes keep the keys other hosts wrote |
| `devices`, `voice` | Pickers while voice is off; devices and ChatGPT voice stay in memory, while `frontend.voice` is saved to `config.json` for configured frontends |
| `surface [external\|builtin]` | Switch between DSH's built-in pet/window and an external pet |
| `start-owned`, `stop-owned`, `ptt down\|up\|tap\|cancel …` | Hidden: used by the client, the voice window and the pet API |

`/live-note` and `/live-export-log` are AmphionLive's own log-only commands, which the adapter
hides from `listCommands` and `runCommand`. The user-facing side is in
[hosts/dsh.md](../get-started/hosts/dsh.md), the package in
[harness/hosts/dsh/README.md](../../harness/hosts/dsh/README.md), and the public pet
API in [reference/dsh-pet-api.md](../reference/dsh-pet-api.md).

### How DSH meets the contract

| Member | How DSH meets it |
| --- | --- |
| `getCodexCredential` | The Codex CLI login file only, with the DSH session id |
| `readContext` | The user's own `user/message` events, earlier voice transcripts and `assistant/message` events, without what DSH injects for the agent; then one line naming the conversation's working directory |
| `submit` | `new`: `agent.followup`. `steer`: `agent.steer`. `interrupt`: `agent.cancel({kind: 'user'})`, then a resubmission on the same task once the agent is idle; if the turn has not stopped after 30 s, the resubmission queues behind it instead. A `new` task admitted into a turn already running starts there. The call transcript and any paste the request does not name (`voiceDelegationParts`) go first through `agent.inject`, as an `amphionlive-voice-context` context row, and the message holds only the request, with the pastes it names in place (`Submission.pasted`); a `new` task while the agent is busy or has another turn queued gets the one-message prompt instead (`voiceDelegationPrompt`), so no other turn claims the transcript |
| `listCommands`, `runCommand` | DSH's command runtime, without `/live-note` and `/live-export-log` |
| `cancel` | `agent.cancel({kind: 'user'})`, for AmphionLive's own task only |
| `answerApproval` | While voice is on, claims the agent's `approval/request` waterfall and resolves `allowed-once` or `rejected`; after 60 s, or on teardown, passes the request down the chain to DSH's own approval UI |
| `onBackendEvent` | Durable session events `turn/start`, `assistant/message`, `tool/call`, `tool/result` and `turn/end`; transient `agent/assistant-stream` frames feed spoken progress |
| `recordTranscript` | Injects a user message labelled `livecode-transcript` and publishes a transcript note |
| `setVoiceApprovals(false)` | Passes approvals down the waterfall to DSH's UI, still reporting each pending one |
| `summarizeText` | A standalone request on the selected DSH model, with the shared paste summary prompt |
| `complete`, `ui.showDraft` | No draft mode |
| `ui` | The `livecodeVoice` Remote, which the voice window, the pet and the composer client read, and durable `/live-note` rows |
| Voice guidance | A system prompt section named `amphionlive-voice`, at order 900, while voice listens |

## Startup and lazy loading

| Host | Loaded with the host | Loaded on first use | Guarded by |
| --- | --- | --- | --- |
| Pi | The extension: the controller, and only the pure subpaths of core and recording and `@amphionlive/provider-realtime/config` that `scripts/startup-import-check.mjs` allows. Tool schemas are plain JSON Schema, so TypeBox stays unloaded | What [controller.md](controller.md#what-loads-when) lists, when an action first needs it; recorder and export modules when used | `pnpm check:startup-imports` |
| Claude Code | The mod only: no Node, no workspace code | The host process on the first `/live` or `say` call, or with the session when the autostart file exists; inside it, the controller's rules | Nothing automated |
| Codex CLI | The MCP server for every session, which imports the controller and the audio engine client; the hook command at each hook event | A session's controller on its first AmphionLive tool call; core, the frontends and the sidecar process on `start` | `pnpm check:startup-imports` (the adapter's index only) |
| DSH | The Cordis plugin: its controller, adapter, voice runtime and export journal, and `@amphionlive/core`'s root, which `src/devices.ts` imports for `AMPHIONLIVE_VOICES`; the client bundle in the DSH client | `@amphionlive/provider-realtime` and `@amphionlive/provider-amphionlive1` on the first voice start; the Electron helper when a client first watches a session's voice state (`livecodeVoice.watch`), in the desktop app only | Nothing automated |

- A module a host loads at startup imports only `@amphionlive/controller` and pure
  subpaths; everything else waits behind `import()`. The two exceptions are in the table:
  the Codex CLI MCP server's `src/runtime.ts` imports the audio engine client at launch
  (the sidecar process still starts only on first use), and DSH loads core's root. No
  import check covers DSH.
- `scripts/stage-release.mjs` bundles each plugin with esbuild code splitting, so a dynamic
  import stays a lazy chunk. A new pure subpath follows
  [overview.md](overview.md#constraints-learned-the-hard-way).

## Adding a host

Every touch point, in the order a new adapter meets them. Pi's adapter is the most complete
reference; Codex CLI's is the smallest.

1. **Package.** Create `harness/hosts/<host>` named `@amphionlive/host-<host>`, with
   workspace dependencies like `harness/hosts/pi/package.json`, a project reference for each
   of them in its `tsconfig.json`, and its own reference in the root `tsconfig.json`;
   `tests/workspace.test.ts` checks both.
2. **Adapter.** Implement `HarnessAdapter`, and `ControlledHarness` for the shared
   controller. Feed agent text and tool activity through `TaskReporter`, keep interrupting
   a step in the adapter, throw from `answerApproval` if the host keeps its approvals, and
   add `VOICE_AGENT_GUIDANCE` to the system prompt while voice listens. Implement
   `summarizeText`, `complete` and `ui.showDraft` only if the host can.
3. **Controller.** Use the shared one unless the host's model of sessions differs as DSH's
   does. Implement `HostShell` ([controller.md](controller.md#hostshell-what-each-host-supplies)),
   with `command` set if the host has no slash commands (Codex CLI's `$live`). Build
   `new AmphionLiveController(adapter, shell, dependencies)` and route the host's command to
   `run(args)`, completions to `liveCompletions(prefix, shell)`, typed input to
   `receiveInput`, a talk key to `gesture` or a talk command to `tap`, an agent session
   restart to `syncSwitches`, and shutdown to `stop()` then `exportsDone()`.
4. **Say tool.** Offer a tool that calls `sayToUser`, switched by `HostShell.switchesChanged`
   while `notify` is on, and report typed-work results with `sayToUser('result', …)` while
   `reportTypedRuns` is true.
5. **Tests.** Cover the adapter's task semantics ([above](#task-semantics)) in
   `tests/host-<host>.test.ts` ([testing.md](../contributing/testing.md#where-tests-go)).
6. **Recording and export.** Write the recorder (`src/recording.ts`) and export writer
   (`src/export.ts`) with the host's own `harness` value, and add that value to
   `HarnessName` (`harness/recording/src/dataset.ts`), the `harness` union
   (`harness/recording/src/export-format.ts`) ([recording](../recording/README.md)).
7. **Startup.** If the host loads the adapter at launch, import its built entry in
   `scripts/startup-import-check.mjs`, and keep heavy imports behind `import()`.
8. **Release.** Add an entry to `PLUGINS` in `scripts/stage-release.mjs` (directory, scoped
   name, description, entries, copied files, host-provided imports, manifest fields),
   carry the version into any host manifest as the Claude Code and Codex CLI entries do,
   add a check and its stage id to `scripts/package-check.mjs`, and add the package to the
   publish loop in `.github/workflows/release.yml`. All published packages share one version.
9. **Docs.** Write `docs/get-started/hosts/<host>.md` in the host-page shape
    ([docs-style.md](../contributing/docs-style.md#page-shapes)); add a column to
    [features.md](../user-guide/features.md) and to
    [switches.md](../user-guide/switches.md#differences-by-host); add its variables and
    data directory to [configuration.md](../reference/configuration.md); add a section and
    a contract table here; list it in [docs/README.md](../README.md),
    [install.md](../get-started/install.md) and [from-source.md](../get-started/from-source.md).

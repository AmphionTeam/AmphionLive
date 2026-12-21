# The `/live` controller

The controller (`@amphionlive/controller`, `harness/controller`) is everything `/live` does
in Pi, Claude Code and Codex CLI: actions, switches, agent notices, on-demand voice,
frontend configuration and diagnostics. What each switch does for the user is in
[switches.md](../user-guide/switches.md), the adapter contract in [hosts.md](hosts.md),
and DSH has [its own controller](hosts.md#dsh-its-own-controller).

```text
/live, talk key or command -> AmphionLiveController + HostShell -> startLiveSession -> Orchestrator
```

## What the controller owns

`AmphionLiveController` (`harness/controller/src/controller.ts`) is built from the host's
adapter (a `ControlledHarness`), its `HostShell`, and optional `ControllerDependencies`,
through which tests inject transports and frontends and a host can inject its own audio
engine factory, logger or config path (Codex CLI injects the first two).

It turns voice on and off through core's `startLiveSession`, holding the process-wide
microphone lock under its own token and wiring the voice log, the recorder and the saved
memories into the session; it hands a recorded session to the host's recorder and waits
for its export. The host's UI, agent API and keys come through the adapter and
`HostShell`; the conversation is core's `Orchestrator`
([voice-interaction.md](voice-interaction.md)), frontends come from the registry in
`@amphionlive/provider-realtime`, and audio from the audio engine.

| Host | Where the controller is built | How many |
| --- | --- | --- |
| Pi | `createAmphionLiveExtension` in `harness/hosts/pi/src/extension.ts` | One per Pi process |
| Claude Code | `AmphionLiveHost` in `harness/hosts/claude-code/src/server.ts` | One per host process; it follows the Claude Code session across `/clear` and resume |
| Codex CLI | `PluginSession` in `harness/hosts/codex-cli/src/runtime.ts` | One per Codex CLI session id, created on that session's first AmphionLive tool call |

`run(args)` is the entry for a `/live` command; key bindings and the talk command call
methods such as `toggle()` and `tap()` directly. `run` waits for `ready` (the remembered
switches are read) and never throws: a failure goes to the diagnostic log and, unless the
action was `stop` or `toggle` or the status already shows why voice is unavailable, to a
notice.

### What loads when

Besides its own files and Node built-ins, the module imports only
`@amphionlive/core/host-support`, `@amphionlive/core/local-config`,
`@amphionlive/core/locale`, and `@amphionlive/provider-realtime/config`. The `/live`
tables (actions, `/live config` fields, `/live setup` rows) are pure data in
`harness/controller/src/actions.ts`, so a host can complete before anything heavy loads.

| Loaded | When |
| --- | --- |
| `@amphionlive/core`, `@amphionlive/recording/voice-log` | The first voice start |
| `@amphionlive/provider-realtime` and `@amphionlive/provider-amphionlive1`, which registers the AmphionLive-1.0 frontends | The first voice start, or `/live status` or a `/live config` change with a frontend configured |
| `@amphionlive/audio-io` | The first voice start or `/live devices`, unless the host injects `createAudioEngine` (Codex CLI does) |
| `@amphionlive/provider-codex` | A voice start with ChatGPT voice selected: the ChatGPT voice login |
| The host's recorder | The start of a session recorded with `/live record on` (`HostShell.createRecorder`) |

## Actions

`dispatch` lowercases the argument and matches it whole (`ptt on` is one action); an
empty one means `toggle`. Only `config`, `mode` and `voice` match on their first word and
take arguments, and `config` and `voice` keep their case. The host's own actions
(`HostShell.actions`) match last, on the whole argument, so they take no arguments and
cannot override a built-in. A switch verb with another argument is told it takes `on` or
`off`; anything else gets `liveUsage` (listing `talk` when there is no talk key, `mute`,
and `setup`). Notices name actions with `liveCommand`: `$live ptt off` in Codex CLI.

| Action | Method | What it does |
| --- | --- | --- |
| (none), `toggle` | `toggle()` | Stops voice when it is on or on its way, otherwise starts it |
| `start` | `start()` | Starts a session that stays connected until stopped; while one runs or starts, only keeps an on-demand session connected |
| `stop` | `stop()` | Stops voice, releases the microphone, clears the UI, finishes a recording; says so when voice is already off |
| `talk` | `tap()` | One push-to-talk press: hears one utterance, starts voice when it is off. With push-to-talk off it only says how to turn it on. Completion offers it only in hosts without a talk key, but every host accepts it |
| `mute`, `unmute` | `toggleMuted()`, `setMuted(false)` | `mute` toggles mute on the running session; `unmute` unmutes it. Says so when voice is off |
| `ptt`, `ptt on`, `ptt off` | `reportPushToTalk()`, `setPushToTalk()` | Push-to-talk for the running and later sessions; `on` needs an interactive session in a host with a talk key |
| `draft`, `draft on`, `draft off` | `reportDraftMode()`, `setDraftMode()` | Draft mode for the running and later sessions; it has an effect only where the adapter implements `ui.showDraft` |
| `text`, `text on`, `text off` | `reportTypedInput()`, `setTypedInput()` | Whether typed input goes to a frontend that reads it |
| `notify`, `notify on`, `notify off` | `reportAgentVoice()`, `setAgentVoice()` | [Agent notices](#agent-notices) |
| `remember`, `remember on`, `remember off` | `reportRemember()`, `setRemember()` | Keeps the switches in the user's config file ([below](#switches-and-how-remember-keeps-them)) |
| `setup` | `setup()` | Switches (`setupRows()`) and action rows (`setupActions()`: `devices`, `voice`, `config`, `account`, `developer`) in one list through `HostShell.setup`; each switch change applies at once. The only action that sets "connect only when needed" |
| `devices` | `selectDevices()` | Picks the microphone and speaker while voice is off, in an interactive session; flags PulseAudio monitor sources. Kept in memory until the host restarts |
| `status` | `showStatus()` | Names the frontend without opening audio |
| `config [field [value]]` | `configure()` | Shows or edits the `frontend` section of the config file; refused while voice is on |
| `voice [name]` | `setVoice()` | A name restarts the session with that voice. With no name, AmphionLive-1.0 lists its five voices, the ChatGPT login offers a picker, and other frontends report the current voice. Kept in memory only |
| `login`, `login start`, `logout` | `login()`, `logout()` | Signs this computer in to (or out of) an AmphionLive server account (`login start` turns voice on once approved) |
| `record`, `record on`, `record off` (internal) | `reportRecording()`, `setRecording()` | Records every session started after the change (in `/live setup` under Developer options) |
| `mode [qa\|delegation]`, `qa`, `delegation` (internal) | `setDuplexMode()` | Reports delegation mode for AmphionLive-1.0. A Q&A request points to the browser and leaves the session running. |
| `export` (internal) | `HostShell.actions.export` | The host's own export of a past session; each of the three hosts supplies one |

`/live config` edits the active config file, creating `~/.config/amphionlive/config.json` when
none exists, and only the eight fields in `CONFIG_FIELDS`
([configuration.md](../reference/configuration.md#frontend)).

### How each host calls the controller

| Host | Actions | Completions | Talk | Typed input |
| --- | --- | --- | --- | --- |
| Pi | The `/live` command; **Ctrl+Shift+L** calls `toggle()` and **Ctrl+Shift+M** `toggleMuted()` | `liveCompletions(prefix, PI_SHELL)` | **F8** gestures go to `gesture()` | Pi's `input` event: interactive text and images that are not a command go to `receiveInput()` |
| Claude Code | The mod turns `/live <args>` into a `live` event (with `hold` for dialog actions); the host calls `run()` | The mod's own copy of the tables | `/live talk` becomes a `talk` event; the host calls `tap()` | The mod offers composer prompts as `prompt` events while `ModSwitches.typed` is on; the host calls `receiveInput()` |
| Codex CLI | The MCP `live` tool's `action` goes to `PluginSession.control()`, then `run()` | None; the `$live` skill and the tool description list the actions | The `talk` action | The `live` tool's `input` action, with `text` and `images` |

The voice model can run `/live` too: a delegation that starts with `/` goes to the
adapter's `runCommand` ([hosts.md](hosts.md)). The Codex CLI adapter runs only `/live`,
and Pi's `slash_command` tool lets the coding agent run it.

## Switches and how `remember` keeps them

The switches are fields of the controller. The `switches` getter returns them as one
object, which `/live setup` lists and `HostShell.switchesChanged` receives.

| Switch | Setup id | Default | Set by | What a change does |
| --- | --- | --- | --- | --- |
| Push-to-talk | `ptt` | Off | `setPushToTalk()` | Calls `HostShell.pushToTalkChanged` (Pi reads or releases its talk key) and the running session's `setTalkMode` |
| Draft mode | `draft` | Off | `setDraftMode()` | Calls the session's `setDraftMode`; turned on mid-session, starts watching the composer |
| Agent notices | `notify` | Off | `setAgentVoice()` | See [Agent notices](#agent-notices) |
| Connect only when needed | `ondemand` | Off | `setConnectOnDemand()`, from `/live setup` only | Turns a running notices session into one that closes when quiet, or back |
| Typed input to voice | `text` | On | `setTypedInput()` | Decides whether `receiveInput()` offers typed input to the session |
| Recording (internal) | `record` (under Developer options) | Off | `setRecording()` | Applies to sessions started after the change |
| Keep after restart | `remember` | Off | `setRemember()` | See below |

`remember` keeps the switches in the user's own config file
(`ControllerDependencies.configPath`, else `userConfigPath` in
`harness/provider/realtime/src/config.ts`), which `ready` reads once, at construction.
Reading and writing go through `readUserConfig` and `saveRememberedSwitches`
(`remember.ts`), which DSH's controller uses too; a write merges over the keys already
there, so a switch only another host has survives.
How the `switches` section is read and written is in
[configuration.md](../reference/configuration.md#switches); a failed write shows a warning,
an unreadable file is logged, not shown, and devices, the `/live voice` and `/live mode`
overrides and mute are not kept.

`syncSwitches()` sets the adapter's `reportTypedRuns` and `onUnheard` from `notify`, its
`onStatus` (the idle timer) and `setStandby(notify, ptt)`, then calls
`HostShell.switchesChanged(switches)`. It runs when `ptt`, `draft`, `notify`, `text` or
`remember` changes, when a session starts or stops, and once `ready` has read the
remembered switches. A host calls it again when its agent session and tool set restart (Pi
on `session_start`); the Claude Code host need not, because its first `hello` waits for
`ready` and the mod keeps its switches across `/clear` and resume.

## Agent notices

With `notify` on, the coding agent can reach the user by voice: it calls the host's say
tool, and the final reply to work the user typed is read out as well.

| Host | Say tool | Kinds | Offered | Defined in |
| --- | --- | --- | --- | --- |
| Pi | `livecode_say` | `remind`, or `report` (the default) | Registered inactive; `PiShell.switchesChanged` makes it active while `notify` is on, whether or not voice runs | `harness/hosts/pi/src/extension.ts` |
| Claude Code | `say` (the model sees `mcp__amphionlive__say`) | `remind` or `report`, required | Registered by the mod at every session start; in the prompt's tool list while `ModSwitches.say` (`notify`) is on, otherwise behind tool search. A call starts the host when none runs | `harness/hosts/claude-code/plugin/hooks/register.tsx`, `harness/hosts/claude-code/src/server.ts` |
| Codex CLI | MCP tool `say` | `report`, `remind` or `result` | Always listed; refuses with an error while `notify` is off | `harness/hosts/codex-cli/src/host.ts` |
| DSH | None | | | |

```text
say tool -> adapter.sayToUser(kind, text), which tells the agent whether the voice will say it
  a voice session listens -> BackendEvent agent.message -> Orchestrator -> the frontend words it
  none, notify on         -> onUnheard -> controller.speakOnDemand: queue it, start voice,
                             then sayToUser again for each queued message
  none, notify off        -> false: the tool says nothing was said
```

Core holds the message while the user talks or a voice approval is pending
([wording](voice-interaction.md#how-core-handles-them)). `speakOnDemand` connects on demand
when "connect only when needed" is on; if it cannot connect, a notice says "AmphionLive could
not connect to say: ...". AmphionLive-1.0, whose training data has no agent-initiated event, drops
the notice, and a `remind` or `report` that a frontend does not speak is shown as a notice.

### Results of typed work

While `reportTypedRuns` is true (`syncSwitches` sets it to `notify`), each adapter turns
the end of work the user typed, not spoke, into `sayToUser('result', reply)`:

- **Pi**: when a typed run ends; a run that began while voice listened reports as an
  `agent.message` of kind `result` instead.
- **Claude Code**: when a turn that no voice task owns completes, with the reply or "It
  failed: …".
- **Codex CLI**: when the `Stop` hook brings the last assistant message and no voice task
  is active. Each `PreToolUse` of typed work also says "Using tool: <name>" as a `report`,
  which connects voice on demand when it is off.

### On-demand voice and standby

`start(onDemand)` marks how a session started. `/live start`, `/live toggle` and
`notify on` (with "connect only when needed" off) start one that stays connected;
`speakOnDemand` sets `onDemand` to the `ondemand` switch; and a talk-key press with voice
off (`gesture('down')`) sets it when `notify` and `ondemand` are both on, replaying the
press once the session runs.

An on-demand session closes after `ON_DEMAND_IDLE_MS` (30 s, in `controller.ts`) in which
its status is `listening`, nothing is `working` and push-to-talk is idle; the adapter's
`onStatus` drives the timer through `watchIdle`. Changing `ondemand` while a notices
session runs turns it into the other kind.

`notify on` turns push-to-talk on and starts voice as
[switches.md](../user-guide/switches.md#agent-notices) describes; from `/live setup` it does
not wait for the connection. While `notify` is on and no session runs,
`setStandby(true, ptt)` shows Pi's standby footer or Claude Code's standby status line above the prompt;
the Codex CLI adapter shows none.

## `HostShell`: what each host supplies

`HostShell` (`harness/controller/src/controller.ts`) extends `ActionShell`
(`harness/controller/src/actions.ts`), which changes the wording of actions and notices.

| Member | Pi (`PiShell`) | Claude Code (`ClaudeShell`) | Codex CLI (`CodexShell`) |
| --- | --- | --- | --- |
| `product` | `Pi` | `Claude Code` | `Codex` |
| `command`, how notices name actions | `/live` (default) | `/live` (default) | `$live` |
| `talk.key` | **F8**, or `AMPHIONLIVE_PTT_KEY` | None: `/live talk` | None: the `talk` action |
| `composer` | `editor` | `prompt` | `Codex prompt` |
| `interactive()` | The command's context has a UI | What the mod's `hello` said | Always true |
| `pushToTalkChanged` | Reads the talk key from terminal input, or releases it | Not defined | Not defined |
| `switchesChanged` | Adds or removes `livecode_say` from Pi's active tools | Sends `say` and `typed` to the mod; writes the autostart file while `remember` and `notify` are both on, removes it otherwise | Sets the adapter's `reportTypedRuns` and `noticesEnabled` |
| `select`, `input` | Pi's dialogs | `select` and `input` requests to the mod's dialog pane | MCP elicitation; fails with a hint to name the setting when Codex CLI's MCP client does not offer elicitation |
| `setup` | Pi's settings list, in the TUI only | A `setup` request to the mod; each change comes back as a `setup.toggle` event | An MCP elicitation form without the draft row |
| `createRecorder` | Imports `./recording.js` on first use | Same | Same |
| `actions` | `export` | `export` | `export` |

### What the controller needs from the adapter

`ControlledHarness` extends `HarnessAdapter` with what the controller itself uses; how each
host implements it is in [hosts.md](hosts.md).

| Member | Used for |
| --- | --- |
| `currentStatus` | Knowing whether a session is listening, for the idle timer and failure notices |
| `reportTypedRuns` | Set by `syncSwitches`; the adapter reads out results of typed work while it is true |
| `onUnheard` | Set by `syncSwitches` while `notify` is on; called when the agent asked to say something and no voice listens |
| `onStatus` | Set by `syncSwitches`; called with every status, which drives the idle timer |
| `setStandby(standby, pushToTalk)` | Showing the standby status while no session runs |
| `expectFrontendModel(model)` | Naming the voice model in the status before the session confirms it |
| `recordVoiceItem(item)` | Keeping each item the voice model is given in the host's session log, for export |
| `clearStatus()`, `clearUi()` | Clearing what AmphionLive drew, after devices are picked and when voice stops |
| `sayToUser(kind, text)` | Agent notices; false while no voice can hear it |
| `watchDraft(listener)` | Learning whether the composer holds an unsent draft; undefined where the host cannot tell |
| `completionModel` | The host model that cleans up drafts; `draft.model` in the config sets it |

## Diagnostics

`diagnosticLog` (`harness/controller/src/diagnostics.ts`) appends timestamped lines to the
file `AMPHIONLIVE_LOG` names. Whether it is set is decided once, when the module loads, and a
failed write is ignored. `detailsHint()` (`harness/controller/src/messages.ts`) ends
failure notices with "Details are in AMPHIONLIVE_LOG." or "Set AMPHIONLIVE_LOG to keep the
details."

The controller passes its log to core (`OrchestratorOptions.log`) and to the ChatGPT voice
login, so transcribed turns, delegations, talk and draft changes, audio recovery and why
the session ended go to the same file. The Codex CLI plugin passes its own logger, which
writes `diagnostic` entries to AmphionLive's session log for that Codex CLI session. The
sidecar's stderr is discarded ([audio-engine.md](audio-engine.md#echo-cancellation)), and
the Claude Code host's stderr goes to Claude Code's debug log through the mod. Where each
host keeps its logs is in
[configuration.md](../reference/configuration.md#where-amphionlive-stores-data).

## Add a `/live` action

1. **Table.** Use `setupActions()` in `harness/controller/src/actions.ts` for a setting
   in the setup menu. `liveActions()` supplies the short completion and usage list
   (`talk` on hosts without a talk key, `mute` and `setup`). Add any verb that opens a
   dialog to `DIALOG_ACTIONS`.
2. **Dispatch.** Add a branch to `AmphionLiveController.dispatch` before the host-action
   fallback and implement it as a method. Word every notice with `this.notify` and
   `this.live(...)`, so Codex CLI reads `$live`.
3. **Claude Code mod.** The mod cannot import the controller: update `LIVE_ACTIONS`, and
   `DIALOG_ACTIONS` for a dialog action so the mod opens the pane before the host asks, in
   `harness/hosts/claude-code/plugin/hooks/protocol.ts`, so the copies match.
4. **Codex CLI.** If its coding agent should offer the action, name it in the `live` tool's
   description (`harness/hosts/codex-cli/src/host.ts`) and in
   `harness/hosts/codex-cli/plugin/skills/live/SKILL.md`. If the plugin cannot do it, refuse
   it in `PluginSession.control` (`runtime.ts`), as draft mode is.
5. **DSH.** DSH's `/live` (`harness/hosts/dsh/src/commands.ts`) inherits nothing from the
   controller; port the action there if DSH needs it.
6. **Test.** Cover the action's notices, usage line and completions, and its `$live`
   wording, in `tests/` ([testing.md](../contributing/testing.md#where-tests-go)). Run
   `pnpm build`, `pnpm test` and `pnpm check:startup-imports`.
7. **Docs.** Add it to the `Commands` table of each host page ([Pi](../get-started/hosts/pi.md),
   [Claude Code](../get-started/hosts/claude-code.md), [Codex CLI](../get-started/hosts/codex-cli.md)), to
   [switches.md](../user-guide/switches.md) if it is a switch, and to
   [features.md](../user-guide/features.md) in every column it affects.

### Add a switch

A switch is state that `/live setup` lists and `remember` keeps, usually with an action
verb (`ondemand` has none):

1. In `actions.ts`, add the id to `SetupSwitch` and a row to `setupRows` (or under
   Developer options for internal switches). For a verb, add it to `SWITCH_VERBS`.
2. In `controller.ts`, add the field with its default and to the `switches` getter; add set
   and report methods (the setter calls `persistSwitches`) and their `dispatch` branches;
   handle it in `applySetupSwitch`, `currentSwitches` and `restoreSwitches`; and name it
   in `setRemember`'s notice.
3. Add the key to `AmphionLiveSwitches` and to the `switches` allow-list of `validateConfig`
   (`harness/provider/realtime/src/config.ts`), or saving the remembered switches fails
   with "Unknown configuration field".
4. If hosts react to it, call `syncSwitches` from the setter and react in each
   `HostShell.switchesChanged`. If Codex CLI cannot support it, filter its row in
   `CodexShell.setup`, as for `draft`.
5. Test that `remember on` keeps it across a restart.

### Add a `/live config` field

Add a `ConfigField` to `CONFIG_FIELDS` in `actions.ts`, keyed on a `frontend` field that
`validateConfig` allows, since `/live config` writes it into the `frontend` section, and
mirror its key and title in `CONFIG_KEYS` in the mod's `protocol.ts`. The secret handling
(refused on the command line, written to the `.env`, never prefilled in the dialog) is
keyed on `apiKey` alone in `configure`, `editField` and `writeField`, so a new secret field
needs its own branches there.

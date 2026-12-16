# Architecture overview

AmphionLive supports coding agent plugins, a [browser client](../get-started/hosts/web.md)
and [Desktop for macOS](desktop.md).

This page focuses on the plugins for Pi, Claude Code, Codex CLI and DSH, where
core's `Orchestrator` couples one voice session to one host. Desktop has a
[Swift session and local action providers](desktop.md#components-and-alternatives).

Read [vision.md](../project/vision.md) first (what AmphionLive is and will not do; product
versus lab), then this page, then [voice-interaction.md](voice-interaction.md), the core of
the product, then the page of the layer you change. Before the first pull request, read
[development.md](../contributing/development.md), [testing.md](../contributing/testing.md)
and [code-review.md](../contributing/code-review.md). The [glossary](../glossary.md)
defines the terms, and the proposed direction is in
[voice-platform.md](../design/voice-platform.md).

## System overview

```text
voice model <-> frontend <-> core (Orchestrator) <-> adapter <-> host and its coding agent
                   |                  ^
             audio engine     controller (/live)
```

| Layer | Duty | Doc |
| --- | --- | --- |
| Hosts and adapters | One package per host; translate its events and UI into core's contracts | [hosts.md](hosts.md) |
| Controller | `/live` in Pi, Claude Code and Codex CLI: actions, switches, agent notices, devices, configuration | [controller.md](controller.md) |
| Core | The `Orchestrator`: one task slot, delegation routing, steer, interrupt and cancel, approvals, progress pacing, typed input, saved memories; session start and rollback | [voice-interaction.md](voice-interaction.md), [state machine](#state-machine) |
| Frontends | Reach one voice model and word what core tells it | [frontends.md](frontends.md) |
| Audio engine | The Rust sidecar: devices, echo cancellation, codecs, WebRTC and raw PCM transports | [audio-engine.md](audio-engine.md) |
| Lab (internal) | Recording, datasets, exports and the voice model's log | [recording/README.md](../recording/README.md), [datasets.md](../recording/datasets.md) |

DSH has its own controller (`harness/hosts/dsh/src/controller.ts`), because one DSH
process serves many agents and voice belongs to one of them at a time; what it shares is in
[hosts.md](hosts.md#dsh-its-own-controller).

## Packages

The shared packages are named `@amphionlive/<name>`, the voice frontends
`@amphionlive/provider-<name>` and the host adapters `@amphionlive/host-<host>`. Only the four
plugins and the two sidecar packages are published, with the workspace packages bundled in
([releasing.md](../contributing/releasing.md#what-is-published)). This page describes
`main`, which can be ahead of the newest published version
([install.md](../get-started/install.md)).

| Package | Directory | Role | Loads when |
| --- | --- | --- | --- |
| `@amphionlive/core` | `harness/core` | The contracts (`src/types.ts`), the `Orchestrator`, `startLiveSession`, the cloud models' prompt and notice wording, `TaskReporter`, the Codex CLI login reader, the saved-memories file. No runtime dependencies | Pure subpaths (`task-reporter`, `cloud-notices`, `user-input`, `host-support`, `codex-auth`, `locale`: the interface language and message tables) may load with the host plugin; the root on the first voice start, except in DSH, whose plugin loads it at startup |
| `@amphionlive/controller` | `harness/controller` | `/live` for Pi, Claude Code and Codex CLI | With the Pi extension, the Claude Code host process and the Codex CLI MCP server. DSH imports only its transport factories and diagnostic log |
| `@amphionlive/provider-codex` | `harness/provider/codex` | `CodexLiveProvider`, the ChatGPT voice login: `gpt-live-1-codex` over WebRTC | The first voice start with no frontend configured |
| `@amphionlive/provider-realtime` | `harness/provider/realtime` | The config file (`/config` subpath), the frontend registry and `selectFrontend`, `OpenAIRealtimeProvider` for OpenAI, Azure OpenAI and Qwen | `/config` with the host plugin; the root on the first voice start, `/live status` or a `/live config` change |
| `@amphionlive/audio-io` | `harness/audio-io` | `SidecarAudioEngine`, the TypeScript client of the sidecar `amphionlive-voice` (`crate/`) | The first voice start or `/live devices`; the Codex CLI MCP server imports the client at launch. The sidecar spawns on the client's first request |
| `@amphionteam/amphionlive-voice-linux-x64`, `@amphionteam/amphionlive-voice-darwin-arm64` | `harness/audio-io/npm/*` | The prebuilt sidecar binary for one platform | Installed as optional dependencies; resolved when the sidecar spawns |
| `@amphionlive/provider-amphionlive1` | `harness/provider/amphionlive1` | The AmphionLive-1.0 frontends (`amphionlive-1`, `amphionlive-1-qa`): the 80 ms frame protocol, the runtime that paces events, the trained contract | The pure `contract` subpath may load with `recording/export-format`; the root, which registers the frontends, on the first voice start, `/live status` or a `/live config` change |
| `@amphionlive/recording` (internal) | `harness/recording` | Recording, datasets, export formats, the voice model's log | Pure subpaths (`voice-log`, `export-format`, `live-recording`, `delegation-tracker`) may load with the host plugin; the root while a session is recorded |
| `@amphionlive/host-pi` (`@amphionteam/amphionlive-pi`) | `harness/hosts/pi` | The Pi extension: `/live`, shortcuts, the talk key, the `livecode_say` and `slash_command` tools, `PiHarnessAdapter`, `PiShell` | When Pi starts, through `pi.extensions` in its `package.json` |
| `@amphionlive/host-claude-code` (`@amphionteam/amphionlive-claude`) | `harness/hosts/claude-code` | The mod that runs inside Claude Code (`plugin/`) and the host process it spawns (`src/`) | The mod with every Claude Code session; the host on the first `/live` or `say` call, or with the session when the autostart file exists |
| `@amphionlive/host-codex-cli` (`@amphionteam/amphionlive-codex`, unpublished) | `harness/hosts/codex-cli` | The Codex CLI plugin: MCP server, hook command, `$live` skill, installer | The MCP server with every Codex CLI session once installed; the hook command at each hook event; a session's controller on its first AmphionLive tool call |
| `@amphionlive/host-dsh` (`@amphionteam/amphionlive-dsh`) | `harness/hosts/dsh` | The DSH host plugin with its own controller, the DSH client bundle, the desktop pet and voice window, the pet API | With the DSH profile, core's root included; the frontends on the first voice start; the Electron desktop helper when a client first watches a session's voice state, in the desktop app only |
| `@amphionlive/host-web` (unpublished) | `harness/hosts/web` | The browser client and `serve.mjs` for voice Q&A and local delegation to Pi or Codex CLI | In the browser; not a Node dependency of anything |

`model_serving/` holds the AmphionLive-1.0 server, in Python ([model_serving/README.md](../../model_serving/README.md#10-code-map)).
`scripts/` is in [development.md](../contributing/development.md#repository-layout).

## Dependency rules

- **Dependencies point downward.** Core has no runtime dependencies and imports no host,
  wire protocol or audio implementation.
- **Adapters never touch a voice model's wire protocol.** They speak `HarnessAdapter`;
  the shared controller's hosts also speak its `ControlledHarness` and `HostShell`.
- **The audio engine does not depend on core.** `SidecarAudioEngine` imports only Node
  built-ins, and the package lists three optional platform packages.
- **Recording depends on core, the audio engine and the AmphionLive-1.0 contract subpath.**
  Product code reaches it only through `import()`, apart from its four pure subpaths.
- **The AmphionLive-1.0 frontends depend on core and `@amphionlive/provider-realtime`.**
  Product code reaches them only through `import()`.
- **A module a host loads at startup imports only the controller and pure subpaths**
  ([what the controller loads](controller.md#what-loads-when); each host and the two
  exceptions in [hosts.md](hosts.md#startup-and-lazy-loading)).
- **The Claude Code mod imports only files inside `harness/hosts/claude-code/plugin/`** and
  the `claude-code` runtime, because it runs without Node
  ([hosts.md](hosts.md#claude-code-mod-and-host)).
- **The DSH client bundle treats `@amphionlive/core` as external**, so client code imports
  only types from core (`harness/hosts/dsh/scripts/build-client.mjs`).

Where a change belongs (core, controller, frontend, adapter, lab, or nowhere in main), the
second-implementation rule and versioning of public surfaces are in
[code-review.md](../contributing/code-review.md#layering).

## Seams

Each seam is one contract with more than one implementation and a test that holds every
implementation to it.

| Seam | Contract | Implementations | Guarded by | Doc |
| --- | --- | --- | --- | --- |
| Host | `HarnessAdapter` in `harness/core/src/types.ts` | `PiHarnessAdapter`, `ClaudeHarnessAdapter`, `CodexHarnessAdapter`, `DshHarnessAdapter` | The task semantics in [hosts.md](hosts.md#task-semantics) | [hosts.md](hosts.md) |
| Controller shell | `ControlledHarness` and `HostShell` in `harness/controller/src/controller.ts`, `ActionShell` in `actions.ts` | Pi, Claude Code, Codex CLI | `tsc -b`; the Claude Code mod's copy of the tables is kept in step by hand | [controller.md](controller.md#hostshell-what-each-host-supplies) |
| Frontend | `RealtimeProvider`, `FrontendNotice`, `FrontendProtocol` in `types.ts`; the registry in `harness/provider/realtime/src/registry.ts` | `CodexLiveProvider`, `OpenAIRealtimeProvider`, `AmphionLiveDuplexFrontend` | `tests/amphionlive1-contract.test.ts` for AmphionLive-1.0 | [frontends.md](frontends.md) |
| Audio | `AudioEngine` in `types.ts` | `SidecarAudioEngine` | `cargo test` in `harness/audio-io/crate` | [audio-engine.md](audio-engine.md#transports) |

Across the host seam, interrupting a running step is host mechanics and stays in the
adapter. Across the frontend seam, core decides what the voice model must learn and emits a
`FrontendNotice`, and the frontend words it. Across the audio seam, the frontend chooses
WebRTC, where the engine owns the peer connection, or raw PCM over its own WebSocket,
before devices open.

Saved memories are not a seam: every host keeps them through core's `memoriesBeside`, in
`memories.json` beside the user's config file, and only a frontend that declares
`protocol.memory` reads or changes them ([voice.md](../user-guide/voice.md#saved-memories)).

## Surfaces and stability

### Internal contracts

These change with the code that uses them, with no semver promise: a change updates every
implementation and its contract test in the same pull request.

| Contract | Defined in | Who depends on it |
| --- | --- | --- |
| `HarnessAdapter`, `HarnessUi`, `BackendEvent` | `harness/core/src/types.ts` | Core and the four adapters |
| `ControlledHarness`, `HostShell`, `ControllerDependencies` | `harness/controller/src/controller.ts` | The controller and the Pi, Claude Code and Codex CLI adapters |
| `RealtimeProvider`, `FrontendNotice`, `FrontendProtocol`, `RealtimeEvent` | `harness/core/src/types.ts` | Core and every frontend |
| `AudioEngine`, `AudioTransportMode` | `harness/core/src/types.ts` | Core, the frontends and the audio engine client |
| The `/live` action tables | `harness/controller/src/actions.ts`, copied in `harness/hosts/claude-code/plugin/hooks/protocol.ts` | The controller and the Claude Code mod; [`tests/live-actions.test.ts`](../../tests/live-actions.test.ts) keeps the copies equal |

### Public surfaces

Each has a party on the other side that ships or runs separately (a separately installed
binary or mod, another Pi extension, a third-party pet, another repository, a server), so
each changes only with its version.

| Surface | Between | Version | Rule |
| --- | --- | --- | --- |
| Sidecar IPC: 4-byte big-endian length plus JSON frames on stdin and stdout | `SidecarAudioEngine` and the `amphionlive-voice` binary | `PROTOCOL_VERSION` 3 in `harness/audio-io/crate/src/main.rs` and `harness/audio-io/src/sidecar.ts`; also hard-coded in `scripts/audio-engine-handshake.mjs` and `scripts/audio-engine-doctor.mjs` | The sidecar refuses a `hello` with another version. Change all four places together |
| Claude Code mod and host wire: JSON lines on the host's stdout, HTTP `POST /event` on its Unix socket | The mod in `plugin/hooks/register.tsx` and the host in `src/` | `PROTOCOL_VERSION` 2 in `harness/hosts/claude-code/plugin/hooks/protocol.ts` | Bump when an older mod and a newer host cannot understand each other; the mod refuses a host of another version for the rest of the session |
| DSH pet API (experimental) | `amphionlive-dsh/pet-api` and a third-party desktop pet | `PET_API_VERSION` 1 in `harness/hosts/dsh/src/pet-api.ts` | Documented in [dsh-pet-api.md](../reference/dsh-pet-api.md) |
| DSH voice remote `livecodeVoice` (frames, notes, views) | The DSH host plugin and its clients: the composer, the desktop pet, the pet API | `AMPHIONLIVE_VOICE_SCHEMA_VERSION` 1 in `harness/hosts/dsh/src/voice-protocol.ts` | Strict Zod schemas; bump only for a wire-incompatible change. The pet API rejects a frame whose `schemaVersion` is not `PET_API_VERSION`, and `src/voice-runtime.ts` writes the literal `1`, so a bump changes all three |
| AmphionLive-1.0 frames ([list](frontends.md#the-frame-protocol)) | `AmphionLiveDuplexFrontend` and the server in `model_serving/`, which changes in step with it | None on the wire; the trained contract is `model_serving/config/frontend_contract*.json`, held to the harness copy by `tests/amphionlive1-contract.test.ts` | Change the training data first, then both halves in one pull request ([frontends.md](frontends.md#changing-the-trained-contract)) |
| Pi confirmation events `pi:confirmation:v1:*` | AmphionLive and any other Pi extension that raises or answers an approval | `v1` in the event names and `version: 1` in the payloads; AmphionLive's copy of the contract is `harness/hosts/pi/src/confirmation.ts` | An incompatible change uses new event names |
| Codex CLI MCP tools `live`, `listen`, `task_result`, `say` | `amphionlive-codex-host` and the coding agent in Codex CLI, which the `$live` skill teaches | None (`serverInfo.version` is the package version) | The skill ships in the same package; keep `harness/hosts/codex-cli/src/host.ts` and `plugin/skills/live/SKILL.md` in step |

### Host interfaces AmphionLive depends on

| Host | Interface | Version constraint |
| --- | --- | --- |
| Pi | The extension API and TUI; the `pi:confirmation:v1` event contract | Peer dependencies `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` `^1.1.0` |
| Claude Code | The hooks-module runtime the mod imports as `claude-code` | No npm dependency; nothing checks the host version |
| Codex CLI | Plugin manifest, MCP over stdio, command hooks, skills, `codex plugin` commands | Nothing checks the host version |
| DSH | Cordis plugins, the agent, session, command and typert services | `engines.dsh` `>=0.2.0-rc.2`; peer dependencies `@deepseek-ai/cordis` `^4.0.4` and `@deepseek-ai/dsh-typert-protocol`, which DSH resolves to its own copies |

The host versions last verified are in each host's guide under
[get-started/hosts](../get-started/hosts).

## Engineering principles

1. **The hard part is the interaction state machine** (delegation, steering, cancelling,
   approvals, pacing what gets spoken); it lives in core, not in any adapter.
2. **Own the thin protocol.** The ChatGPT voice login's realtime protocol is eight server
   events and five client messages (`harness/provider/codex/src/provider.ts`), so
   AmphionLive speaks it directly instead of depending on another plugin.
3. **The audio engine is glue** over published crates
   ([audio-engine.md](audio-engine.md#what-it-is)).
4. **Keep the frontend replaceable.** The ChatGPT voice endpoint is private and may change,
   so everything above `RealtimeProvider` is independent of any one voice model.
5. **No abstraction without a second implementation.**
6. **Cheap to load, quiet in the host.** A host session that never uses voice pays as little
   as possible for AmphionLive, and diagnostics go to a file, not the host's console.
7. **One implementation of shared behavior**, in core or the controller; [Risks](#risks)
   lists the copies that remain.

Prior art: Codex CLI's `realtime_conversation.rs`, `pi-live-codex` and
`@howaboua/pi-gippity-control`. The dated reasons are in
[decisions.md](../project/decisions.md).

## State machine

Core holds one task slot per voice session, `{taskId, delegationId, instructions}`, and
derives the `working` status from it. How each utterance is routed (stop phrases,
correction repair, typed input, draft mode) is in [voice-interaction.md](voice-interaction.md).

```text
               delegation (not a stop phrase, control word or command)
    Idle ──────────────────────────────────────────────► Working ──┐ delegation: steer
     ▲                                                     │  ▲    │ at the next step,
     │ task.finished, task.failed, stop phrase, cancel     │  │ ◄──┘ or interrupt the step
     └─────────────────────────────────────────────────────┘  │
                                                              │
  approval.requested with voice approvals (any state) ──► AwaitingApproval
    approve, deny, approval.cancelled, explicit interrupt or cancel ──► back

  draft mode: a delegation that is not a correction waits in the composer
              until the user sends it (then routed as above) or drops it

  closed, microphone control failure, audio lost after three reopens ──► Ended
```

A frontend `closed` event (the voice service ended the session, the connection dropped, or
the sidecar exited), a failed microphone gate, or audio still unavailable after three
reopen attempts 500 ms apart ends the session and releases the microphone lock; a recorded
session ends at the first audio failure instead. The invariants to keep are in
[voice-interaction.md](voice-interaction.md#invariants).

## Constraints learned the hard way

- **Loading a host plugin stays cheap.** Pi loads the extension every time it starts, so
  heavy modules wait for the first `/live` action that needs them.
- **AmphionLive stays quiet in its host.** The Pi extension writes nothing to the console. The
  Claude Code host and the Codex CLI MCP server keep stdout for protocol lines and send
  `console.log` to stderr. The DSH plugin writes to the console only to warn about a
  `AMPHIONLIVE_PTT_KEY` that is not **F1** to **F12** and when restarting the desktop helper
  fails. Adapter callbacks run inside error boundaries, and Pi turns task events into
  backend events only while a voice session listens. Diagnostics go to the file
  `AMPHIONLIVE_LOG` names ([controller.md](controller.md#diagnostics)).
- **Only `session.started` proves a session started**: the voice service can still reject
  a session after it answered the offer and the data channel opened.
- **A start gets one retry and a deadline.** A frontend marks a transient failure with
  `retryAfterMs` (`transientError` in `harness/core/src/host-support.ts`) and
  `startLiveSession` tries once more. Each attempt fails after 40 s (`START_TIMEOUT_MS`),
  longer than the frontends' own timeouts
  ([frontends.md](frontends.md#chatgpt-voice-login-gpt-live-1-codex)) so their reasons are
  the ones shown.
- **Approval text is untrusted**: the extension that asked wrote it
  ([voice-interaction.md](voice-interaction.md#approvals)).
- **The microphone lock is per process.** It lives on `globalThis` under
  `Symbol.for('livecode.microphone-owner')`, so two AmphionLive hosts in one process cannot
  both hold voice. It does not span processes.
- **The Claude Code host runs only when voice is wanted**
  ([hosts.md](hosts.md#host-lifecycle)).
- **The Codex CLI package has no `plugin.json` at its root**, which would hide the hooks
  from Codex CLI ([decisions.md](../project/decisions.md#2026-11-04-the-codex-cli-plugin-carries-only-its-codex-manifest)).
- **Packages ship what `files` lists, never sources.** The shared packages list only `dist`;
  the adapters add their plugin folders (`plugin` for Claude Code and Codex CLI; `lib`,
  `assets`, `desktop` and `cordis.patch.yml` for DSH), the platform packages declare the
  sidecar under `bin` ([audio-engine.md](audio-engine.md#building-and-packaging)), and
  `clean` removes `tsconfig.tsbuildinfo` so `tsc --build` cannot skip a missing `dist`.
- **Workspace subpaths are aliased by hand.** A new subpath export needs an `exports` entry
  in its `package.json`, an alias in `config/vitest.config.ts` (Vitest resolves every workspace
  package and subpath through it) and a path in `tests/tsconfig.base.json`. A pure subpath
  a host loads at startup also joins the allowed list in `scripts/startup-import-check.mjs`.

## Risks

| Risk | Mitigation |
| --- | --- |
| The ChatGPT voice endpoint changes or requires attestation | The `RealtimeProvider` seam; other frontends configured with `/live config`; a [real voice session](../contributing/testing.md#checks) with the affected account |
| Echo from external speakers makes the voice model interrupt itself | Sidecar echo cancellation with a measured delay, the `AMPHIONLIVE_AEC_DELAY_MS` override, a headset ([audio-engine.md](audio-engine.md#echo-cancellation)) |
| The sidecar binary is missing on install | Platform packages as optional dependencies, and an error naming the missing one ([audio-engine.md](audio-engine.md#what-it-is)). Only `linux-x64` and `darwin-arm64` exist |
| A host's plugin API changes | Thin adapters, `pnpm package:check` installing every plugin as a user would |
| Wrong or missed delegations | Prompt-driven decisions, whole-utterance control words, stop-phrase and correction repair for cloud models |
| Shared behavior drifts between copies | `VOICE_AGENT_GUIDANCE` has identical copies that no test keeps equal ([which](voice-interaction.md#what-each-prompt-is-for)), and each host wires its own say tool. Fold them into core or the controller when touched |
| A public surface changes without its version | A review block ([code-review.md](../contributing/code-review.md#public-surfaces-and-versions)) |

## Code map

| You want to change | Start in |
| --- | --- |
| How a delegation is routed: new, steer, interrupt, cancel, stop phrases, corrections | `harness/core/src/orchestrator.ts` (`handleDelegation`), `harness/core/src/prompt.ts` |
| What a cloud voice model is told | `harness/core/src/prompt.ts` (`INSTRUCTIONS`), `harness/core/src/cloud-notices.ts` |
| What AmphionLive-1.0 is told | `harness/provider/amphionlive1/src/contract.ts` and `model_serving/config/frontend_contract*.json` (training code first), `runtime.ts` |
| Spoken progress and quiet-step descriptions | `harness/core/src/task-reporter.ts`, the pacing constants at the top of `orchestrator.ts` |
| Session start, retry, rollback, the microphone lock | `harness/core/src/session-host.ts`, `harness/core/src/host-support.ts` |
| Draft cleanup | `harness/core/src/draft.ts` |
| Typed text, pastes and images | `harness/core/src/user-input.ts`, `Orchestrator.receiveUserInput` |
| Saved memories | `harness/core/src/memories.ts` |
| Which spoken lines are left out of the host's transcript | `harness/core/src/echo.ts` |
| Barge-in | `harness/core/src/playback.ts` |
| The ChatGPT voice login | `harness/core/src/codex-auth.ts`, `harness/provider/codex/src/provider.ts` |
| Other cloud frontends, the config file, the registry | `harness/provider/realtime/src/` (`config.ts`, `select.ts`, `registry.ts`, `provider.ts`, `protocols.ts`) |
| A `/live` action or switch | `harness/controller/src/actions.ts`, `controller.ts` ([controller.md](controller.md#add-a-live-action)) |
| The diagnostic log | `harness/controller/src/diagnostics.ts` |
| Devices, echo cancellation, codecs, transports | `harness/audio-io/crate/src/`, `harness/audio-io/src/sidecar.ts` |
| One host's events | `harness/hosts/<host>/src/adapter.ts` |
| Pi's status line and captions, Claude Code's footer | `harness/hosts/pi/src/view.ts`, `harness/hosts/claude-code/src/view.ts` |
| Pi's commands, shortcuts, talk key and tools | `harness/hosts/pi/src/extension.ts`, `push-to-talk.ts` |
| The Claude Code mod and its wire | `harness/hosts/claude-code/plugin/hooks/register.tsx`, `protocol.ts`, `harness/hosts/claude-code/src/server.ts` |
| The Codex CLI MCP tools, hooks and skill | `harness/hosts/codex-cli/src/host.ts`, `runtime.ts`, `hook.ts`, `harness/hosts/codex-cli/plugin/` |
| DSH's `/live`, voice window, desktop pet, pet API | `harness/hosts/dsh/src/commands.ts`, `controller.ts`, `desktop.ts`, `desktop-bridge.ts`, `pet-api.ts` |
| Recording, datasets, exports | `harness/recording/src/`, each adapter's `src/recording.ts` and `src/export.ts` |
| Packaging and release | `scripts/stage-release.mjs`, `scripts/package-check.mjs`, `.github/workflows/release.yml` |
| Startup cost | `scripts/startup-import-check.mjs` |
| The browser client | `harness/hosts/web/app.js`, `client.js` (the protocol), `serve.mjs` (local mode) |
| [Desktop voice control](desktop.md) | `harness/hosts/desktop/Sources/` (macOS), `model_serving/voice_control/` (voice server and hosted adapter) |
| The model server | `model_serving/amphionlive1/` ([code map](../../model_serving/README.md#10-code-map)) |
| Tests | `tests/`, `model_serving/tests/` ([testing.md](../contributing/testing.md#where-tests-go)) |

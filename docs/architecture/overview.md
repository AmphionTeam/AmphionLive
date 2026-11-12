# Architecture overview

LiveCode is a set of plugins that give a voice to the coding agent in Pi, Claude Code,
Codex CLI and DSH, with core's `Orchestrator` coupling one voice session to one host. This
landing page has its layers, packages, seams and surfaces, the constraints that shaped it,
and where a change starts.

Read [vision.md](../project/vision.md) first (what LiveCode is and will not do; product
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

process serves many agents and voice belongs to one of them at a time; what it shares is in
[hosts.md](hosts.md#dsh-its-own-controller).

## Packages

The shared packages are named `pi-livecode-*` and the Pi adapter `pi-livecode`, though only
the adapter is specific to Pi; the other adapters are `livecode-<host>`. Only the four
plugins and the two sidecar packages are published, with the workspace packages bundled in
([releasing.md](../contributing/releasing.md#what-is-published)). This page describes
`main`, which is ahead of the published 0.1.0
([install.md](../get-started/install.md#what-010-does-not-have)).

| Package | Directory | Role | Loads when |
| --- | --- | --- | --- |


## Dependency rules

- **Dependencies point downward.** Core has no runtime dependencies and imports no host,
  wire protocol or audio implementation.
- **Adapters never touch a voice model's wire protocol.** They speak `HarnessAdapter`;
  the shared controller's hosts also speak its `ControlledHarness` and `HostShell`.
- **The audio engine does not depend on core.** `SidecarAudioEngine` imports only Node
  built-ins, and the package's only dependencies are the two platform packages.
  Product code reaches it only through `import()`, apart from its four pure subpaths.
- **A module a host loads at startup imports only the controller and pure subpaths**
  ([what the controller loads](controller.md#what-loads-when); each host and the two
  exceptions in [hosts.md](hosts.md#startup-and-lazy-loading)).
  the `claude-code` runtime, because it runs without Node
  ([hosts.md](hosts.md#claude-code-mod-and-host)).

Where a change belongs (core, controller, frontend, adapter, lab, or nowhere in main), the
second-implementation rule and versioning of public surfaces are in
[code-review.md](../contributing/code-review.md#layering).

## Seams

Each seam is one contract with more than one implementation and a test that holds every
implementation to it.

| Seam | Contract | Implementations | Guarded by | Doc |
| --- | --- | --- | --- | --- |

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

### Public surfaces

Each has a party on the other side that ships or runs separately (a separately installed
binary or mod, another Pi extension, a third-party pet, another repository, a server), so
each changes only with its version.

| Surface | Between | Version | Rule |
| --- | --- | --- | --- |

### Host interfaces LiveCode depends on

| Host | Interface | Version constraint |
| --- | --- | --- |
| Pi | The extension API and TUI; the `pi:confirmation:v1` event contract | Peer dependencies `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` `^1.1.0` |
| Claude Code | The hooks-module runtime the mod imports as `claude-code` | No npm dependency; nothing checks the host version |
| Codex CLI | Plugin manifest, MCP over stdio, command hooks, skills, `codex plugin` commands | Nothing checks the host version |
| DSH | Cordis plugins, the agent, session, command and typert services | Peer dependency `@deepseek-ai/cordis` `^4.0.4`; `@deepseek-ai/dsh-typert-protocol` `0.2.0-rc.2` exactly |


## Engineering principles

1. **The hard part is the interaction state machine** (delegation, steering, cancelling,
   approvals, pacing what gets spoken); it lives in core, not in any adapter.
2. **Own the thin protocol.** The ChatGPT voice login's realtime protocol is eight server
   LiveCode speaks it directly instead of depending on another plugin.
3. **The audio engine is glue** over published crates
   ([audio-engine.md](audio-engine.md#what-it-is)).
4. **Keep the frontend replaceable.** The ChatGPT voice endpoint is private and may change,
   so everything above `RealtimeProvider` is independent of any one voice model.
5. **No abstraction without a second implementation.**
6. **Cheap to load, quiet in the host.** A host session that never uses voice pays as little
   as possible for LiveCode, and diagnostics go to a file, not the host's console.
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
- **LiveCode stays quiet in its host.** The Pi extension writes nothing to the console. The
  Claude Code host and the Codex CLI MCP server keep stdout for protocol lines and send
  `console.log` to stderr. The DSH plugin writes to the console only to warn about a
  `LIVECODE_PTT_KEY` that is not **F1** to **F12** and when restarting the desktop helper
  fails. Adapter callbacks run inside error boundaries, and Pi turns task events into
  backend events only while a voice session listens. Diagnostics go to the file
  `LIVECODE_LOG` names ([controller.md](controller.md#diagnostics)).
- **Only `session.started` proves a session started**: the voice service can still reject
  a session after it answered the offer and the data channel opened.
- **A start gets one retry and a deadline.** A frontend marks a transient failure with
  `startLiveSession` tries once more. Each attempt fails after 40 s (`START_TIMEOUT_MS`),
  longer than the frontends' own timeouts
  ([frontends.md](frontends.md#chatgpt-voice-login-gpt-live-1-codex)) so their reasons are
  the ones shown.
- **Approval text is untrusted**: the extension that asked wrote it
  ([voice-interaction.md](voice-interaction.md#approvals)).
- **The microphone lock is per process.** It lives on `globalThis` under
  `Symbol.for('livecode.microphone-owner')`, so two LiveCode hosts in one process cannot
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
  in its `package.json`, an alias in `vitest.config.ts` (Vitest resolves every workspace
  package and subpath through it) and a path in `tests/tsconfig.base.json`. A pure subpath

## Risks

| Risk | Mitigation |
| --- | --- |
| Echo from external speakers makes the voice model interrupt itself | Sidecar echo cancellation with a measured delay, the `LIVECODE_AEC_DELAY_MS` override, a headset ([audio-engine.md](audio-engine.md#echo-cancellation)) |
| The sidecar binary is missing on install | Platform packages as optional dependencies, and an error naming the missing one ([audio-engine.md](audio-engine.md#what-it-is)). Only `linux-x64` and `darwin-arm64` exist |
| Shared behavior drifts between copies | `VOICE_AGENT_GUIDANCE` has identical copies that no test keeps equal ([which](voice-interaction.md#what-each-prompt-is-for)), and each host wires its own say tool. Fold them into core or the controller when touched |
| A public surface changes without its version | A review block ([code-review.md](../contributing/code-review.md#public-surfaces-and-versions)) |

## Code map

| You want to change | Start in |
| --- | --- |

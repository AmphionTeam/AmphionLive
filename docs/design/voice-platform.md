# Voice Coding and HaaS: architecture direction

Status: Proposed (2026-11-04; updated 2026-11-05 and 2026-11-06)

How one core serves both product lines, Voice Coding and Harness as a Service (HaaS): the
seams and surfaces to label and version, a first local voice API, the hosted service's
boundary, interim rules for contributors, and a phased plan. For the project lead,
maintainers and reviewers; it builds on [vision.md](../project/vision.md), and the code as
built is in [overview.md](../architecture/overview.md), [hosts.md](../architecture/hosts.md)
and [frontends.md](../architecture/frontends.md). Code references are to `main` at
`ece5bf7` unless a branch is named. Model names and frontend paths follow the current release.

## Problem

Voice Coding, the four host plugins, is in `main`. HaaS's two shapes have been built on
branches without changing the orchestration model:

- **A hosted AmphionLive-1.0 voice service.** A gateway in front of the model workers handles
  sign-in, admission limits and recording, so a team can use the service without a ChatGPT
  account or an API key of its own. The client's sign-in is on PR #64; the gateway itself
  is not in `main`.
- **Remote delegation.** A phone talks to the voice model and the user's computer only
  executes, through the core `Orchestrator` run without a terminal next to the user's
  agent (PR #64, branch `feat/remote-delegation`).

The separate Amphion distribution carries its own gateway, executor and
extension points. It is developed apart from `main` and does not merge back
([decision log](../project/decisions.md#2026-11-06-the-amphion-distribution-is-developed-apart-from-main)),
so this design does not plan for it.

PR #67 also proposes an open voice API that lets other plugins and scripts speak and
listen through a running voice session. Without a shared direction, two things go wrong:

- **Service code leaks into Voice Coding's hot paths**: host startup, the agent's tool
  loop, the default frontend, prompts and recording.
- **Contracts are frozen too early or never labeled.** `harness/core/src/types.ts` changed
  in 23 of the 206 commits on `main`, too often for a semver promise, while code AmphionLive
  does not ship already relies on unversioned surfaces: the AmphionLive-1.0 frames, the
  voice-session driver and the Codex CLI MCP tools.

Concrete defects in `main` that this design addresses:

| Defect | Evidence |
| --- | --- |
| One frontend's login sits on the host contract | `getCodexCredential` at `harness/core/src/types.ts:305`; used only by the `codex` callback at `harness/controller/src/controller.ts:592` and `harness/hosts/dsh/src/controller.ts:545`; yet every adapter and the testkit's fake harness (`packages/testkit/src/fake-harness.ts:87`) must implement it, and a harness that is not a plugin host has no Codex login to return |
| Slash commands are required of every host | `listCommands` and `runCommand` at `types.ts:311-313`; Codex CLI returns `[]` (`harness/hosts/codex-cli/src/adapter.ts:213`) |
| The agent guidance is copied | `VOICE_AGENT_GUIDANCE` is byte-identical in `harness/hosts/pi/src/adapter.ts:79`, `harness/hosts/claude-code/src/adapter.ts:28` and `harness/hosts/dsh/src/adapter.ts:50` |
| `say` is implemented per host | `sayToUser` in `adapter-pi/src/adapter.ts:596`, `adapter-claude/src/adapter.ts:391` and `adapter-codex/src/adapter.ts:231`, each with its own tool wiring (`livecode_say` at `adapter-pi/src/extension.ts:152`, `adapter-claude/src/server.ts:125`, the `say` MCP tool in `adapter-codex/src/host.ts`); it returns only whether voice was there to hear it |
| Codex CLI reads remove what they return | `splice(0)` at `adapter-codex/src/adapter.ts:178` and `:211`; two `listen` callers each see part of the conversation |
| The AmphionLive-1.0 wire has no version | `AmphionLiveClientFrame` and `AmphionLiveServerFrame` at `harness/provider/amphionlive1/src/frontend.ts` |

## Proposal

### Positioning

Voice Coding and HaaS are built and shipped together, from one core
([vision.md](../project/vision.md#how-the-two-lines-relate)). Voice Coding is the flagship
harness: the hardest one to drive by voice, and the source of the sessions AmphionLive-1.0 trains
on. HaaS is built from three things AmphionLive already has, each behind a clear boundary:

- **The AmphionLive-1.0 frame protocol**, versioned and spoken by a hosted gateway that lives
  outside this repository.
- **The core run headless as a remote executor** beside the customer's harness. The
  executor on PR #64 builds an unchanged `Orchestrator` with a gateway-backed frontend and
  a silent audio engine (`harness/recording/src/remote-executor.ts:412-419` and
  `RemoteSessionFrontend` in `harness/recording/src/remote.ts`, on `feat/remote-delegation`),
  so no new architecture is needed.
- **The harness seam**, `HarnessAdapter`, through which every coding host already joins and
  a customer's agent joins next.

HaaS first ships as a hosted voice service plus an executor, not as an SDK; an SDK waits
for a customer who needs to embed the core. The first voice API is local and small: one
controller-owned `say` and a non-destructive `events` stream, with consent per caller.
Neither line may degrade the other: nothing a service needs loads at host startup, and a
coding user's default frontend never switches to a service without an explicit sign-in.

### Today

```text
 Hosts       Pi extension    Claude Code mod+host   Codex CLI MCP+hooks       DSH plugin
                  │                 │                      │                      │
 Controller  harness/controller: /live, switches, agent notices,           DSH's own
             recording; one HostShell per host                              controller
                  └─────────────────┬──────────────────────┘                      │
 Core        startLiveSession → Orchestrator (one task slot) ◄─────────────────────┘
               A  HarnessAdapter    host seam; also carries getCodexCredential,
                                    listCommands, runCommand
               B  RealtimeProvider, FrontendNotice, FrontendProtocol   frontend seam
               C  AudioEngine       WebRTC and raw PCM transports
 Frontends   ChatGPT voice login (default) | OpenAI, Azure, Qwen | AmphionLive-1.0 (lab)
 Audio       Rust sidecar over stdio
 Surfaces    D DSH pet API v1 | E voice-session.mjs | F Codex CLI MCP tools
             W AmphionLive-1.0 frames (no version)
 Off main    gateway, remote executor, frontend extensions (branches only)
```

### Target

```text
 Coding hosts: Pi | Claude Code | Codex CLI | DSH     nothing HaaS loads at host startup
   └ adapter ── A  HarnessAdapter, narrowed (internal, contract-tested)
 controller: one say(), one agent guidance, events(cursor), consent registry  ← voice API v1
 core: Orchestrator, startLiveSession; the coding instructions stay in core
   ├ B  frontend seam (internal); the credential comes from the frontend factory
   └ C  AudioEngine (internal)
 frontends: ChatGPT voice login | OpenAI, Azure, Qwen | AmphionLive-1.0 client
   └ W  AmphionLive-1.0 frame protocol vN ──────── public, versioned, shared with model_serving/
 local public: D pet API v1 | E voice-session.mjs | V voice API v1
 ════════════════════════════ process / network boundary ════════════════════════════
 out of tree: gateway (sign-in, quotas, recording policy, memory) | mobile and web clients
              remote executor = core Orchestrator behind A
   gateway ⇄ executor: agent.v1 (versioned spec); executors send only core-produced text
```

### Seams and surfaces

Internal seams change whenever the product needs them; tests, not version numbers, keep
them honest. Public surfaces are used by code AmphionLive does not ship with, so each carries
a version or an additive-only promise.

| Name | What | Stability | Guarded by | Change in this design |
| --- | --- | --- | --- | --- |
| A | Host seam: `HarnessAdapter`, `BackendEvent`, `Submission` | Internal, no semver | `tests/harness-contract.test.ts` against Pi, DSH, Claude Code and Codex CLI | Required: `submit`, `cancel`, `onBackendEvent`, `answerApproval`, `readContext`, `recordTranscript`, `ui`. `listCommands` and `runCommand` become optional. `getCodexCredential` is removed: the `codex()` option of `selectFrontend` (`harness/provider/realtime/src/select.ts:22`) obtains the credential itself |
| H | Controller seam: `HostShell` | Internal | The host tests that run the controller: `tests/adapter-pi.test.ts`, `tests/adapter-claude-plugin.test.ts`, `tests/adapter-codex.test.ts` | Unchanged; nothing host-specific moves into the controller |
| B | Frontend seam: `RealtimeProvider`, `FrontendNotice`, `FrontendProtocol` | Internal | `tests/amphionlive1-contract.test.ts` for AmphionLive-1.0's wording | Unchanged; each frontend words notices itself through `deliver` |
| C | Audio seam: `AudioEngine` | Internal | `tests/audio-engine.test.ts` | Unchanged; a `none` transport replaces stubbing when a second user needs it |
| W | AmphionLive-1.0 frame protocol | Public | Nothing yet: no version field and no fixture shared with the server | A version on `session.start` and `session.ready`; `session.ready` gains a server-declared `recording` flag that `/live status` shows; a JSON fixture shared with the server |
| D | DSH pet API | Public, `PET_API_VERSION = 1` | `tests/adapter-dsh-pet-api.test.ts` | Unchanged, not expanded |
| E | `tools/lib/voice-session.mjs`, used by Full-Duplex-Coding-Bench | Public, additive-only | Its header and `tests/voice-session.test.mjs` | Unchanged, not expanded |
| F | Codex CLI MCP tools `live`, `listen`, `task_result`, `say` | Public to Codex's agent through the `live` skill | `tests/adapter-codex.test.ts` | Become the Codex CLI transport of V |
| V | Voice API v1 | Public at 0.x, local only | New tests per primitive | See [Voice API v1](#voice-api-v1) |
| agent.v1 | Gateway ⇄ executor frames (`AGENT_PROTOCOL` in `harness/recording/src/remote.ts` on PR #64) | Public, owned by the gateway's owner | Spec and fixtures on both sides | Off `main`; see [Hosted-service boundary](#hosted-service-boundary) |

A change to W, D, E or V without a version bump (for E, anything but an additive change)
is a review block; a change to an internal seam updates every adapter and its contract test
in the same pull request. The other cross-process contracts already carry a version and
stay as they are: the sidecar IPC, the Claude Code mod wire, the DSH voice remote and the
Pi confirmation events ([overview.md](../architecture/overview.md#surfaces-and-stability)).

### Voice API v1

The open voice API proposal (#67) states the problem well: only the hosting agent can reach
the voice, reads are destructive, `say` reports almost nothing back, there is no consent
rule for a third party, and `say` exists once per host. Version 1 takes the part that needs
no new model behavior and no network exposure.

| Call | Does | Returns |
| --- | --- | --- |
| `say(text, {source, kind})` | Queues something for the user to hear. `kind` is `remind`, `report` or `result` (`AgentMessageKind` in `harness/core/src/types.ts`). Relay only: the voice model words the text, as `agent.message` does today | `spoken`, `interrupted` or `unavailable`, once settled |
| `events({since})` | Reads the conversation from a cursor as typed events: user speech, assistant speech and state changes | The events and the next cursor; reading never removes anything |

- **One `say`.** It lives once in the controller, replacing the three `sayToUser` copies
  and the per-host wiring; its result type is new.
- **Non-destructive reads.** `events` fixes the destructive reads in the Codex CLI adapter:
  two readers see the same events.
- **The hand-off loop stays above.** Instructions, `task_result`, steer and cancel remain
  for the agent that runs the work; Codex CLI's `listen` is rebuilt as `events` plus the
  instruction queue.

**Consent (blocking for v1).** No primitive opens the microphone. `say` while voice is off
returns `unavailable` unless the user granted that caller on-demand speech; turning on
agent notices (`/live notify on`) is that grant for the hosting agent today, so its `say`
with voice off connects voice to deliver it. A new caller's first call asks the user once,
and the answer is remembered per caller. By default only the hosting agent may call, as
today.

**Transports.** Each host's native tools: MCP on Codex CLI, tools on Pi and Claude Code.
AmphionLive gives DSH's agent no tool and DSH keeps its own controller; whether DSH exposes
the primitives or keeps the pet API as its only surface is an
[open question](#open-questions). A local socket guarded by a token file with mode `0600`,
and a `amphionlive say` command line on it, come in v1.1, after consent is tested.

**Left out:**

| Left out | Why |
| --- | --- |
| `verbatim` speech and `ask` (a lease on the user's next answer) | Not in AmphionLive-1.0's training data; AmphionLive wires up only `delegate` and `memory` ([decision log](../project/decisions.md)) |
| Arbitration across many callers | One queue, each item labeled by its caller, is enough while only the hosting agent calls by default |
| Answering native approval dialogs by voice | Claude Code and Codex CLI keep their own dialogs |
| Any network exposure | The voice API controls the user's own session on their machine |
| An OpenAI Realtime facade | AmphionLive-1.0 decides frame by frame; a facade would have to turn function results into trained event text byte for byte |

**Relation to #67.** Version 1 is that proposal's plan steps 2 and 3; step 4 is split so
that consent comes before the socket, and step 5 (`verbatim`, `ask`, arbitration) waits.
The proposal's first open question still names a trained frontend that #81 removed and
needs updating before it moves into this folder.

**Relation to the hosted service.** The voice API is local, for the user's own session;
the hosted service speaks W and agent.v1. They meet in one place, a remote executor being
just another host behind A, and the voice API does not travel over the gateway in v1.

### Hosted-service boundary

Architecture only: the hosted service's deployment, capacity and operations are out of
scope and out of this repository.

```text
 voice clients                                   executors
 host plugins, mobile and web                    core Orchestrator, headless, next to
        │                                        the user's agent
        │ W  AmphionLive-1.0 frames vN                   │ agent.v1
        ▼                                                ▼
 ┌──────────────── gateway: no coding semantics ──────────────────┐
 │ sign-in, quotas, queue, recording policy, memory per account   │
 └───────────────────────────────┬────────────────────────────────┘
                                 ▼
                     AmphionLive-1.0 workers (model_serving/)
 Local mode is unchanged: plugin → Orchestrator → RealtimeProvider → audio sidecar.
```

- **The gateway lives outside this repository**, with its operations docs, deployment
  material, addresses, credentials and account identifiers. `main` holds W's client side
  (the lab's AmphionLive-1.0 frontend) and any core seam an executor needs, landed with a reason
  that also applies to coding users.
- **Nothing hosted loads at coding-host startup.** `pnpm check:startup-imports` enforces it
  in CI for the Pi extension and the Codex CLI adapter; the startup comparisons in CI
  measure it for every host.
- **W is versioned with the AmphionLive-1.0 server's owners.** Its frames are in
  [frontends.md](../architecture/frontends.md#the-frame-protocol) (`frontend.ts`).
  The version goes on `session.start` and `session.ready`, a shared JSON fixture is tested
  on both sides as `tests/amphionlive1-contract.test.ts` tests the trained contract, and the
  client rejects an unknown major version with a clear message.
- **The remote executor is just another host**, an adapter behind A built from the
  unchanged `Orchestrator`. The orchestrator is not forked, moved into the gateway or made
  multi-tenant: core holds one session per process (`microphoneLock`
  in `harness/core/src/host-support.ts`).
- **agent.v1 carries only core-produced text.** An executor sends the gateway only event
  text core produced, and `input.text` with `role: tool` is accepted only from core-produced
  notices, never a third party: the model treats tool input as trusted backend events, and
  AmphionLive already treats approval text from other extensions as untrusted data.
- **No seams for a distribution.** `main` adds no extension point for the Amphion
  distribution. `registerFrontendExtension` (`harness/provider/realtime/src/extensions.ts:37`
  on `community/next`) waits for a consumer in `main` (rule 7); if it lands, a default
  frontend it describes applies only after the user signs in on purpose, and `/live status`
  names it. A fix found on that branch comes to `main` as its own pull request.
- **One memory store per mode**: the local `memories.json` when not signed in, the
  gateway's per-account store when signed in; never two stores that drift.
- **What users are told must match what the service records.** A hosted session records
  only with the user's consent, an opt-out records nothing, the client shows the server's
  `recording` flag, and recordings train models only when the consent text matches what
  the service does. The gateway's owners own this.

### Decision rules

Until this design is accepted or replaced, contributors place a change by these rules;
[contributing/code-review.md](../contributing/code-review.md) carries them as review checks.

1. **Core**: orchestration every host and frontend shares (the task slot, pacing,
   approvals, typed input, notices). No host, frontend or terminal UI imports; a `types.ts`
   contract change updates `tests/harness-contract.test.ts` and every adapter at once.
2. **Controller**: `/live` behavior shared by Pi, Claude Code and Codex CLI (switches,
   dialogs, configuration, recording, `say`, `events`); host differences go through
   `HostShell`, and nothing in it is specific to one host.
3. **Frontend**: how one voice model is reached or words a notice. Cloud prompts change in
   `harness/core/src/prompt.ts`; AmphionLive-1.0 wording changes in the training code first,
   then in the [server and harness contracts](../architecture/frontends.md#changing-the-trained-contract).
4. **Adapter**: one host's events or UI. Text several hosts share, such as
   `VOICE_AGENT_GUIDANCE`, is defined once, not copied.
5. **Lab**: research (recording, datasets, exports, the AmphionLive-1.0 frontend, benchmarks). Its
   index and frontends load only through `import()` on first use, such as `/live start` or
   `/live export`; only the pure subpaths `scripts/startup-import-check.mjs` allows load
   earlier.
6. **Nowhere in `main`**: code for one business consumer, model-facing behavior the
   training data lacks, anything loaded at host startup for a hosted feature, and server
   addresses, credentials or account identifiers.
7. **Second implementation.** A new seam or optional capability cites its second
   implementation in the pull request.
8. **Public surfaces.** A change to W, D, E or V without a version bump (for E, anything but
   an additive change) is a review block.

## Alternatives

Three lenses reviewed `main` and the branches above, each argued as strongly as the
evidence allowed: **platform SDK** (the core is the reusable asset: narrow the contracts,
make the persona injectable, publish the packages, generalize the Codex CLI MCP server and
add a local endpoint), **hosted service** (the asset is the three-party split already
running: a voice client, a gateway with no coding semantics, an executor running the
unchanged `Orchestrator`) and **coding first** (the seams are generic enough; keep service
code out of coding hot paths and refactor only what pays off for coding users now). Where
they disagreed:

| Question | Resolution | Why |
| --- | --- | --- |
| SDK now (platform) or later (coding first) | Later, but split | The credential and slash-command leaks already cost `main` (a login only one frontend uses, required of every host; Codex CLI's empty `listCommands`) and are cheap to fix, so they move to Phase 1. Persona injection has no second user: the executor on #64 still fronts a coding agent (Pi or DSH), and AmphionLive-1.0's server builds its own prompt (`harness/core/src/prompt.ts:12-14`). Persona injection, a media transport split, a session observer stream and publishing wait for a non-coding consumer (Phase 5) |
| HaaS as an SDK (platform) or hosted voice plus executor (hosted) | Hosted voice plus bring-your-own executor first | It is the only HaaS shape running today, and the executor reuses the `Orchestrator`, so it needs no new architecture |
| `ToolActivityEvent` in core (hosted) or not (coding first) | Not now | It carries raw tool arguments and results off the machine, for one consumer; reconsider when a local consumer, such as lab trajectory export, needs it too. Tenancy, capacity and an executor SDK stay on the gateway side |
| Land the extension mechanism (hosted) or block it (coding first) | Neither for now: it waits for a consumer in `main` | Its one consumer is the Amphion distribution, which does not merge back (2026-11-06). The startup-cost objection was partly overstated, since the Pi `tool_call` gate is registered only when some plugin asks for it; but the plugin APIs differ per host and cover only Pi and DSH, and the gate is awaited on every tool call |
| Public protocol: the trained text (hosted) or `FrontendNotice` (platform) | W is public as a frame protocol; `role: tool` text comes only from core | Both lenses' "do not" lists agree that third parties never write trusted tool input |
| `ask` and `verbatim` in v1 (platform) or excluded (coding first) | Excluded | They are not in AmphionLive-1.0's training data; #67 itself asks whether `ask` can wait |
| Persona and coding wording hard-coded | Left as they are, on purpose | The coding wording at `orchestrator.ts:316`, `prompt.ts:4,16` and `harness/provider/realtime/src/delegation.ts:10` is right for the coding product and is not a defect |

## Not in scope

- Publishing the workspace packages, or a semver promise for any internal seam.
- A replaceable persona or prompt in core.
- `verbatim`, `ask`, multi-caller arbitration, a network-reachable voice API and an OpenAI
  Realtime facade.
- Voice answers to native approval dialogs in Claude Code and Codex CLI.
- A multi-tenant core, or moving the orchestrator into the gateway.
- The separate Amphion distribution: its gateway, executor, extension points
  and deployment material.
- The gateway's implementation, capacity planning, deployment and operations.

## Open questions

Only the project lead can answer these.

1. HaaS first ships as "AmphionLive-1.0 voice as a service plus a bring-your-own executor". Is an
   embeddable client SDK part of HaaS too, and which customer needs it first? This design
   assumes the service and executor come first.
2. Who owns versioning of W and agent.v1, and where does the gateway live: with this team or
   with the AmphionLive-1.0 server's team?
3. Must the client show a server-declared `recording` flag, what consent does a hosted
   session ask for before it records, and who sets retention?
4. The Amphion distribution stays separate (settled 2026-11-06). Do the generic fixes on
   `community/next`, the branch it grew from, come to `main`? Will `main` become public?
5. Is the cloud default `gpt-live-1-codex` a lasting commitment for coding users, given that
   its endpoint is private and its usage counts against the user's ChatGPT account?
6. Will AmphionLive-1.0 be trained on delegation outside coding, or on `say` and `ask` semantics?
   Phase 5 and a voice API v2 depend on it.
7. Carried over from #67: where per-caller consent is stored (user config, session or
   both); how long events are kept for a cursor and whether they belong in session exports;
   whether DSH exposes the voice API or keeps the pet API as its only surface.
8. Resolved 2026-12-05. AmphionLive code, including the plugin packages and audio
   sidecar, uses the [Apache License 2.0](../../LICENSE). The
   [DSH pet animations](../../harness/hosts/dsh/assets/pet/LICENSE.dsh-pet) retain their own license.

## Plan

Each phase has a goal, deliverables and an exit criterion a reviewer can check. Phase 4
runs in parallel with Phases 1 to 3 and is owned by the gateway's owners.

| Phase | Goal | Deliverables | Exit |
| --- | --- | --- | --- |
| 0. Documents and labels | Shared understanding | [vision.md](../project/vision.md); the surfaces table in [architecture/overview.md](../architecture/overview.md#surfaces-and-stability); the decision rules in [contributing/code-review.md](../contributing/code-review.md); docs that name four hosts | The docs name four hosts, and the review checklist includes rules 6 and 8 |
| 1. Shared debt both lines need | One implementation of each shared behavior | One `say` in the controller; one `VOICE_AGENT_GUIDANCE`; `getCodexCredential` moved into the frontend factory; `listCommands` and `runCommand` optional | A search finds one definition of each; contract tests cover `say` on every host that offers it; `packages/testkit/src/fake-harness.ts` implements neither `getCodexCredential` nor the slash-command methods; `pnpm bench:host-startup` shows no regression |
| 2. Voice API v1, local | Let a third party use voice safely | `events({since})`; Codex CLI `listen` rebuilt on it; the per-caller consent registry; `say` results | Two concurrent readers see identical events; an unconsented caller gets `unavailable`; tests show no primitive opens the microphone |
| 3. Version W with the AmphionLive-1.0 server's owners | A stable wire for HaaS | Version and `recording` fields; a JSON fixture shared with the server; an unknown-major-version error | Changing a frame on either side fails a test on both sides |
| 4. Data governance for the hosted service | What users are told matches what the service does | Privacy text that matches recording; an opt-out that records nothing; append-only recording storage with a stated retention; deployment material kept in the service's own repository | All of the above verified on the running service |
| 5. The SDK question, reopened (gated) | Decide on persona injection, an audio `none` transport, a session observer stream and published 0.x packages | Entry requires a written requirement from a non-coding `HarnessAdapter` or a committed external customer | A clean-machine `npm install` runs a non-coding example on virtual devices in CI |

## Decision history

- 2026-11-04: Proposed. Synthesized from three reviews of `main` at `ece5bf7` and the
  the separate Amphion distribution branch, `community/next`, `feat/open-voice-api` (#67) and
  `feat/remote-delegation` (#64), one per lens: platform SDK, hosted service, and coding
  first. It builds on the decision to wire up only what AmphionLive-1.0's training data has and on
  #81, which left AmphionLive-1.0 as the one trained frontend.
- 2026-11-05: Positioning updated by the project lead: Voice Coding and HaaS are both
  product lines, built together from one core. The technical proposal is unchanged; the
  "coding first" framing is replaced by the rule that neither line may degrade the other.
- 2026-11-06: The project lead set the Amphion distribution apart from `main`: it does not merge
  back. Its evidence is replaced with #64's, the old Phase 5 (seams for the distribution,
  exit: the branch only adds code) is dropped, the SDK question becomes Phase 5, and
  `registerFrontendExtension` waits for a consumer in `main`.
